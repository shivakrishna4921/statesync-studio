'use client';

import { create } from 'zustand';
import { CaptureLayer, SyncEngine, restore, parseHlc, type CaptureInput, type MaterializedState, type SyncEvent } from '../engine/index.js';
import { createStateSyncDB, type LocalEventRecord, type StateSyncDB } from './db.js';
import { OfflineTransportError, TransportAdapter, type ConnectionStatus } from './transportAdapter.js';

interface ClientStore {
  docId: string;
  deviceId: string;
  token: string | null;
  role: 'editor' | 'viewer' | null;
  connectionStatus: ConnectionStatus;
  offline: boolean;
  pendingCount: number;
  conflicts: MaterializedState['conflicts'];
  recentEvents: SyncEvent[];
  lastSyncAt: number | null;
  latestServerSeq: number;
  knownDevices: string[];
  reconnectAttempt: number;
  state: MaterializedState | null;
  login: (name: string, password: string) => Promise<void>;
  toggleOffline: (value: boolean) => Promise<void>;
  restoreLocal: () => Promise<void>;
  capture: (input: { kind: 'document' | 'context'; path: string; op: SyncEvent['op']; value: unknown }) => Promise<void>;
  captureMany: (inputs: CaptureInput[]) => Promise<void>;
  connect: () => Promise<void>;
  flushPending: () => Promise<void>;
  saveVersion: () => Promise<void>;
}

export interface ClientStoreOptions { docId: string; deviceId: string; db?: StateSyncDB; transport?: TransportAdapter; now?: () => number; }

export function createClientStore(options: ClientStoreOptions) {
  const db = options.db ?? createStateSyncDB();
  const transport = options.transport ?? new TransportAdapter();
  const captureLayer = new CaptureLayer(options.deviceId, options.docId, options.now);
  const syncEngine = new SyncEngine(options.docId);

  const applyIncoming = async (events: SyncEvent[]) => {
    for (const event of events) { captureLayer.observe(event); syncEngine.apply(event, false); await db.events.put({ ...event, acknowledged: true, server_seq: event.server_seq }); }
    const state = syncEngine.getState();
    const lastSeq = events.reduce((max, event) => Math.max(max, event.server_seq ?? 0), 0);
    if (events.length) await db.saveSnapshot(options.docId, lastSeq, state);
    for (const [deviceId, workspace] of Object.entries(state.workspaceByDevice)) await db.workspace_state.put({ doc_id: options.docId, device_id: deviceId, state: workspace, updatedAt: parseHlc(workspace.updatedAt).wallTime });
    const pending = await db.pendingEvents(options.docId);
    store.setState({ state, conflicts: state.conflicts, pendingCount: pending.length, recentEvents: syncEngine.getEvents().slice(-20), lastSyncAt: Date.now(), latestServerSeq: Math.max(0, ...events.map((event) => event.server_seq ?? 0)), knownDevices: Object.keys(state.workspaceByDevice).sort() });
  };

  const store = create<ClientStore>((set, get) => ({
    docId: options.docId, deviceId: options.deviceId, token: null, role: null, connectionStatus: 'offline', offline: false, pendingCount: 0, conflicts: [], recentEvents: [], lastSyncAt: null, latestServerSeq: 0, knownDevices: [], reconnectAttempt: 0, state: null,
    login: async (name, password) => { const session = await transport.login(name, password); await db.meta.put({ key: 'session', value: session }); set({ token: session.token, role: session.user.role }); await get().restoreLocal(); },
    toggleOffline: async (value) => { transport.setOffline(value); set({ offline: value, connectionStatus: value ? 'offline' : 'reconnecting' }); if (!value) await get().connect(); },
    restoreLocal: async () => {
      const records = await db.eventsForDocument(options.docId);
      syncEngine.applyMany(records);
      const restored = restore(options.docId, records, (await db.snapshots.get(options.docId)) ? { upToSeq: (await db.snapshots.get(options.docId))!.upToSeq, state: (await db.snapshots.get(options.docId))!.state } : undefined);
      const state = restored.state;
      set({ state, conflicts: state.conflicts, pendingCount: records.filter((event) => !event.acknowledged).length, latestServerSeq: Math.max(0, ...records.map((event) => event.server_seq ?? 0)), knownDevices: Object.keys(state.workspaceByDevice).sort(), recentEvents: records.slice(-20) });
    },
    capture: async (input) => {
      if (get().role === 'viewer') throw new Error('viewer_cannot_write');
      const event = captureLayer.capture(input);
      await db.events.put({ ...event, acknowledged: false, server_seq: null });
      syncEngine.apply(event);
      const state = syncEngine.getState();
      const workspace = state.workspaceByDevice[options.deviceId];
      if (workspace) await db.workspace_state.put({ doc_id: options.docId, device_id: options.deviceId, state: workspace, updatedAt: parseHlc(workspace.updatedAt).wallTime });
      set({ state, conflicts: state.conflicts, pendingCount: get().pendingCount + 1, knownDevices: Object.keys(state.workspaceByDevice).sort(), recentEvents: syncEngine.getEvents().slice(-20) });
      if (!get().offline) await get().flushPending();
    },
    captureMany: async (inputs) => {
      if (get().role === 'viewer') throw new Error('viewer_cannot_write');
      if (!inputs.length) return;

      const events = inputs.map((input) => captureLayer.capture(input));
      const projectedEngine = new SyncEngine(options.docId);
      projectedEngine.applyMany([...syncEngine.getEvents(), ...events]);
      const projectedState = projectedEngine.getState();
      const workspace = projectedState.workspaceByDevice[options.deviceId];
      const records = events.map((event) => ({ ...event, acknowledged: false, server_seq: null }));

      await db.transaction('rw', db.events, db.workspace_state, async () => {
        await db.events.bulkPut(records);
        if (workspace) await db.workspace_state.put({
          doc_id: options.docId,
          device_id: options.deviceId,
          state: workspace,
          updatedAt: parseHlc(workspace.updatedAt).wallTime,
        });
      });

      syncEngine.applyMany(events);
      const state = syncEngine.getState();
      set({
        state,
        conflicts: state.conflicts,
        pendingCount: get().pendingCount + events.length,
        knownDevices: Object.keys(state.workspaceByDevice).sort(),
        recentEvents: syncEngine.getEvents().slice(-20),
      });
      if (!get().offline) await get().flushPending();
    },
    connect: async () => {
      const token = get().token;
      if (!token || transport.offline) { set({ connectionStatus: 'offline' }); return; }
      set({ connectionStatus: 'syncing' });
      const known = (await db.eventsForDocument(options.docId)).reduce((max, event) => Math.max(max, event.server_seq ?? 0), 0);
      try {
        const pulled = await transport.pullEvents(options.docId, known, token);
        await applyIncoming(pulled.events);
        await get().flushPending();
        transport.connectSocket(options.docId, token, known, { onEvents: applyIncoming, onStatus: (status) => set({ connectionStatus: status }) });
        transport.flushFrames();
        set({ connectionStatus: 'online' });
      } catch (error) { set({ connectionStatus: error instanceof OfflineTransportError ? 'offline' : 'reconnecting', reconnectAttempt: transport.nextBackoffMs() }); }
    },
    flushPending: async () => {
      const token = get().token;
      if (!token || transport.offline) return;
      const pending = await db.pendingEvents(options.docId);
      if (!pending.length) { set({ pendingCount: 0 }); return; }
      set({ connectionStatus: 'syncing' });
      try {
        const response = await transport.sendEvents(options.docId, pending, token);
        for (const accepted of response.accepted) await db.events.update(accepted.event_id, { acknowledged: true, server_seq: accepted.server_seq });
        if (response.duplicates.length) {
          const pulled = await transport.pullEvents(options.docId, 0, token);
          await applyIncoming(pulled.events);
        }
        const acknowledged = response.accepted.map((event) => event.server_seq ?? 0);
        set({ pendingCount: (await db.pendingEvents(options.docId)).length, connectionStatus: 'online', lastSyncAt: Date.now(), latestServerSeq: Math.max(get().latestServerSeq, ...acknowledged), reconnectAttempt: 0 });
      } catch (error) { set({ connectionStatus: error instanceof OfflineTransportError ? 'offline' : 'reconnecting', reconnectAttempt: transport.nextBackoffMs() }); }
    },
    saveVersion: async () => {
      const token = get().token;
      if (!token || transport.offline) return;
      const records = await db.eventsForDocument(options.docId);
      const upToSeq = records.reduce((max, event) => Math.max(max, event.server_seq ?? 0), 0);
      const result = await transport.saveVersion(options.docId, upToSeq, token);
      const state = syncEngine.getState();
      await db.saveSnapshot(options.docId, result.up_to_seq, state);
      await db.trimCoveredEvents(options.docId, result.up_to_seq);
      set({ state, conflicts: state.conflicts, pendingCount: (await db.pendingEvents(options.docId)).length });
    },
  }));
  return { store, db, transport, syncEngine };
}
