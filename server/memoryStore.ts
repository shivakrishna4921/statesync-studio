import { randomUUID } from 'node:crypto';
import { reduceEvents, type MaterializedState, type SyncEvent } from '../engine/index.js';
import { hashPassword } from './auth.js';
import type { EventStore, IngestResult, User } from './types.js';

export class MemoryEventStore implements EventStore {
  private readonly users: User[] = [
    { id: 'editor-user', name: 'editor', role: 'editor', password_hash: hashPassword('editor-demo') },
    { id: 'viewer-user', name: 'viewer', role: 'viewer', password_hash: hashPassword('viewer-demo') },
  ];
  private readonly docs = new Set(['inspection-report-1', 'inspection-report-2']);
  private readonly events = new Map<string, SyncEvent[]>();
  private sequence = 0;

  constructor() {
    this.putSeed('inspection-report-1', '10000000-0000-4000-8000-000000000001', 'editor-laptop', 1, 'title', 'set', 'Pump Station 7 Inspection');
    this.putSeed('inspection-report-1', '10000000-0000-4000-8000-000000000002', 'editor-laptop', 2, 'site.name', 'set', 'Pump Station 7');
    this.putSeed('inspection-report-1', '10000000-0000-4000-8000-000000000003', 'editor-laptop', 3, 'checklist', 'insert', { id: 'pump-leak', label: 'Check for pump leaks', status: 'pass', note: '', positionKey: 'm' });
    this.putSeed('inspection-report-2', '10000000-0000-4000-8000-000000000004', 'editor-laptop', 6, 'title', 'set', 'Water Treatment Unit Inspection');
    this.putSeed('inspection-report-2', '10000000-0000-4000-8000-000000000005', 'editor-laptop', 7, 'site.name', 'set', 'North Water Treatment Unit');
    this.putSeed('inspection-report-2', '10000000-0000-4000-8000-000000000006', 'editor-laptop', 8, 'checklist', 'insert', { id: 'chlorine-level', label: 'Check chlorine level', status: 'pass', note: '', positionKey: 'm' });
  }

  private putSeed(docId: string, event_id: string, device_id: string, device_seq: number, path: string, op: SyncEvent['op'], value: unknown): void {
    const event: SyncEvent = { event_id, device_id, device_seq, hlc: `${String(device_seq).padStart(13, '0')}:000000:${device_id}`, seen: device_seq > 1 ? { [device_id]: device_seq - 1 } : {}, doc_id: docId, kind: 'document', path, op, value, server_seq: ++this.sequence };
    this.events.set(docId, [...(this.events.get(docId) ?? []), event]);
  }

  async findUser(name: string): Promise<User | null> { return this.users.find((user) => user.name === name) ?? null; }
  async findUserById(id: string): Promise<User | null> { return this.users.find((user) => user.id === id) ?? null; }
  async createUser(name: string, role: User['role'], storedPasswordHash: string): Promise<User> {
    if (this.users.some((user) => user.name === name)) throw new Error('account_exists');
    const user: User = { id: randomUUID(), name, role, password_hash: storedPasswordHash };
    this.users.push(user);
    return user;
  }
  async updateUserPassword(userId: string, storedPasswordHash: string): Promise<void> {
    const user = this.users.find((item) => item.id === userId);
    if (!user) throw new Error('user_not_found');
    user.password_hash = storedPasswordHash;
  }
  async ensureDevice(): Promise<void> {}
  async documentExists(docId: string): Promise<boolean> { return this.docs.has(docId); }
  async ingest(docId: string, _user: User, incoming: SyncEvent[]): Promise<IngestResult> {
    const current = this.events.get(docId) ?? [];
    const existing = new Set(current.map((event) => event.event_id));
    const accepted: SyncEvent[] = [];
    const duplicates: string[] = [];
    for (const event of incoming) {
      if (existing.has(event.event_id)) { duplicates.push(event.event_id); continue; }
      const stored = { ...event, server_seq: ++this.sequence };
      current.push(stored); accepted.push(stored); existing.add(event.event_id);
    }
    this.events.set(docId, current);
    const state = reduceEvents(docId, current);
    return { accepted, duplicates, conflicts: state.conflicts, state };
  }
  async eventsAfter(docId: string, afterSeq: number): Promise<SyncEvent[]> { return (this.events.get(docId) ?? []).filter((event) => (event.server_seq ?? 0) > afterSeq); }
  async allEvents(docId: string): Promise<SyncEvent[]> { return [...(this.events.get(docId) ?? [])]; }
  async saveVersion(docId: string, upToSeq: number, _snapshot: MaterializedState): Promise<{ id: string; up_to_seq: number }> { return { id: `memory-${docId}-${upToSeq}`, up_to_seq: upToSeq }; }
}
