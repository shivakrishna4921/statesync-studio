import { CaptureLayer, SyncEngine, reduceEvents, type SyncEvent } from '../engine/index.js';

export interface ChaosRunResult { seed: number; operations: number; delivered: number; dropped: number; duplicated: number; reordered: number; elapsedMs: number; deviceHash: string; referenceHash: string; converged: boolean; }

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  return JSON.stringify(value);
};
const hash = (value: unknown): string => { let result = 2166136261; for (const character of canonical(value)) { result ^= character.charCodeAt(0); result = Math.imul(result, 16777619); } return (result >>> 0).toString(16).padStart(8, '0'); };

export function runSeededChaos(seed = 417, operations = 80): ChaosRunResult {
  const started = performance.now(); let randomState = seed >>> 0; const random = () => { randomState = (1664525 * randomState + 1013904223) >>> 0; return randomState / 0x100000000; };
  const a = new CaptureLayer('laptop-a', 'inspection-report-1', () => 1_000_000); const b = new CaptureLayer('tablet-b', 'inspection-report-1', () => 1_000_000); const events: SyncEvent[] = [];
  for (let index = 0; index < operations; index += 1) { const source = random() < .5 ? a : b; const device = source.deviceId; if (index % 11 === 0) events.push(source.capture({ kind: 'context', path: 'stage', op: 'set', value: ['Site', 'Checklist', 'Notes', 'Sign-off'][index % 4] as string })); else events.push(source.capture({ kind: 'document', path: index % 3 === 0 ? 'notes' : 'site.name', op: 'set', value: `${device}-operation-${index}` })); }
  const queue = [...events]; let dropped = 0; let duplicated = 0; let reordered = 0;
  for (let index = queue.length - 1; index > 0; index -= 1) { const swap = Math.floor(random() * (index + 1)); [queue[index], queue[swap]] = [queue[swap], queue[index]]; }
  if (queue.length > 3) { queue.splice(2, 0, queue[queue.length - 1]); reordered += 1; }
  const delivered: SyncEvent[] = []; for (const event of queue) { if (random() < .08) { dropped += 1; continue; } delivered.push(event); if (random() < .12) { delivered.push(event); duplicated += 1; } }
  delivered.push(...events.filter((event) => !delivered.some((item) => item.event_id === event.event_id)));
  const first = new SyncEngine('inspection-report-1'); const second = new SyncEngine('inspection-report-1'); first.applyMany(delivered); second.applyMany([...delivered].reverse());
  const firstHash = hash(first.getState()); const secondHash = hash(second.getState()); const referenceHash = hash(reduceEvents('inspection-report-1', events));
  return { seed, operations, delivered: delivered.length, dropped, duplicated, reordered, elapsedMs: performance.now() - started, deviceHash: firstHash === secondHash ? firstHash : `${firstHash}/${secondHash}`, referenceHash, converged: firstHash === secondHash && firstHash === referenceHash };
}
