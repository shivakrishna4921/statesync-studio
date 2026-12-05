import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStateSyncDB, type LocalEventRecord } from '../client/db.js';
import { createClientStore } from '../client/store.js';
import { OfflineTransportError, TransportAdapter } from '../client/transportAdapter.js';
import { formatHlc, type SyncEvent } from '../engine/index.js';

const docId = 'doc-client-test';
const event = (id: string, seq: number, server_seq: number | null = null): SyncEvent => ({ event_id: id, device_id: 'device-a', device_seq: seq, hlc: formatHlc(seq, 0, 'device-a'), seen: seq > 1 ? { 'device-a': seq - 1 } : {}, doc_id: docId, kind: 'document', path: 'title', op: 'set', value: id, server_seq });
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const sockets: Array<{ close: () => void }> = [];

const fakeSocketFactory = () => {
  const socket = { readyState: 0, send: (_frame: string) => {}, close: () => {}, onopen: () => {}, onmessage: (_message: MessageEvent) => {}, onclose: () => {}, onerror: () => {} } as unknown as WebSocket;
  sockets.push(socket);
  return socket;
};

afterEach(async () => { for (const socket of sockets.splice(0)) socket.close(); vi.unstubAllGlobals(); });

describe('Milestone 3 Dexie local persistence', () => {
  it('persists events across a simulated browser reload', async () => {
    const name = `reload-${Date.now()}-${Math.random()}`;
    const first = createStateSyncDB(name);
    const record: LocalEventRecord = { ...event('reload-event', 1), acknowledged: false, server_seq: null };
    await first.events.put(record);
    await first.close();
    const second = createStateSyncDB(name);
    await expect(second.eventsForDocument(docId)).resolves.toEqual([record]);
    await second.delete();
  });

  it('trims only acknowledged events covered by a saved server snapshot', async () => {
    const name = `trim-${Date.now()}-${Math.random()}`;
    const db = createStateSyncDB(name);
    await db.events.bulkPut([
      { ...event('covered', 1, 4), acknowledged: true, server_seq: 4 },
      { ...event('pending', 2), acknowledged: false, server_seq: null },
      { ...event('future', 3, 6), acknowledged: true, server_seq: 6 },
    ]);
    expect(await db.trimCoveredEvents(docId, 4)).toBe(1);
    expect((await db.eventsForDocument(docId)).map((item) => item.event_id)).toEqual(['future', 'pending']);
    await db.delete();
  });
});

describe('Milestone 3 TransportAdapter and Zustand sync loop', () => {
  it('uses secure WebSockets for a same-origin HTTPS page', () => {
    vi.stubGlobal('window', { location: { protocol: 'https:', host: 'statesync.example' } });
    let socketUrl = '';
    const transport = new TransportAdapter({
      websocketFactory: (url) => {
        socketUrl = url;
        return fakeSocketFactory();
      },
    });

    transport.connectSocket(docId, 'token', 0, { onEvents: () => {} });

    expect(socketUrl).toBe(`wss://statesync.example/ws?doc_id=${docId}&token=token`);
  });

  it('persists a context restore as one local batch', async () => {
    const name = `context-batch-${Date.now()}-${Math.random()}`;
    const db = createStateSyncDB(name);
    const client = createClientStore({ docId, deviceId: 'device-a', db, now: () => 100 });
    await client.store.getState().captureMany([
      { kind: 'context', path: 'stage', op: 'set', value: 'Notes' },
      { kind: 'context', path: 'selection', op: 'set', value: ['check-1'] },
      { kind: 'context', path: 'accessibility', op: 'set', value: { textSize: 'large', highContrast: true, reducedMotion: false, focusTarget: { itemId: null, control: null }, readingPosition: { section: 'Notes', itemId: null, offset: 0 } } },
      { kind: 'context', path: 'activeSection', op: 'set', value: 'evidence' },
    ]);

    expect(await db.eventsForDocument(docId)).toHaveLength(4);
    expect(await db.workspace_state.get([docId, 'device-a'])).toMatchObject({
      state: { stage: 'Notes', selection: ['check-1'], activeSection: 'evidence' },
    });
    expect(client.store.getState().pendingCount).toBe(4);
    await db.delete();
  });

  it('rolls back every context event when a batch write fails', async () => {
    const name = `context-batch-failure-${Date.now()}-${Math.random()}`;
    const db = createStateSyncDB(name);
    db.events.hook('creating', (_primaryKey, record) => {
      if (record.path === 'selection') throw new Error('injected_write_failure');
    });
    const client = createClientStore({ docId, deviceId: 'device-a', db, now: () => 100 });

    await expect(client.store.getState().captureMany([
      { kind: 'context', path: 'stage', op: 'set', value: 'Notes' },
      { kind: 'context', path: 'selection', op: 'set', value: ['check-1'] },
      { kind: 'context', path: 'activeSection', op: 'set', value: 'evidence' },
    ])).rejects.toThrow('injected_write_failure');

    expect(await db.eventsForDocument(docId)).toHaveLength(0);
    expect(await db.workspace_state.toArray()).toHaveLength(0);
    expect(client.store.getState().pendingCount).toBe(0);
    await db.delete();
  });

  it('pauses outbound HTTP while offline and sends after reconnect', async () => {
    let calls = 0;
    const transport = new TransportAdapter({ fetchImpl: async () => { calls += 1; return response({ accepted: [], duplicates: [] }); } });
    transport.setOffline(true);
    await expect(transport.sendEvents(docId, [{ ...event('queued', 1), acknowledged: false, server_seq: null }], 'token')).rejects.toBeInstanceOf(OfflineTransportError);
    expect(calls).toBe(0);
    transport.setOffline(false);
    await transport.sendEvents(docId, [{ ...event('queued', 1), acknowledged: false, server_seq: null }], 'token');
    expect(calls).toBe(1);
    expect(transport.nextBackoffMs()).toBe(500);
    expect(transport.nextBackoffMs()).toBe(1000);
  });

  it('pulls catch-up events and drains locally queued events after reconnect', async () => {
    const name = `store-${Date.now()}-${Math.random()}`;
    const db = createStateSyncDB(name);
    const requests: string[] = [];
    const transport = new TransportAdapter({
      fetchImpl: async (input, init) => {
        requests.push(`${init?.method ?? 'GET'} ${String(input)}`);
        if (String(input).includes('/api/session')) return response({ token: 'token', user: { id: 'editor', name: 'editor', role: 'editor' } });
        if (String(input).includes('after_seq')) return response({ events: [event('server-event', 1, 7)] });
        const payload = JSON.parse(String(init?.body)) as { events: LocalEventRecord[] };
        return response({ accepted: payload.events.map((item, index) => ({ ...item, server_seq: 8 + index })), duplicates: [] });
      },
      websocketFactory: fakeSocketFactory,
    });
    const client = createClientStore({ docId, deviceId: 'device-a', db, transport, now: () => 100 });
    await client.store.getState().login('editor', 'editor-demo');
    await client.store.getState().toggleOffline(true);
    await client.store.getState().capture({ kind: 'document', path: 'title', op: 'set', value: 'Offline title' });
    expect(client.store.getState().pendingCount).toBe(1);
    expect(await db.pendingEvents(docId)).toHaveLength(1);
    await client.store.getState().toggleOffline(false);
    expect(client.store.getState().pendingCount).toBe(0);
    expect(client.store.getState().state?.document.title).toBe('Offline title');
    expect(requests.some((request) => request.startsWith('GET') && request.includes('after_seq'))).toBe(true);
    expect(requests.some((request) => request.startsWith('POST') && request.includes('/events'))).toBe(true);
    expect((await db.eventsForDocument(docId)).filter((item) => item.device_id === 'device-a' && item.acknowledged)).not.toHaveLength(0);
    await db.delete();
  });
});
