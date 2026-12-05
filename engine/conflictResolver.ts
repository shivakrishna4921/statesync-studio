import { compareHlc, parseHlc } from './captureLayer.js';
import { initialDocument, initialWorkspace, computeRiskScore, type ConflictRecord, type MaterializedState, type SyncEvent, type InspectionReport, type WorkspaceState } from './stateSchema.js';

const clone = <T>(value: T): T => structuredClone(value);
const checklistId = (path: string): string | null => path.match(/^checklist\.([^\.]+)/)?.[1] ?? null;
const restoresChecklistItem = (event: SyncEvent): boolean => event.op === 'restore' && /^checklist\.[^\.]+$/.test(event.path);
const checklistItemId = (event: SyncEvent): string | null => {
  const pathId = checklistId(event.path);
  if (pathId || event.path !== 'checklist' || (event.op !== 'insert' && event.op !== 'set') || !event.value || typeof event.value !== 'object') return pathId;
  const id = (event.value as { id?: unknown }).id;
  return typeof id === 'string' && id ? id : null;
};
const isConcurrent = (a: SyncEvent, b: SyncEvent): boolean => a.device_id !== b.device_id && (a.seen[b.device_id] ?? 0) < b.device_seq && (b.seen[a.device_id] ?? 0) < a.device_seq;
const eventOrder = (a: SyncEvent, b: SyncEvent): number => compareHlc(a.hlc, b.hlc) || a.device_id.localeCompare(b.device_id) || a.event_id.localeCompare(b.event_id);
const setPath = (target: Record<string, unknown>, path: string, value: unknown): void => { const parts = path.split('.'); let cursor = target; for (const part of parts.slice(0, -1)) cursor = (cursor[part] ??= {}) as Record<string, unknown>; cursor[parts.at(-1)!] = clone(value); };
const getPath = (target: Record<string, unknown>, path: string): unknown => path.split('.').reduce<unknown>((cursor, part) => (cursor as Record<string, unknown> | undefined)?.[part], target);

export function reduceEvents(docId: string, events: readonly SyncEvent[]): MaterializedState {
  const document = initialDocument(docId);
  const conflicts: ConflictRecord[] = [];
  const byPath = new Map<string, SyncEvent[]>();
  const contextByDevice = new Map<string, SyncEvent[]>();
  const add = (map: Map<string, SyncEvent[]>, key: string, event: SyncEvent) => map.set(key, [...(map.get(key) ?? []), event]);
  for (const event of events) {
    if (event.doc_id !== docId) continue;
    if (event.kind === 'context') add(contextByDevice, event.device_id, event);
    else {
      const itemId = event.path === 'checklist' ? checklistItemId(event) : null;
      add(byPath, itemId ? `@checklist:${itemId}` : event.path, event);
    }
  }
  const conflict = (winner: SyncEvent, loser: SyncEvent, reason: ConflictRecord['reason']) => { const id = `${winner.event_id}:${loser.event_id}`; if (!conflicts.some((item) => item.id === id)) conflicts.push({ id, doc_id: docId, path: loser.path, winner_event: clone(winner), loser_event: clone(loser), status: 'open', reason }); };

  const allDocumentEvents = [...byPath.values()].flat();
  const tombstones = new Map<string, SyncEvent>();
  for (const event of allDocumentEvents) if (event.op === 'delete' && event.path.match(/^checklist\.[^\.]+$/)) { const id = checklistId(event.path)!; const previous = tombstones.get(id); if (!previous || eventOrder(event, previous) > 0) tombstones.set(id, event); }
  for (const event of allDocumentEvents) if (event.op === 'restore' && event.path.match(/^checklist\.[^\.]+$/)) { const id = checklistId(event.path)!; const tombstone = tombstones.get(id); if (tombstone && eventOrder(event, tombstone) > 0) tombstones.delete(id); }
  for (const [itemId, tombstone] of tombstones) {
    document.checklistTombstones[itemId] = clone(tombstone);
    for (const event of allDocumentEvents) if (checklistItemId(event) === itemId && event !== tombstone && !(event.op === 'delete' && event.path === `checklist.${itemId}`) && isConcurrent(tombstone, event)) conflict(tombstone, event, 'delete-wins');
  }

  const orderedByPath = [...byPath].sort(([a], [b]) => Number(b.startsWith('@checklist:')) - Number(a.startsWith('@checklist:')));
  for (const [path, candidates] of orderedByPath) {
    const active = candidates.filter((event) => { const id = checklistItemId(event); return !id || !tombstones.has(id) || event.op === 'delete' || restoresChecklistItem(event); });
    if (!active.length) continue;
    const winner = [...active].sort(eventOrder).at(-1)!;
    for (let firstIndex = 0; firstIndex < active.length; firstIndex += 1) {
      for (let secondIndex = firstIndex + 1; secondIndex < active.length; secondIndex += 1) {
        const first = active[firstIndex];
        const second = active[secondIndex];
        if (!isConcurrent(first, second)) continue;
        const firstWins = eventOrder(first, second) > 0;
        const pairWinner = firstWins ? first : second;
        const pairLoser = firstWins ? second : first;
        const hasExplicitResolution = allDocumentEvents.some((event) =>
          event.op === 'restore'
          && event.path === pairLoser.path
          && eventOrder(event, first) > 0
          && eventOrder(event, second) > 0
          && (event.seen[first.device_id] ?? 0) >= first.device_seq
          && (event.seen[second.device_id] ?? 0) >= second.device_seq);
        if (hasExplicitResolution || first === winner || second === winner) {
          conflict(pairWinner, pairLoser, 'lww');
        }
      }
    }
    if (winner.op === 'delete') continue;
    if (winner.op === 'restore' && winner.path.match(/^checklist\.[^\.]+$/)) { const item = clone(winner.value) as InspectionReport['checklist'][string]; document.checklist[item.id] = item; continue; }
    if (winner.path === 'checklist' && (winner.op === 'insert' || winner.op === 'set')) { const item = clone(winner.value) as InspectionReport['checklist'][string]; document.checklist[item.id] = item; continue; }
    if (winner.path.startsWith('checklist.')) setPath(document.checklist as unknown as Record<string, unknown>, winner.path.slice('checklist.'.length), winner.value);
    else setPath(document as unknown as Record<string, unknown>, winner.path, winner.value);
  }
  document.riskScore = computeRiskScore(document.checklist);

  for (const item of conflicts) {
    const resolution = allDocumentEvents.filter((event) =>
      event.op === 'restore'
      && event.path === item.path
      && eventOrder(event, item.winner_event) > 0
      && eventOrder(event, item.loser_event) > 0
      && (event.seen[item.winner_event.device_id] ?? 0) >= item.winner_event.device_seq
      && (event.seen[item.loser_event.device_id] ?? 0) >= item.loser_event.device_seq)
      .sort(eventOrder)
      .at(-1);
    if (resolution) {
      item.status = 'resolved';
      item.resolution_event = clone(resolution);
    }
  }

  const workspaceByDevice: Record<string, WorkspaceState> = {};
  for (const [deviceId, deviceEvents] of contextByDevice) {
    const workspace = initialWorkspace();
    for (const event of [...deviceEvents].sort(eventOrder)) { setPath(workspace as unknown as Record<string, unknown>, event.path, event.value); workspace.updatedAt = event.hlc; }
    workspaceByDevice[deviceId] = workspace;
  }
  const activeDeviceId = Object.entries(workspaceByDevice).sort(([, a], [, b]) => compareHlc(a.updatedAt, b.updatedAt)).at(-1)?.[0] ?? null;
  conflicts.sort((a, b) => a.id.localeCompare(b.id));
  return { document, workspaceByDevice, activeDeviceId, conflicts };
}

export { getPath, isConcurrent, parseHlc };
