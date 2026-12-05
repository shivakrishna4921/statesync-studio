import { createApp, attachWebSocket } from './app.js';
import { createPgStore } from './pgStore.js';
import { MemoryEventStore } from './memoryStore.js';
import next from 'next';

if (process.env.NODE_ENV === 'production' && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32)) {
  throw new Error('SESSION_SECRET must be configured with at least 32 characters in production.');
}

const store = process.env.STATESYNC_MEMORY === '1' ? new MemoryEventStore() : createPgStore();
const createNextApp = next as unknown as (options: { dev: boolean; hostname: string }) => { prepare: () => Promise<void>; getRequestHandler: () => (request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => void | Promise<void> };
const nextApp = createNextApp({ dev: false, hostname: '0.0.0.0' });
await nextApp.prepare();
const app = createApp(store, nextApp.getRequestHandler());
attachWebSocket(app, store);
const port = Number(process.env.PORT ?? 3000);
await app.listen({ port, host: '0.0.0.0' });
console.log(`StateSync server listening on ${port}`);

const shutdown = async () => { await app.close(); if ('pool' in store) await store.pool.end(); process.exit(0); };
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
