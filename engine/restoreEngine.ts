import { reduceEvents } from './conflictResolver.js';
import type { MaterializedState, SyncEvent } from './stateSchema.js';

export interface SavedSnapshot {
  upToSeq: number;
  state: MaterializedState;
}

export interface RestoreResult {
  state: MaterializedState;
  unsavedEventCount: number;
  restoredFromDeviceId: string | null;
}

export function restore(docId: string, events: readonly SyncEvent[], snapshot?: SavedSnapshot): RestoreResult {
  const drafts = snapshot ? events.filter((event) => (event.server_seq ?? Number.MAX_SAFE_INTEGER) > snapshot.upToSeq) : events;
  const state = reduceEvents(docId, snapshot ? [...events] : drafts);
  return { state, unsavedEventCount: drafts.length, restoredFromDeviceId: state.activeDeviceId };
}
