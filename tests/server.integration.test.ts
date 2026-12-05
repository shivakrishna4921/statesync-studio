import { afterEach, describe, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { createApp, attachWebSocket } from '../server/app.js';
import { hashPassword, signSession, verifyPassword } from '../server/auth.js';
import type { EventStore, IngestResult, User } from '../server/types.js';
import { formatHlc, reduceEvents, type MaterializedState, type SyncEvent } from '../engine/index.js';

const editor: User = { id: 'editor-id', name: 'editor', role: 'editor', password_hash: hashPassword('editor-demo') };
const viewer: User = { id: 'viewer-id', name: 'viewer', role: 'viewer', password_hash: hashPassword('viewer-demo') };
const docId = 'inspection-report-1';
const uuid = (value: string) => {
  const hex = createHash('md5').update(value).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
};
const ev = (id: string, device: string, seq: number, wallTime: number, path = 'title', value: unknown = id): SyncEvent => ({
  event_id: uuid(id), device_id: device, device_seq: seq, hlc: formatHlc(wallTime, 0, device), seen: seq > 1 ? { [device]: seq - 1 } : {}, doc_id: docId, kind: 'document', path, op: 'set', value, server_seq: null,
});

class MemoryStore implements EventStore {
  readonly users = [editor, viewer];
  readonly events: SyncEvent[] = [];
  readonly states = new Map<string, MaterializedState>();
  sequence = 0;
  eventsAfterError: Error | null = null;
  async findUser(name: string) { return this.users.find((user) => user.name === name) ?? null; }
  async findUserById(id: string) { return this.users.find((user) => user.id === id) ?? null; }
  async createUser(name: string, role: User['role'], passwordHash: string) {
    if (this.users.some((user) => user.name === name)) throw new Error('account_exists');
    const user: User = { id: randomUUID(), name, role, password_hash: passwordHash };
    this.users.push(user);
    return user;
  }
  async updateUserPassword(userId: string, passwordHash: string) {
    const user = this.users.find((candidate) => candidate.id === userId);
    if (!user) throw new Error('user_not_found');
    user.password_hash = passwordHash;
  }
  async ensureDevice() {}
  async documentExists() { return true; }
  async ingest(docId: string, user: User, input: SyncEvent[]): Promise<IngestResult> {
    const accepted: SyncEvent[] = []; const duplicates: string[] = [];
    for (const item of input) {
      const existing = this.events.find((event) => event.event_id === item.event_id);
      if (existing) { duplicates.push(item.event_id); continue; }
      const stored = { ...item, server_seq: ++this.sequence };
      this.events.push(stored); accepted.push(stored);
    }
    this.events.sort((a, b) => (a.server_seq ?? 0) - (b.server_seq ?? 0));
    const state = reduceEvents(docId, this.events.filter((event) => event.doc_id === docId));
    this.states.set(docId, state);
    return { accepted, duplicates, conflicts: state.conflicts, state };
  }
  async eventsAfter(docId: string, afterSeq: number) {
    if (this.eventsAfterError) throw this.eventsAfterError;
    return this.events.filter((event) => event.doc_id === docId && (event.server_seq ?? 0) > afterSeq);
  }
  async allEvents(docId: string) { return this.events.filter((event) => event.doc_id === docId); }
  async saveVersion(_docId: string, upToSeq: number, _snapshot: MaterializedState) { return { id: `version-${upToSeq}`, up_to_seq: upToSeq }; }
}

const stores: MemoryStore[] = [];
const apps: Awaited<ReturnType<typeof createApp>>[] = [];
async function setup() {
  const store = new MemoryStore(); stores.push(store);
  const app = createApp(store); attachWebSocket(app, store); await app.listen({ port: 0 }); apps.push(app);
  const address = app.server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return { store, app, port, editorToken: signSession(editor), viewerToken: signSession(viewer) };
}
afterEach(async () => { for (const app of apps.splice(0)) await app.close(); stores.splice(0); });

describe('Milestone 2 sync server integration', () => {
  it('creates new accounts without allowing registration to replace existing accounts', async () => {
    const { app, store } = await setup();
    const registration = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'new-inspector', password: 'custom-secret', role: 'viewer' },
    });
    expect(registration.statusCode).toBe(201);
    expect(registration.json()).toMatchObject({ ok: true, username: 'new-inspector', role: 'viewer' });
    expect(verifyPassword('custom-secret', (await store.findUser('new-inspector'))!.password_hash!)).toBe(true);

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'editor', password: 'attacker-secret', role: 'viewer' },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toMatchObject({ error: 'account_exists' });
    const editorLogin = await app.inject({ method: 'POST', url: '/api/session', payload: { name: 'editor', password: 'editor-demo' } });
    expect(editorLogin.statusCode).toBe(200);

    const privilegeEscalation = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'new-editor', password: 'custom-secret', role: 'editor' },
    });
    expect(privilegeEscalation.statusCode).toBe(400);
    expect(await store.findUser('new-editor')).toBeNull();
  });

  it('returns a generic server error instead of leaking database details', async () => {
    const { app, store, editorToken } = await setup();
    store.eventsAfterError = new Error('postgres connection details');
    const response = await app.inject({
      method: 'GET',
      url: `/api/docs/${docId}/events`,
      headers: { authorization: `Bearer ${editorToken}` },
    });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: 'internal_server_error' });
  });

  it('requires the current password to change an account password', async () => {
    const { app } = await setup();
    const rejected = await app.inject({
      method: 'POST',
      url: '/api/auth/password',
      payload: { username: 'editor', currentPassword: 'wrong-password', newPassword: 'new-editor-pass' },
    });

    expect(rejected.statusCode).toBe(401);
    const accepted = await app.inject({
      method: 'POST',
      url: '/api/auth/password',
      payload: { username: 'editor', currentPassword: 'editor-demo', newPassword: 'new-editor-pass' },
    });
    expect(accepted.statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/session', payload: { name: 'editor', password: 'editor-demo' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/session', payload: { name: 'editor', password: 'new-editor-pass' } })).statusCode).toBe(200);
  });

  it('rejects malformed sign-in fields with a user-safe 401 response', async () => {
    const { app } = await setup();
    const response = await app.inject({ method: 'POST', url: '/api/session', payload: { name: {}, password: 'a'.repeat(257) } });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: 'invalid_credentials' });
  });

  it('ingests duplicate delivery idempotently and assigns monotonic server_seq', async () => {
    const { app, editorToken, store } = await setup();
    const first = await app.inject({ method: 'POST', url: `/api/docs/${docId}/events`, headers: { authorization: `Bearer ${editorToken}` }, payload: { events: [ev('one', 'a', 1, 1), ev('two', 'a', 2, 2)] } });
    const second = await app.inject({ method: 'POST', url: `/api/docs/${docId}/events`, headers: { authorization: `Bearer ${editorToken}` }, payload: { events: [ev('one', 'a', 1, 1)] } });
    expect(first.statusCode).toBe(200); expect(second.statusCode).toBe(200);
    expect(store.events.map((item) => item.server_seq)).toEqual([1, 2]);
    expect(second.json().duplicates).toEqual([uuid('one')]);
  });

  it('rejects viewer writes at the API boundary', async () => {
    const { app, viewerToken } = await setup();
    const response = await app.inject({ method: 'POST', url: `/api/docs/${docId}/events`, headers: { authorization: `Bearer ${viewerToken}` }, payload: { events: [ev('viewer-event', 'viewer-device', 1, 1)] } });
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toBe('viewer_cannot_write');
  });

  it('rejects viewer conflict-resolution writes over WebSocket', async () => {
    const { app, port, viewerToken } = await setup();
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?doc_id=${docId}&token=${viewerToken}`);
    const error = new Promise<string>((resolve, reject) => {
      socket.once('error', reject);
      socket.on('message', (raw) => {
        const message = JSON.parse(raw.toString()) as { type?: string; error?: string };
        if (message.type === 'error') resolve(message.error ?? '');
      });
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject);
      socket.on('message', (raw) => {
        if ((JSON.parse(raw.toString()) as { type?: string }).type === 'ready') resolve();
      });
    });
    socket.send(JSON.stringify({ type: 'events', events: [ev('viewer-conflict', 'viewer-device', 1, 1)] }));
    await expect(error).resolves.toBe('viewer_cannot_write');
    socket.close();
    await app.close();
    apps.splice(apps.indexOf(app), 1);
  });

  it('serves catch-up events in global server sequence order', async () => {
    const { app, editorToken } = await setup();
    await app.inject({ method: 'POST', url: `/api/docs/${docId}/events`, headers: { authorization: `Bearer ${editorToken}` }, payload: { events: [ev('one', 'a', 1, 1), ev('two', 'b', 1, 2), ev('three', 'a', 2, 3)] } });
    const response = await app.inject({ method: 'GET', url: `/api/docs/${docId}/events?after_seq=1`, headers: { authorization: `Bearer ${editorToken}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json().events.map((item: SyncEvent) => item.event_id)).toEqual([uuid('two'), uuid('three')]);
  });

  it('broadcasts ordered events to two WebSocket clients and supports catch-up', async () => {
    const { app, port, editorToken } = await setup();
    const received: string[][] = [[], []];
    const sockets = [0, 1].map((index) => new WebSocket(`ws://127.0.0.1:${port}/ws?doc_id=${docId}&token=${editorToken}`));
    await Promise.all(sockets.map((socket, index) => new Promise<void>((resolve, reject) => {
      socket.once('error', reject);
      socket.on('message', (raw) => { const message = JSON.parse(raw.toString()); if (message.type === 'ready') resolve(); if (message.type === 'events') received[index].push(...message.events.map((item: SyncEvent) => item.event_id)); });
    })));
    sockets[0].send(JSON.stringify({ type: 'events', events: [ev('ws-one', 'a', 1, 1)] }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(received[1]).toContain(uuid('ws-one'));
    sockets[1].send(JSON.stringify({ type: 'catch_up', after_seq: 0 }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(received[1]).toContain(uuid('ws-one'));
    sockets.forEach((socket) => socket.close());
    await app.close();
    apps.splice(apps.indexOf(app), 1);
  });
});
