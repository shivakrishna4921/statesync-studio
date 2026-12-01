CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, label TEXT NOT NULL, last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, owner_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT, title TEXT NOT NULL DEFAULT '', stage TEXT NOT NULL DEFAULT 'Site' CHECK (stage IN ('Site', 'Checklist', 'Notes', 'Sign-off')), created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS events (
  server_seq BIGSERIAL PRIMARY KEY,
  event_id UUID NOT NULL UNIQUE,
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE RESTRICT,
  device_seq INTEGER NOT NULL CHECK (device_seq > 0),
  hlc TEXT NOT NULL,
  seen JSONB NOT NULL DEFAULT '{}'::jsonb,
  kind TEXT NOT NULL CHECK (kind IN ('document', 'context')),
  path TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('set', 'delete', 'insert', 'move', 'restore')),
  value JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (device_id, device_seq)
);
CREATE INDEX IF NOT EXISTS events_doc_seq_idx ON events(doc_id, server_seq);
CREATE TABLE IF NOT EXISTS versions (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, up_to_seq BIGINT NOT NULL, snapshot JSONB NOT NULL, saved_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS workspace_state (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  route TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('Site', 'Checklist', 'Notes', 'Sign-off')),
  selection JSONB NOT NULL DEFAULT '[]'::jsonb,
  viewport JSONB NOT NULL DEFAULT '{}'::jsonb,
  accessibility JSONB NOT NULL DEFAULT '{}'::jsonb,
  sign_off JSONB NOT NULL DEFAULT '{}'::jsonb,
  active_section TEXT,
  open_dialog TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, doc_id, device_id)
);
CREATE TABLE IF NOT EXISTS conflicts (id TEXT PRIMARY KEY, doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, path TEXT NOT NULL, winner_event JSONB NOT NULL, loser_event JSONB NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')), reason TEXT NOT NULL CHECK (reason IN ('lww', 'delete-wins', 'clock-warning')), created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS conflicts_doc_idx ON conflicts(doc_id, created_at);
