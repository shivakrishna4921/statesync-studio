import { Pool, type PoolClient } from 'pg';
import { hashPassword } from './auth.js';

const pool = new Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://statesync:statesync@localhost:5432/statesync' });
const eventId = (id: number) => `10000000-0000-4000-8000-${String(id).padStart(12, '0')}`;
const seedClock = Date.now() - 2 * 60_000;
const hlc = (wall: number, deviceId: string) => `${String(wall).padStart(13, '0')}:000000:${deviceId}`;

async function ensureUser(client: PoolClient, name: string, role: 'editor' | 'viewer', password: string): Promise<{ id: string }> {
  const inserted = await client.query<{ id: string }>(
    'INSERT INTO users (name, role, password_hash) VALUES ($1, $2, $3) ON CONFLICT (name) DO NOTHING RETURNING id',
    [name, role, hashPassword(password)],
  );
  if (inserted.rows[0]) return inserted.rows[0];
  const existing = await client.query<{ id: string }>('SELECT id FROM users WHERE name = $1', [name]);
  if (!existing.rows[0]) throw new Error(`seed_user_missing:${name}`);
  return existing.rows[0];
}

try {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const editor = await ensureUser(client, 'editor', 'editor', 'editor-demo');
    const viewer = await ensureUser(client, 'viewer', 'viewer', 'viewer-demo');
    await client.query(`INSERT INTO devices (id, user_id, label) VALUES ('editor-laptop', $1, 'Laptop A'), ('viewer-tablet', $2, 'Tablet B') ON CONFLICT (id) DO UPDATE SET user_id = EXCLUDED.user_id, last_seen_at = now()`, [editor.id, viewer.id]);
    await client.query(`INSERT INTO documents (id, owner_id, title, stage) VALUES ('inspection-report-1', $1, 'Pump Station 7 Inspection', 'Site') ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, stage = EXCLUDED.stage`, [editor.id]);
    await client.query(`INSERT INTO documents (id, owner_id, title, stage) VALUES ('inspection-report-2', $1, 'Water Treatment Unit Inspection', 'Site') ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, stage = EXCLUDED.stage`, [editor.id]);
    const seedEvents = [
      [eventId(1), 'inspection-report-1', 'editor-laptop', 1, 'document', 'title', 'set', 'Pump Station 7 Inspection'],
      [eventId(2), 'inspection-report-1', 'editor-laptop', 2, 'document', 'site.name', 'set', 'Pump Station 7'],
      [eventId(3), 'inspection-report-1', 'editor-laptop', 3, 'document', 'checklist', 'insert', { id: 'pump-leak', label: 'Check for pump leaks', status: 'pass', note: '', positionKey: 'm' }],
      [eventId(4), 'inspection-report-2', 'editor-laptop', 6, 'document', 'title', 'set', 'Water Treatment Unit Inspection'],
      [eventId(5), 'inspection-report-2', 'editor-laptop', 7, 'document', 'site.name', 'set', 'North Water Treatment Unit'],
      [eventId(6), 'inspection-report-2', 'editor-laptop', 8, 'document', 'checklist', 'insert', { id: 'chlorine-level', label: 'Check chlorine level', status: 'pass', note: '', positionKey: 'm' }],
      [eventId(7), 'inspection-report-1', 'editor-laptop', 4, 'document', 'site.address', 'set', 'Pump Station 7, North service road'],
      [eventId(8), 'inspection-report-1', 'editor-laptop', 5, 'document', 'site.visitDate', 'set', new Date().toISOString().slice(0, 10)],
      [eventId(9), 'inspection-report-1', 'editor-laptop', 6, 'document', 'checklist', 'insert', { id: 'safety-guard', label: 'Verify safety guard', status: 'pass', note: 'Guard secure; no visible damage.', positionKey: 'c' }],
      [eventId(10), 'inspection-report-1', 'editor-laptop', 7, 'document', 'checklist', 'insert', { id: 'pressure-gauge', label: 'Inspect pressure gauge', status: 'pass', note: 'Reading fluctuated during the test.', positionKey: 'g' }],
      [eventId(11), 'inspection-report-1', 'editor-laptop', 8, 'document', 'checklist', 'insert', { id: 'ventilation', label: 'Check ventilation', status: 'pass', note: '', positionKey: 't' }],
      [eventId(12), 'inspection-report-1', 'editor-laptop', 9, 'document', 'checklist', 'insert', { id: 'alarm-indicator', label: 'Test alarm indicator', status: 'na', note: 'System isolated for maintenance.', positionKey: 'w' }],
      [eventId(13), 'inspection-report-1', 'editor-laptop', 10, 'document', 'checklist.pressure-gauge.status', 'set', 'fail'],
      [eventId(14), 'inspection-report-1', 'editor-laptop', 11, 'document', 'notes', 'set', 'Intermittent vibration was observed near the pressure assembly. Recheck after the next maintenance cycle.'],
      [eventId(15), 'inspection-report-1', 'editor-laptop', 12, 'document', 'evidenceNote', 'set', 'Maintenance log reference PS7-2026-04.'],
      [eventId(16), 'inspection-report-1', 'viewer-tablet', 1, 'context', 'stage', 'set', 'Checklist'],
      [eventId(17), 'inspection-report-1', 'viewer-tablet', 2, 'context', 'selection', 'set', ['pump-leak']],
      [eventId(18), 'inspection-report-1', 'viewer-tablet', 3, 'context', 'accessibility', 'set', {
        textSize: 'large',
        highContrast: false,
        reducedMotion: false,
        focusTarget: { itemId: 'pump-leak', control: 'note' },
        readingPosition: { section: 'Checklist', itemId: 'pump-leak', offset: 0.35 },
      }],
      [eventId(19), 'inspection-report-1', 'viewer-tablet', 4, 'context', 'activeSection', 'set', 'Checklist'],
    ] as const;
    for (const [id, docId, deviceId, seq, kind, path, op, value] of seedEvents) {
      const seen = seq > 1 ? { [deviceId]: seq - 1 } : {};
      const wall = seedClock + (deviceId === 'viewer-tablet' ? 1000 + seq : seq * 10);
      await client.query(
        `INSERT INTO events (event_id, doc_id, device_id, device_seq, hlc, seen, kind, path, op, value)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10::jsonb)
         ON CONFLICT (event_id) DO NOTHING`,
        [id, docId, deviceId, seq, hlc(wall, deviceId), JSON.stringify(seen), kind, path, op, JSON.stringify(value)],
      );
    }
    await client.query('COMMIT');
    console.log('Ensured demo accounts and two inspection reports.');
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
} finally { await pool.end(); }
