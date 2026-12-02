import type { SyncEvent } from '../engine/index.js';

const MAX_BATCH = 100;
const MAX_EVENT_BYTES = 64 * 1024;
const pathPattern = /^(title|stage|site(?:\.[A-Za-z0-9_-]+)?|checklist(?:\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?)?|notes|evidenceNote|signOff(?:\.[A-Za-z0-9_-]+)?|route|selection|viewport|activeSection|openDialog|signOff|accessibility(?:\.[A-Za-z0-9_-]+)?)(?:\.[A-Za-z0-9_-]+)*$/;
const stages = new Set(['Site', 'Checklist', 'Notes', 'Sign-off']);
const ops = new Set(['set', 'delete', 'insert', 'move', 'restore']);
const kinds = new Set(['document', 'context']);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hlcPattern = /^\d{13}:\d{6}:[^:]+$/;

export function validateEvents(docId: string, input: unknown): SyncEvent[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_BATCH) throw new Error('invalid_event_batch');
  return input.map((raw) => {
    if (!raw || typeof raw !== 'object') throw new Error('invalid_event');
    const event = raw as Record<string, unknown>;
    const required = ['event_id', 'device_id', 'device_seq', 'hlc', 'seen', 'doc_id', 'kind', 'path', 'op', 'value', 'server_seq'];
    if (required.some((key) => !(key in event)) || Object.keys(event).length !== required.length) throw new Error('invalid_event_schema');
    if (event.doc_id !== docId || typeof event.event_id !== 'string' || !uuidPattern.test(event.event_id)) throw new Error('invalid_event_identity');
    if (typeof event.device_id !== 'string' || event.device_id.length < 1 || event.device_id.length > 128) throw new Error('invalid_device');
    if (!Number.isInteger(event.device_seq) || Number(event.device_seq) <= 0) throw new Error('invalid_device_seq');
    if (typeof event.hlc !== 'string' || !hlcPattern.test(event.hlc)) throw new Error('invalid_hlc');
    if (!event.seen || typeof event.seen !== 'object' || Object.values(event.seen as object).some((counter) => !Number.isInteger(counter) || Number(counter) < 0)) throw new Error('invalid_seen_vector');
    if (!kinds.has(String(event.kind)) || !ops.has(String(event.op)) || typeof event.path !== 'string' || !pathPattern.test(event.path)) throw new Error('invalid_event_path_or_operation');
    if (event.path === 'stage' && !stages.has(String(event.value))) throw new Error('invalid_stage');
    if (JSON.stringify(event.value ?? null).length > MAX_EVENT_BYTES) throw new Error('event_value_too_large');
    if (event.server_seq !== null) throw new Error('client_server_seq_must_be_null');
    return event as unknown as SyncEvent;
  });
}
