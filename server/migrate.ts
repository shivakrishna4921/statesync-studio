import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';

const pool = new Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://statesync:statesync@localhost:5432/statesync' });
try {
  for (const migration of ['001_initial.sql', '002_event_sequence_per_document.sql']) {
    const sql = await readFile(new URL(`../migrations/${migration}`, import.meta.url), 'utf8');
    await pool.query(sql);
  }
  console.log('Database migrations complete.');
} finally { await pool.end(); }
