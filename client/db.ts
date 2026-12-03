import { Dexie, type Table } from 'dexie';
import type { MaterializedState, SyncEvent, WorkspaceState } from '../engine/index.js';

export interface LocalEventRecord extends SyncEvent { acknowledged: boolean; server_seq: number | null; }
export interface SnapshotRecord { doc_id: string; upToSeq: number; state: MaterializedState; savedAt: number; }
export interface WorkspaceRecord { doc_id: string; device_id: string; state: WorkspaceState; updatedAt: number; }
export interface MetaRecord { key: string; value: unknown; }

export class StateSyncDB extends Dexie {
  events!: Table<LocalEventRecord, string>;
  snapshots!: Table<SnapshotRecord, string>;
  workspace_state!: Table<WorkspaceRecord, [string, string]>;
  meta!: Table<MetaRecord, string>;

  constructor(name = 'statesync-studio') {
    super(name);
    this.version(1).stores({
      events: 'event_id, doc_id, device_id, acknowledged, server_seq, [doc_id+server_seq]',
      snapshots: 'doc_id, upToSeq',
      workspace_state: '[doc_id+device_id], doc_id, device_id, updatedAt',
      meta: 'key',
    });
  }

  async pendingEvents(docId: string): Promise<LocalEventRecord[]> {
    return this.events.where('doc_id').equals(docId).filter((event) => !event.acknowledged).toArray();
  }

  async eventsForDocument(docId: string): Promise<LocalEventRecord[]> {
    const events = await this.events.where('doc_id').equals(docId).toArray();
    return events.sort((a, b) => (a.server_seq ?? Number.MAX_SAFE_INTEGER) - (b.server_seq ?? Number.MAX_SAFE_INTEGER) || a.event_id.localeCompare(b.event_id));
  }

  async saveSnapshot(docId: string, upToSeq: number, state: MaterializedState): Promise<void> {
    await this.snapshots.put({ doc_id: docId, upToSeq, state, savedAt: Date.now() });
  }

  async trimCoveredEvents(docId: string, upToSeq: number): Promise<number> {
    const covered = await this.events.where('doc_id').equals(docId).filter((event) => event.acknowledged && event.server_seq !== null && event.server_seq <= upToSeq).primaryKeys();
    if (covered.length) await this.events.bulkDelete(covered);
    return covered.length;
  }
}

export const createStateSyncDB = (name?: string): StateSyncDB => new StateSyncDB(name);
