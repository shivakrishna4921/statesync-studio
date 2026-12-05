'use client';

import { create } from 'zustand';
import { CaptureLayer, SyncEngine, restore, parseHlc, type CaptureInput, type MaterializedState, type SyncEvent } from '../engine/index.js';
import { createStateSyncDB, type LocalEventRecord, type StateSyncDB } from './db.js';
import { ApiError, OfflineTransportError, TransportAdapter, type ConnectionStatus } from './transportAdapter.js';

const MAX_PENDING_BATCH = 100;

interface ClientStore {
  docId: string;
  deviceId: string;
  token: string | null;
  role: 'editor' | 'viewer' | null;
  authMessage: string | null;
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
  restoreSession: () => Promise<void>;
  toggleOffline: (value: boolean) => Promise<void>;
  restoreLocal: () => Promise<void>;
  capture: (input: { kind: 'document' | 'context'; path: string; op: SyncEvent['op']; value: unknown }) => Promise<void>;
  captureMany: (inputs: CaptureInput[]) => Promise<void>;
  connect: () => Promise<void>;
  flushPending: () => Promise<void>;
  saveVersion: () => Promise<void>;
}

export interface ClientStoreOptions { docId: string; deviceId: string; db?: StateSyncDB; transport?: TransportAdapter; now?: () => number; }

interface StoredSession {
  token: string;
  user: { id: string; name: string; role: 'editor' | 'viewer' };
}

function isStoredSession(value: unknown): value is StoredSession {
  if (!value || typeof value !== 'object') return false;
  const session = value as { token?: unknown; user?: { id?: unknown; name?: unknown; role?: unknown } | null };
  const user = session.user;
  return typeof session.token === 'string'
    && user !== null
    && typeof user === 'object'
    && typeof user.id === 'string'
    && typeof user.name === 'string'
    && (user.role === 'editor' || user.role === 'viewer');
}

export function createClientStore(options: ClientStoreOptions) {
  const db = options.db ?? createStateSyncDB();
  const transport = options.transport ?? new TransportAdapter();
  const captureLayer = new CaptureLayer(options.deviceId, options.docId, options.now);
  const syncEngine = new SyncEngine(options.docId);
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let connecting = false;
  let flushing = false;
  let scheduleReconnect = () => {};
  const cancelReconnect = () => {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
  };
  const clearSession = async (error: ApiError) => {
    await db.meta.delete('session');
    store.setState({ token: null, role: null, authMessage: error.message, connectionStatus: 'offline', reconnectAttempt: 0 });
  };
  const isSessionError = (error: unknown): error is ApiError => error instanceof ApiError
    && ['missing_session', 'invalid_session', 'expired_session'].includes(error.code);

  const applyIncoming = async (events: SyncEvent[]) => {
    for (const event of events) { captureLayer.observe(event); syncEngine.apply(event, false); await db.events.put({ ...event, acknowledged: true, server_seq: event.server_seq }); }
    const state = syncEngine.getState();
    const lastSeq = events.reduce((max, event) => Math.max(max, event.server_seq ?? 0), 0);
    if (events.length) await db.saveSnapshot(options.docId, lastSeq, state);
    for (const [deviceId, workspace] of Object.entries(state.workspaceByDevice)) await db.workspace_state.put({ doc_id: options.docId, device_id: deviceId, state: workspace, updatedAt: parseHlc(workspace.updatedAt).wallTime });
    const pending = await db.pendingEvents(options.docId);
    store.setState({ state, conflicts: state.conflicts, pendingCount: pending.length, recentEvents: syncEngine.getEvents().slice(-20), lastSyncAt: Date.now(), latestServerSeq: Math.max(store.getState().latestServerSeq, ...events.map((event) => event.server_seq ?? 0)), knownDevices: Object.keys(state.workspaceByDevice).sort() });
  };

  const store = create<ClientStore>((set, get) => ({
    docId: options.docId, deviceId: options.deviceId, token: null, role: null, authMessage: null, connectionStatus: 'offline', offline: false, pendingCount: 0, conflicts: [], recentEvents: [], lastSyncAt: null, latestServerSeq: 0, knownDevices: [], reconnectAttempt: 0, state: null,
    login: async (name, password) => { const session = await transport.login(name, password); await db.meta.put({ key: 'session', value: session }); set({ token: session.token, role: session.user.role, authMessage: null }); await get().restoreLocal(); },
    restoreSession: async () => {
      const saved = await db.meta.get('session');
      if (isStoredSession(saved?.value)) {
        set({ token: saved.value.token, role: saved.value.user.role });
      } else {
        if (saved) await db.meta.delete('session');
        set({ token: null, role: null, authMessage: null });
      }
      await get().restoreLocal();
      if (get().token) await get().connect();
    },
    toggleOffline: async (value) => {
      transport.setOffline(value);
      if (value && reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      set({ offline: value, connectionStatus: value ? 'offline' : 'reconnecting' });
      if (!value) await get().connect();
    },
    restoreLocal: async () => {
      const records = await db.eventsForDocument(options.docId);
      for (const event of records) captureLayer.observe(event);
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
      if (connecting) return;
      connecting = true;
      set({ connectionStatus: 'syncing' });
      try {
        const known = (await db.eventsForDocument(options.docId)).reduce((max, event) => Math.max(max, event.server_seq ?? 0), 0);
        const pulled = await transport.pullEvents(options.docId, known, token);
        await applyIncoming(pulled.events);
        await get().flushPending();
        if (!get().token) return;
        transport.connectSocket(options.docId, token, known, { onEvents: applyIncoming, onStatus: (status) => {
          if (status === 'online') {
            cancelReconnect();
            set({ connectionStatus: status, reconnectAttempt: 0 });
            void get().flushPending();
          } else {
            set({ connectionStatus: status });
            scheduleReconnect();
          }
        } });
        transport.flushFrames();
      } catch (error) {
        if (isSessionError(error)) await clearSession(error);
        else if (error instanceof OfflineTransportError) set({ connectionStatus: 'offline' });
        else scheduleReconnect();
      } finally { connecting = false; }
    },
    flushPending: async () => {
      const token = get().token;
      if (!token || transport.offline || flushing) return;
      flushing = true;
      try {
        while (true) {
          const pending = (await db.pendingEvents(options.docId)).slice(0, MAX_PENDING_BATCH);
          if (!pending.length) { set({ pendingCount: 0, connectionStatus: 'online' }); break; }
          set({ connectionStatus: 'syncing' });
          const response = await transport.sendEvents(options.docId, pending, token);
          for (const accepted of response.accepted) await db.events.update(accepted.event_id, { acknowledged: true, server_seq: accepted.server_seq });
          if (response.duplicates.length) {
            const pulled = await transport.pullEvents(options.docId, 0, token);
            await applyIncoming(pulled.events);
          }
          const acknowledged = response.accepted.map((event) => event.server_seq ?? 0);
          const remaining = await db.pendingEvents(options.docId);
          set({ pendingCount: remaining.length, connectionStatus: remaining.length ? 'syncing' : 'online', lastSyncAt: Date.now(), latestServerSeq: Math.max(get().latestServerSeq, ...acknowledged), reconnectAttempt: 0 });
          if (response.accepted.length === 0 && response.duplicates.length === 0) {
            scheduleReconnect();
            break;
          }
          if (!remaining.length) break;
        }
      } catch (error) {
        if (isSessionError(error)) await clearSession(error);
        else if (error instanceof OfflineTransportError) set({ connectionStatus: 'offline' });
        else scheduleReconnect();
      } finally { flushing = false; }
    },
    saveVersion: async () => {
      const token = get().token;
      if (!token || transport.offline) return;
      const records = await db.eventsForDocument(options.docId);
      const upToSeq = records.reduce((max, event) => Math.max(max, event.server_seq ?? 0), 0);
      const result = await transport.saveVersion(options.docId, upToSeq, token);
      const state = syncEngine.getState();
      await db.saveSnapshot(options.docId, result.up_to_seq, state);
      set({ state, conflicts: state.conflicts, pendingCount: (await db.pendingEvents(options.docId)).length });
    },
  }));
  scheduleReconnect = () => {
    if (!store.getState().token || transport.offline || reconnectTimer) return;
    const delay = transport.nextBackoffMs();
    store.setState({ connectionStatus: 'reconnecting', reconnectAttempt: delay });
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void store.getState().connect();
    }, delay);
  };
  return { store, db, transport, syncEngine };
}
