import type { ConflictRecord, MaterializedState, SyncEvent } from '../engine/index.js';

export type Role = 'editor' | 'viewer';
export interface User { id: string; name: string; role: Role; password_hash?: string; }
export interface SessionClaims { sub: string; name: string; role: Role; exp: number; }
export interface EventStore {
  findUser(name: string): Promise<User | null>;
  findUserById(id: string): Promise<User | null>;
  createUser(name: string, role: Role, passwordHash: string): Promise<User>;
  updateUserPassword(userId: string, passwordHash: string): Promise<void>;
  ensureDevice(userId: string, deviceId: string, label?: string): Promise<void>;
  documentExists(docId: string): Promise<boolean>;
  ingest(docId: string, user: User, events: SyncEvent[]): Promise<IngestResult>;
  eventsAfter(docId: string, afterSeq: number): Promise<SyncEvent[]>;
  allEvents(docId: string): Promise<SyncEvent[]>;
  saveVersion(docId: string, upToSeq: number, snapshot: MaterializedState): Promise<{ id: string; up_to_seq: number }>;
}
export interface IngestResult { accepted: SyncEvent[]; duplicates: string[]; conflicts: ConflictRecord[]; state: MaterializedState; }
