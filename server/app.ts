import Fastify, { type FastifyInstance } from 'fastify';
import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { bearerToken, hashPassword, signSession, verifyPassword, verifySession } from './auth.js';
import { validateEvents } from './validation.js';
import type { EventStore, User } from './types.js';
import type { SyncEvent } from '../engine/index.js';

interface SocketClient { socket: WebSocket; docId: string; user: User; }
const clients = new Set<SocketClient>();

function authUser(store: EventStore, authorization: string | undefined): Promise<User> {
  const token = bearerToken(authorization);
  if (!token) throw new Error('missing_session');
  const claims = verifySession(token);
  return store.findUserById(claims.sub).then((user) => {
    if (!user || user.role !== claims.role) throw new Error('invalid_session');
    return user;
  });
}

type NextRequestHandler = (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;

function send(socket: WebSocket, payload: unknown): void { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload)); }
function broadcast(docId: string, events: SyncEvent[]): void {
  for (const client of clients) if (client.docId === docId) send(client.socket, { type: 'events', events });
}

export function createApp(store: EventStore, nextHandler?: NextRequestHandler): FastifyInstance {
  const app = Fastify({ logger: process.env.NODE_ENV === 'production', bodyLimit: 8 * 1024 * 1024 });
  app.setErrorHandler((error, request, reply) => {
    const statusCode = error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
    const status = statusCode < 500 ? statusCode : 500;
    if (status === 500) request.log.error({ err: error }, 'Request failed');
    return reply.code(status).send({ error: status === 500 ? 'internal_server_error' : error instanceof Error ? error.message : 'request_failed' });
  });
  app.get('/health', async () => ({ ok: true, service: 'statesync-sync-server' }));
  app.get('/ready', async () => ({ ok: true, service: 'statesync-sync-server', ready: true }));

  app.post<{ Body: { name?: string; password?: string } }>('/api/session', async (request, reply) => {
    const name = typeof request.body?.name === 'string' ? request.body.name.trim() : '';
    const password = typeof request.body?.password === 'string' ? request.body.password : '';
    if (!name || name.length > 64 || !password || password.length > 256) return reply.code(401).send({ error: 'invalid_credentials' });
    const user = await store.findUser(name);
    if (!user || !user.password_hash || !verifyPassword(password, user.password_hash)) return reply.code(401).send({ error: 'invalid_credentials' });
    return { token: signSession(user), user: { id: user.id, name: user.name, role: user.role } };
  });

  app.post<{ Body: { username?: unknown; password?: unknown; role?: unknown } }>('/api/auth/register', async (request, reply) => {
    const username = typeof request.body?.username === 'string' ? request.body.username.trim() : '';
    const password = request.body?.password;
    const role = request.body?.role;
    if (!username || username.length > 64 || typeof password !== 'string' || password.length < 8 || password.length > 256 || (role !== undefined && role !== 'viewer')) {
      return reply.code(400).send({ error: 'invalid_credentials' });
    }
    try {
      const user = await store.createUser(username, 'viewer', hashPassword(password));
      return reply.code(201).send({ ok: true, username: user.name, role: user.role });
    } catch (error) {
      if (error instanceof Error && (error.message === 'account_exists' || (error as Error & { code?: string }).code === '23505')) {
        return reply.code(409).send({ error: 'account_exists' });
      }
      throw error;
    }
  });

  app.post<{ Body: { username?: unknown; currentPassword?: unknown; newPassword?: unknown } }>('/api/auth/password', async (request, reply) => {
    const username = typeof request.body?.username === 'string' ? request.body.username.trim() : '';
    const currentPassword = request.body?.currentPassword;
    const newPassword = request.body?.newPassword;
    if (!username || typeof currentPassword !== 'string' || !currentPassword || typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 256) {
      return reply.code(400).send({ error: 'invalid_credentials' });
    }
    const user = await store.findUser(username);
    if (!user?.password_hash || !verifyPassword(currentPassword, user.password_hash)) return reply.code(401).send({ error: 'invalid_credentials' });
    await store.updateUserPassword(user.id, hashPassword(newPassword));
    return { ok: true, username: user.name };
  });

  app.post<{ Params: { docId: string }; Body: { events?: unknown } }>('/api/docs/:docId/events', async (request, reply) => {
    try {
      const user = await authUser(store, request.headers.authorization);
      if (user.role !== 'editor') return reply.code(403).send({ error: 'viewer_cannot_write' });
      const events = validateEvents(request.params.docId, request.body?.events);
      const result = await store.ingest(request.params.docId, user, events);
      broadcast(request.params.docId, result.accepted);
      return { accepted: result.accepted, duplicates: result.duplicates, conflicts: result.conflicts };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'request_failed';
      const code = message.includes('session') ? 401 : message.includes('viewer') || message.includes('owned') ? 403 : message.includes('not_found') ? 404 : message.includes('invalid_') || message.includes('too_large') ? 400 : 500;
      if (code === 500) request.log.error({ err: error }, 'Event ingest failed');
      return reply.code(code).send({ error: code === 500 ? 'internal_server_error' : message });
    }
  });

  app.get<{ Params: { docId: string }; Querystring: { after_seq?: string } }>('/api/docs/:docId/events', async (request, reply) => {
    try {
      await authUser(store, request.headers.authorization);
      const afterSeq = Number(request.query.after_seq ?? 0);
      if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) return reply.code(400).send({ error: 'invalid_after_seq' });
      return { events: await store.eventsAfter(request.params.docId, afterSeq) };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'request_failed';
      const code = message.includes('session') ? 401 : 500;
      if (code === 500) request.log.error({ err: error }, 'Event retrieval failed');
      return reply.code(code).send({ error: code === 500 ? 'internal_server_error' : message });
    }
  });

  app.post<{ Params: { docId: string }; Body: { up_to_seq?: number } }>('/api/docs/:docId/versions', async (request, reply) => {
    try {
      const user = await authUser(store, request.headers.authorization);
      if (user.role !== 'editor') return reply.code(403).send({ error: 'viewer_cannot_write' });
      const events = await store.allEvents(request.params.docId);
      const upToSeq = request.body?.up_to_seq ?? events.at(-1)?.server_seq ?? 0;
      if (!Number.isSafeInteger(upToSeq) || upToSeq < 0) return reply.code(400).send({ error: 'invalid_up_to_seq' });
      const { reduceEvents } = await import('../engine/index.js');
      return await store.saveVersion(request.params.docId, upToSeq, reduceEvents(request.params.docId, events.filter((event) => (event.server_seq ?? 0) <= upToSeq)));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'request_failed';
      const code = message.includes('session') ? 401 : message.startsWith('invalid_') ? 400 : 500;
      if (code === 500) request.log.error({ err: error }, 'Version save failed');
      return reply.code(code).send({ error: code === 500 ? 'internal_server_error' : message });
    }
  });

  app.all('/*', async (request, reply) => {
    if (!nextHandler) return reply.code(404).send({ error: 'not_found' });
    reply.hijack();
    await nextHandler(request.raw, reply.raw);
  });

  return app;
}

export function attachWebSocket(app: FastifyInstance, store: EventStore): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });
  app.server.on('upgrade', async (request, socket, head) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') { socket.destroy(); return; }
    try {
      const token = url.searchParams.get('token');
      if (!token) throw new Error('missing_session');
      const claims = verifySession(token);
      const user = await store.findUserById(claims.sub);
      const docId = url.searchParams.get('doc_id');
      if (!user || user.role !== claims.role || !docId) throw new Error('invalid_session');
      wss.handleUpgrade(request, socket, head, (ws) => {
        const client: SocketClient = { socket: ws, docId, user };
        const sessionTimer = setTimeout(() => ws.close(4001, 'session_expired'), Math.max(0, claims.exp * 1000 - Date.now()));
        clients.add(client);
        send(ws, { type: 'ready', doc_id: docId });
        ws.on('message', async (raw) => {
          try {
            const message = JSON.parse(raw.toString()) as { type?: string; after_seq?: number; events?: unknown };
            if (message.type === 'catch_up') send(ws, { type: 'events', events: await store.eventsAfter(docId, Number(message.after_seq ?? 0)) });
            else if (message.type === 'events') {
              if (user.role !== 'editor') { send(ws, { type: 'error', error: 'viewer_cannot_write' }); return; }
              const events = validateEvents(docId, message.events);
              const result = await store.ingest(docId, user, events);
              broadcast(docId, result.accepted);
              send(ws, { type: 'ack', accepted: result.accepted, duplicates: result.duplicates, conflicts: result.conflicts });
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : 'request_failed';
            const expected = message.includes('session') || message.includes('viewer') || message.startsWith('invalid_') || message.includes('owned');
            if (!expected) app.log.error({ err: error }, 'WebSocket request failed');
            send(ws, { type: 'error', error: expected ? message : 'internal_server_error' });
          }
        });
        ws.on('close', () => { clearTimeout(sessionTimer); clients.delete(client); });
      });
    } catch { socket.destroy(); }
  });
  return wss;
}
