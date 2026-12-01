import { reduceEvents } from './conflictResolver.js';
import type { MaterializedState, SyncEvent } from './stateSchema.js';

export class SyncEngine {
  private readonly events = new Map<string, SyncEvent>();
  private readonly pending = new Set<string>();
  private state: MaterializedState;

  constructor(readonly docId: string) {
    this.state = reduceEvents(docId, []);
  }

  apply(event: SyncEvent, pending = true): boolean {
    if (this.events.has(event.event_id)) return false;
    this.events.set(event.event_id, structuredClone(event));
    if (pending && event.server_seq === null) this.pending.add(event.event_id);
    this.rebuild();
    return true;
  }

  applyMany(events: readonly SyncEvent[]): number {
    let accepted = 0;
    for (const event of events) accepted += Number(this.apply(event));
    return accepted;
  }

  acknowledge(eventId: string, serverSeq: number): void {
    const event = this.events.get(eventId);
    if (!event) return;
    event.server_seq = serverSeq;
    this.pending.delete(eventId);
  }

  rebuild(): void { this.state = reduceEvents(this.docId, [...this.events.values()]); }
  getState(): MaterializedState { return structuredClone(this.state); }
  getEvents(): SyncEvent[] { return [...this.events.values()].map((event) => structuredClone(event)); }
  getPendingEvents(): SyncEvent[] { return [...this.pending].map((id) => structuredClone(this.events.get(id)!)); }
  get pendingCount(): number { return this.pending.size; }
}
