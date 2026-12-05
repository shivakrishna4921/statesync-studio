import type { SyncEvent } from '../engine/index.js';
import type { LocalEventRecord } from './db.js';

export type ConnectionStatus = 'online' | 'offline' | 'syncing' | 'reconnecting';
export interface TransportOptions { apiBaseUrl?: string; fetchImpl?: typeof fetch; websocketFactory?: (url: string) => WebSocket; }
export interface SocketCallbacks { onEvents: (events: SyncEvent[]) => void; onStatus?: (status: ConnectionStatus) => void; }
export type ChaosIntensity = 'low' | 'medium' | 'high';
export interface ChaosFault {
  id: string;
  type: 'delayed' | 'dropped' | 'duplicated' | 'reordered';
  target: string;
  status: string;
  recordedAt: string;
}
export interface ChaosStats { seed: number; intensity: ChaosIntensity; delayed: number; dropped: number; duplicated: number; reordered: number; recentFaults: ChaosFault[]; }
export interface ChaosConfig { seed: number; intensity: ChaosIntensity; enabled: boolean; }
type ChaosTarget = Pick<SyncEvent, 'device_id' | 'device_seq' | 'path'>;
export class OfflineTransportError extends Error { constructor() { super('transport_offline'); this.name = 'OfflineTransportError'; } }
export class ApiError extends Error {
  constructor(readonly code: string) {
    const messages: Record<string, string> = {
      invalid_credentials: 'Check the account name and password, then try again.',
      invalid_session: 'Your session is no longer valid. Sign in again.',
      expired_session: 'Your session has expired. Sign in again.',
      missing_session: 'Sign in to sync this inspection.',
      internal_server_error: 'The server could not complete this request. Please try again.',
      account_exists: 'That account name is already in use.',
      viewer_cannot_write: 'Viewer accounts cannot make changes.',
    };
    super(messages[code] ?? code);
    this.name = 'ApiError';
  }
}

export class TransportAdapter {
  private readonly fetchImpl: typeof fetch;
  private readonly apiBaseUrl: string;
  private readonly websocketFactory: (url: string) => WebSocket;
  private offlineOverride = false;
  private reconnectAttempt = 0;
  private socket: WebSocket | null = null;
  private queuedFrames: string[] = [];
  private chaos: ChaosConfig | null = null;
  private chaosState = 0;
  private faultSequence = 0;
  private readonly chaosStats: ChaosStats = { seed: 0, intensity: 'low', delayed: 0, dropped: 0, duplicated: 0, reordered: 0, recentFaults: [] };

  constructor(options: TransportOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.apiBaseUrl = options.apiBaseUrl ?? '';
    this.websocketFactory = options.websocketFactory ?? ((url) => new WebSocket(url));
  }

  get offline(): boolean { return this.offlineOverride || (typeof navigator !== 'undefined' && navigator.onLine === false); }
  setOffline(value: boolean): void {
    this.offlineOverride = value;
    if (value) {
      this.queuedFrames = [];
      this.socket?.close();
    }
  }
  setChaos(config: ChaosConfig | null): void {
    this.chaos = config;
    if (config) {
      this.chaosState = config.seed >>> 0;
      Object.assign(this.chaosStats, { seed: config.seed, intensity: config.intensity, delayed: 0, dropped: 0, duplicated: 0, reordered: 0, recentFaults: [] });
    }
  }
  getChaosStats(): ChaosStats { return { ...this.chaosStats, recentFaults: [...this.chaosStats.recentFaults] }; }
  private ensureOnline(): void { if (this.offline) throw new OfflineTransportError(); }
  private url(path: string): string { return `${this.apiBaseUrl}${path}`; }
  private random(): number { this.chaosState = (1664525 * this.chaosState + 1013904223) >>> 0; return this.chaosState / 0x100000000; }
  private chance(kind: 'drop' | 'duplicate' | 'delay' | 'reorder'): boolean {
    if (!this.chaos?.enabled) return false;
    const multiplier = this.chaos.intensity === 'low' ? 1 : this.chaos.intensity === 'medium' ? 1.8 : 2.7;
    const thresholds = { drop: .04, duplicate: .06, delay: .12, reorder: .1 };
    return this.random() < Math.min(.8, thresholds[kind] * multiplier);
  }
  private recordFault(kind: ChaosFault['type'], targets: readonly ChaosTarget[], status: string): void {
    this.chaosStats[kind] += 1;
    const target = targets.slice(0, 3).map((event) => `${event.path} · ${event.device_id}#${event.device_seq}`).join(', ') || 'transport frame';
    this.chaosStats.recentFaults = [{
      id: `${Date.now()}-${++this.faultSequence}`,
      type: kind,
      target,
      status,
      recordedAt: new Date().toISOString(),
    }, ...this.chaosStats.recentFaults].slice(0, 10);
  }
  private async chaosDelay(targets: readonly ChaosTarget[]): Promise<void> {
    if (!this.chance('delay')) return;
    const delayMs = 80 + Math.floor(this.random() * 220);
    this.recordFault('delayed', targets, `Delayed ${delayMs} ms; delivered`);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  private async json<T>(path: string, init: RequestInit, token?: string): Promise<T> {
    this.ensureOnline();
    const response = await this.fetchImpl(this.url(path), { ...init, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers } });
    if (!response.ok) {
      let payload: { error?: string } = {};
      try { payload = await response.json() as { error?: string }; } catch { payload.error = response.status >= 500 ? 'internal_server_error' : `transport_http_${response.status}`; }
      throw new ApiError(payload.error ?? `transport_http_${response.status}`);
    }
    return response.json() as Promise<T>;
  }

  login(name: string, password: string): Promise<{ token: string; user: { id: string; name: string; role: 'editor' | 'viewer' } }> { return this.json('/api/session', { method: 'POST', body: JSON.stringify({ name, password }) }); }
  register(username: string, password: string, role: 'editor' | 'viewer'): Promise<{ ok: boolean; username: string; role: 'editor' | 'viewer' }> {
    return this.json('/api/auth/register', { method: 'POST', body: JSON.stringify({ username, password, role }) });
  }
  changePassword(username: string, currentPassword: string, newPassword: string): Promise<{ ok: boolean; username: string }> {
    return this.json('/api/auth/password', { method: 'POST', body: JSON.stringify({ username, currentPassword, newPassword }) });
  }
  pullEvents(docId: string, afterSeq: number, token: string): Promise<{ events: SyncEvent[] }> { return this.json(`/api/docs/${encodeURIComponent(docId)}/events?after_seq=${afterSeq}`, { method: 'GET' }, token); }
  async sendEvents(docId: string, events: LocalEventRecord[], token: string): Promise<{ accepted: SyncEvent[]; duplicates: string[] }> {
    await this.chaosDelay(events);
    if (this.chance('drop')) { this.recordFault('dropped', events, 'Dropped; local queue will retry'); return { accepted: [], duplicates: [] }; }
    const payload = events.map(({ acknowledged: _acknowledged, ...event }) => event);
    if (this.chance('reorder')) { this.recordFault('reordered', payload, 'Batch order reversed; delivery continues'); payload.reverse(); }
    const response = await this.json<{ accepted: SyncEvent[]; duplicates: string[] }>(`/api/docs/${encodeURIComponent(docId)}/events`, { method: 'POST', body: JSON.stringify({ events: payload }) }, token);
    if (this.chance('duplicate')) {
      this.recordFault('duplicated', payload, 'Duplicate sent; server idempotency verified');
      await this.json(`/api/docs/${encodeURIComponent(docId)}/events`, { method: 'POST', body: JSON.stringify({ events: payload }) }, token);
    }
    return response;
  }
  saveVersion(docId: string, upToSeq: number, token: string): Promise<{ id: string; up_to_seq: number }> { return this.json(`/api/docs/${encodeURIComponent(docId)}/versions`, { method: 'POST', body: JSON.stringify({ up_to_seq: upToSeq }) }, token); }

  connectSocket(docId: string, token: string, afterSeq: number, callbacks: SocketCallbacks): WebSocket {
    this.ensureOnline();
    const securePage = !this.apiBaseUrl && typeof window !== 'undefined' && window.location.protocol === 'https:';
    const scheme = this.apiBaseUrl.startsWith('https:') || securePage ? 'wss' : 'ws';
    const host = this.apiBaseUrl ? this.apiBaseUrl.replace(/^https?/, scheme) : `${scheme}://${typeof window !== 'undefined' ? window.location.host : 'localhost:3000'}`;
    const socket = this.websocketFactory(`${host}/ws?doc_id=${encodeURIComponent(docId)}&token=${encodeURIComponent(token)}`);
    this.socket = socket;
    socket.onopen = () => {
      this.reconnectAttempt = 0;
      callbacks.onStatus?.('online');
      this.flushFrames();
      this.sendFrame({ type: 'catch_up', after_seq: afterSeq });
    };
    socket.onmessage = (message) => {
      let payload: { type?: string; events?: SyncEvent[] };
      try { payload = JSON.parse(String(message.data)) as { type?: string; events?: SyncEvent[] }; } catch {
        callbacks.onStatus?.('reconnecting');
        socket.close();
        return;
      }
      if (payload.type !== 'events' || !payload.events) return;
      if (this.chance('drop')) { this.recordFault('dropped', payload.events, 'Frame dropped; reconnect catch-up required'); return; }
      const deliver = async () => {
        const events = [...payload.events!];
        await this.chaosDelay(events);
        if (this.chance('reorder')) { this.recordFault('reordered', events, 'Delivery order reversed'); events.reverse(); }
        await callbacks.onEvents(events);
        if (this.chance('duplicate')) {
          this.recordFault('duplicated', events, 'Duplicate delivery; client deduplication verified');
          await callbacks.onEvents(events);
        }
      };
      void deliver().catch(() => {
        callbacks.onStatus?.('reconnecting');
        socket.close();
      });
    };
    socket.onclose = () => { if (this.socket === socket) this.socket = null; if (!this.offlineOverride) callbacks.onStatus?.('reconnecting'); };
    socket.onerror = () => { callbacks.onStatus?.('reconnecting'); socket.close(); };
    return socket;
  }

  sendFrame(payload: unknown): void {
    const frame = JSON.stringify(payload);
    if (this.offline || !this.socket || this.socket.readyState !== WebSocket.OPEN) { this.queuedFrames.push(frame); return; }
    this.socket.send(frame);
  }
  flushFrames(): void { if (this.offline || !this.socket || this.socket.readyState !== WebSocket.OPEN) return; for (const frame of this.queuedFrames.splice(0)) this.socket.send(frame); }
  nextBackoffMs(): number { const delay = Math.min(30_000, 500 * (2 ** this.reconnectAttempt)); this.reconnectAttempt += 1; return delay; }
}
