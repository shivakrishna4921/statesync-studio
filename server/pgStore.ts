import { Pool, type PoolClient } from 'pg';
import { reduceEvents, parseHlc, type ConflictRecord, type MaterializedState, type SyncEvent } from '../engine/index.js';
import type { EventStore, IngestResult, Role, User } from './types.js';

const toEvent = (row: Record<string, unknown>): SyncEvent => ({
  event_id: String(row.event_id), device_id: String(row.device_id), device_seq: Number(row.device_seq),
  hlc: String(row.hlc), seen: row.seen as SyncEvent['seen'], doc_id: String(row.doc_id), kind: row.kind as SyncEvent['kind'],
  path: String(row.path), op: row.op as SyncEvent['op'], value: row.value, server_seq: Number(row.server_seq),
});

export class PgEventStore implements EventStore {
  constructor(readonly pool: Pool) {}

  async findUser(name: string): Promise<User | null> {
    const result = await this.pool.query<User>('SELECT id, name, role, password_hash FROM users WHERE name = $1', [name]);
    return result.rows[0] ?? null;
  }
  async findUserById(id: string): Promise<User | null> {
    const result = await this.pool.query<User>('SELECT id, name, role, password_hash FROM users WHERE id = $1', [id]);
    return result.rows[0] ?? null;
  }
  async createUser(name: string, role: Role, passwordHash: string): Promise<User> {
    const result = await this.pool.query<User>(
      'INSERT INTO users (name, role, password_hash) VALUES ($1, $2, $3) RETURNING id, name, role, password_hash',
      [name, role, passwordHash],
    );
    return result.rows[0];
  }
  async updateUserPassword(userId: string, passwordHash: string): Promise<void> {
    const result = await this.pool.query('UPDATE users SET password_hash = $2 WHERE id = $1', [userId, passwordHash]);
    if (result.rowCount !== 1) throw new Error('user_not_found');
  }
  async ensureDevice(userId: string, deviceId: string, label = deviceId): Promise<void> {
    const existing = await this.pool.query<{ user_id: string }>('SELECT user_id FROM devices WHERE id = $1', [deviceId]);
    if (existing.rows[0] && existing.rows[0].user_id !== userId) throw new Error('device_not_owned');
    await this.pool.query(`INSERT INTO devices (id, user_id, label, last_seen_at) VALUES ($1, $2, $3, now()) ON CONFLICT (id) DO UPDATE SET last_seen_at = now()`, [deviceId, userId, label]);
  }
  async documentExists(docId: string): Promise<boolean> {
    const result = await this.pool.query('SELECT 1 FROM documents WHERE id = $1', [docId]);
    return result.rowCount === 1;
  }

  async ingest(docId: string, user: User, events: SyncEvent[]): Promise<IngestResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const document = await client.query('SELECT id FROM documents WHERE id = $1 FOR UPDATE', [docId]);
      if (!document.rows[0]) throw new Error('document_not_found');
      const accepted: SyncEvent[] = [];
      const duplicates: string[] = [];
      for (const input of events) {
        const device = await client.query<{ user_id: string }>('SELECT user_id FROM devices WHERE id = $1', [input.device_id]);
        if (device.rows[0] && device.rows[0].user_id !== user.id) throw new Error('device_not_owned');
        await client.query(
          `INSERT INTO devices (id, user_id, label, last_seen_at)
           VALUES ($1, $2, $1, now())
           ON CONFLICT (id) DO UPDATE SET last_seen_at = now()`,
          [input.device_id, user.id],
        );
        const inserted = await client.query<Record<string, unknown>>(
          `INSERT INTO events (event_id, doc_id, device_id, device_seq, hlc, seen, kind, path, op, value)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10::jsonb)
           ON CONFLICT (event_id) DO NOTHING
           RETURNING server_seq, event_id, doc_id, device_id, device_seq, hlc, seen, kind, path, op, value`,
          [input.event_id, docId, input.device_id, input.device_seq, input.hlc, JSON.stringify(input.seen), input.kind, input.path, input.op, JSON.stringify(input.value ?? null)],
        );
        if (inserted.rows[0]) accepted.push(toEvent(inserted.rows[0]));
        else duplicates.push(input.event_id);
      }
      const rows = await client.query<Record<string, unknown>>('SELECT server_seq, event_id, doc_id, device_id, device_seq, hlc, seen, kind, path, op, value FROM events WHERE doc_id = $1 ORDER BY server_seq', [docId]);
      const state = reduceEvents(docId, rows.rows.map(toEvent));
      await this.persistState(client, docId, state);
      await client.query('COMMIT');
      return { accepted, duplicates, conflicts: state.conflicts, state };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  private async persistState(client: PoolClient, docId: string, state: MaterializedState): Promise<void> {
    await client.query('UPDATE documents SET title = $2, stage = $3 WHERE id = $1', [docId, state.document.title, state.document.stage]);
    for (const conflict of state.conflicts) await this.persistConflict(client, conflict);
    for (const [deviceId, workspace] of Object.entries(state.workspaceByDevice)) {
      const deviceOwner = await client.query<{ user_id: string }>('SELECT user_id FROM devices WHERE id = $1', [deviceId]);
      if (!deviceOwner.rows[0]) throw new Error('device_not_found');
      const workspaceUserId = deviceOwner.rows[0].user_id;
      await client.query(
         `INSERT INTO workspace_state (user_id, doc_id, device_id, route, stage, selection, viewport, accessibility, sign_off, active_section, open_dialog, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10, $11, to_timestamp($12 / 1000.0))
         ON CONFLICT (user_id, doc_id, device_id) DO UPDATE SET route = EXCLUDED.route, stage = EXCLUDED.stage, selection = EXCLUDED.selection, viewport = EXCLUDED.viewport, accessibility = EXCLUDED.accessibility, sign_off = EXCLUDED.sign_off, active_section = EXCLUDED.active_section, open_dialog = EXCLUDED.open_dialog, updated_at = EXCLUDED.updated_at`,
        [workspaceUserId, docId, deviceId, workspace.route, workspace.stage, JSON.stringify(workspace.selection), JSON.stringify(workspace.viewport), JSON.stringify(workspace.accessibility), JSON.stringify(workspace.signOff), workspace.activeSection, workspace.openDialog, parseHlc(workspace.updatedAt).wallTime],
      );
    }
  }

  private async persistConflict(client: PoolClient, conflict: ConflictRecord): Promise<void> {
    await client.query(
      `INSERT INTO conflicts (id, doc_id, path, winner_event, loser_event, status, reason)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7)
       ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status`,
      [conflict.id, conflict.doc_id, conflict.path, JSON.stringify(conflict.winner_event), JSON.stringify(conflict.loser_event), conflict.status, conflict.reason],
    );
  }

  async eventsAfter(docId: string, afterSeq: number): Promise<SyncEvent[]> {
    const result = await this.pool.query<Record<string, unknown>>('SELECT server_seq, event_id, doc_id, device_id, device_seq, hlc, seen, kind, path, op, value FROM events WHERE doc_id = $1 AND server_seq > $2 ORDER BY server_seq', [docId, afterSeq]);
    return result.rows.map(toEvent);
  }
  async allEvents(docId: string): Promise<SyncEvent[]> { return this.eventsAfter(docId, 0); }
  async saveVersion(docId: string, upToSeq: number, snapshot: MaterializedState): Promise<{ id: string; up_to_seq: number }> {
    const result = await this.pool.query<{ id: string; up_to_seq: number }>('INSERT INTO versions (doc_id, up_to_seq, snapshot) VALUES ($1, $2, $3::jsonb) RETURNING id, up_to_seq', [docId, upToSeq, JSON.stringify(snapshot)]);
    return result.rows[0];
  }
}

export const createPgStore = () => new PgEventStore(new Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://statesync:statesync@localhost:5432/statesync', max: 10 }));
