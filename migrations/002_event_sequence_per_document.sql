ALTER TABLE events DROP CONSTRAINT IF EXISTS events_device_id_device_seq_key;
CREATE UNIQUE INDEX IF NOT EXISTS events_doc_device_seq_unique ON events (doc_id, device_id, device_seq);
