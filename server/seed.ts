import { Pool } from 'pg';
import { hashPassword } from './auth.js';

const pool = new Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://statesync:statesync@localhost:5432/statesync' });
const eventId = (suffix: string) => `10000000-0000-4000-8000-00000000000${suffix}`;
const hlc = (wall: number) => `${String(wall).padStart(13, '0')}:000000:editor-laptop`;

try {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const editor = await client.query<{ id: string }>(`INSERT INTO users (name, role, password_hash) VALUES ('editor', 'editor', $1) ON CONFLICT (name) DO UPDATE SET role = EXCLUDED.role, password_hash = EXCLUDED.password_hash RETURNING id`, [hashPassword('editor-demo')]);
    const viewer = await client.query<{ id: string }>(`INSERT INTO users (name, role, password_hash) VALUES ('viewer', 'viewer', $1) ON CONFLICT (name) DO UPDATE SET role = EXCLUDED.role, password_hash = EXCLUDED.password_hash RETURNING id`, [hashPassword('viewer-demo')]);
    await client.query(`INSERT INTO devices (id, user_id, label) VALUES ('editor-laptop', $1, 'Laptop A'), ('viewer-tablet', $2, 'Tablet B') ON CONFLICT (id) DO UPDATE SET user_id = EXCLUDED.user_id, last_seen_at = now()`, [editor.rows[0].id, viewer.rows[0].id]);
    await client.query(`INSERT INTO documents (id, owner_id, title, stage) VALUES ('inspection-report-1', $1, 'Pump Station 7 Inspection', 'Site') ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, stage = EXCLUDED.stage`, [editor.rows[0].id]);
    await client.query(`INSERT INTO documents (id, owner_id, title, stage) VALUES ('inspection-report-2', $1, 'Water Treatment Unit Inspection', 'Site') ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, stage = EXCLUDED.stage`, [editor.rows[0].id]);
    const seedEvents = [
      [eventId('1'), 1, 'title', 'set', 'Pump Station 7 Inspection'],
      [eventId('2'), 2, 'site.name', 'set', 'Pump Station 7'],
      [eventId('3'), 3, 'checklist', 'insert', { id: 'pump-leak', label: 'Check for pump leaks', status: 'pass', note: '', positionKey: 'm' }],
    ] as const;
    for (const [id, seq, path, op, value] of seedEvents) await client.query(`INSERT INTO events (event_id, doc_id, device_id, device_seq, hlc, seen, kind, path, op, value) VALUES ($1, 'inspection-report-1', 'editor-laptop', $2, $3, $4::jsonb, 'document', $5, $6, $7::jsonb) ON CONFLICT (event_id) DO NOTHING`, [id, seq, hlc(seq), JSON.stringify(seq > 1 ? { 'editor-laptop': seq - 1 } : {}), path, op, JSON.stringify(value)]);
    const waterEvents = [[eventId('4'), 6, 'title', 'set', 'Water Treatment Unit Inspection'], [eventId('5'), 7, 'site.name', 'set', 'North Water Treatment Unit'], [eventId('6'), 8, 'checklist', 'insert', { id: 'chlorine-level', label: 'Check chlorine level', status: 'pass', note: '', positionKey: 'm' }]] as const;
    for (const [id, seq, path, op, value] of waterEvents) await client.query(`INSERT INTO events (event_id, doc_id, device_id, device_seq, hlc, seen, kind, path, op, value) VALUES ($1, 'inspection-report-2', 'editor-laptop', $2, $3, $4::jsonb, 'document', $5, $6, $7::jsonb) ON CONFLICT (event_id) DO NOTHING`, [id, seq, hlc(seq), JSON.stringify({ 'editor-laptop': seq - 1 }), path, op, JSON.stringify(value)]);
    await client.query('COMMIT');
    console.log('Seeded editor/editor-demo, viewer/viewer-demo, and two inspection reports.');
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
} finally { await pool.end(); }
