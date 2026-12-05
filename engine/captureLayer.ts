import type { EventKind, EventOp, HlcTimestamp, SeenVector, SyncEvent } from './stateSchema.js';

const createEventId = (): string => {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => { const random = Math.random() * 16 | 0; return (character === 'x' ? random : (random & 0x3 | 0x8)).toString(16); });
};
const WIDTH_WALL = 13;
const WIDTH_COUNTER = 6;
export const formatHlc = (wallTime: number, counter: number, deviceId: string): HlcTimestamp => `${Math.max(0, Math.floor(wallTime)).toString().padStart(WIDTH_WALL, '0')}:${Math.max(0, counter).toString().padStart(WIDTH_COUNTER, '0')}:${deviceId}`;
export const parseHlc = (value: HlcTimestamp): { wallTime: number; counter: number; deviceId: string } => { const [wall, counter, ...device] = value.split(':'); return { wallTime: Number(wall), counter: Number(counter), deviceId: device.join(':') }; };
export const compareHlc = (a: HlcTimestamp, b: HlcTimestamp): number => a < b ? -1 : a > b ? 1 : 0;
export const CLOCK_SKEW_WARNING_MS = 5 * 60 * 1000;
export const isClockSkewed = (remote: HlcTimestamp, now = Date.now(), threshold = CLOCK_SKEW_WARNING_MS): boolean => parseHlc(remote).wallTime - now > threshold;

export class HybridLogicalClock {
  private current = { wallTime: 0, counter: 0 };
  constructor(private readonly deviceId: string, private readonly now: () => number = () => Date.now()) {}
  tick(): HlcTimestamp { const wallTime = Math.max(this.now(), this.current.wallTime); this.current = { wallTime, counter: wallTime === this.current.wallTime ? this.current.counter + 1 : 0 }; return formatHlc(wallTime, this.current.counter, this.deviceId); }
  observe(remote: HlcTimestamp): HlcTimestamp {
    const remoteParts = parseHlc(remote); const wallTime = Math.max(this.now(), this.current.wallTime, remoteParts.wallTime);
    const counter = wallTime === this.current.wallTime && wallTime === remoteParts.wallTime ? Math.max(this.current.counter, remoteParts.counter) + 1 : wallTime === this.current.wallTime ? this.current.counter + 1 : wallTime === remoteParts.wallTime ? remoteParts.counter + 1 : 0;
    this.current = { wallTime, counter }; return formatHlc(wallTime, counter, this.deviceId);
  }
}

export interface CaptureInput { kind: EventKind; path: string; op: EventOp; value: unknown; }
export class CaptureLayer {
  private deviceSeq = 0;
  private seen: SeenVector = {};
  readonly clock: HybridLogicalClock;
  constructor(readonly deviceId: string, private readonly docId: string, private readonly now: () => number = () => Date.now()) { this.clock = new HybridLogicalClock(deviceId, now); }
  observe(event: SyncEvent): { clockWarning: boolean } { this.seen[event.device_id] = Math.max(this.seen[event.device_id] ?? 0, event.device_seq); if (event.device_id === this.deviceId) this.deviceSeq = Math.max(this.deviceSeq, event.device_seq); const clockWarning = isClockSkewed(event.hlc, this.now()); this.clock.observe(event.hlc); return { clockWarning }; }
  capture(input: CaptureInput): SyncEvent { this.deviceSeq += 1; const event: SyncEvent = { event_id: createEventId(), device_id: this.deviceId, device_seq: this.deviceSeq, hlc: this.clock.tick(), seen: { ...this.seen }, doc_id: this.docId, kind: input.kind, path: input.path, op: input.op, value: input.value, server_seq: null }; this.seen[this.deviceId] = this.deviceSeq; return event; }
}
