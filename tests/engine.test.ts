import { describe, expect, it } from 'vitest';
import { CaptureLayer, SyncEngine, fractionalBetween, formatHlc, reduceEvents, restore, type SyncEvent } from '../engine/index.js';

const makeEvent = (id: string, device: string, seq: number, wallTime: number, path: string, value: unknown, options: Partial<SyncEvent> = {}): SyncEvent => ({ event_id: id, device_id: device, device_seq: seq, hlc: formatHlc(wallTime, 0, device), seen: {}, doc_id: 'report-1', kind: 'document', path, op: 'set', value, server_seq: null, ...options });
const item = (id: string, positionKey: string, note = '') => ({ id, label: id, status: 'pass' as const, note, positionKey });

function permute<T>(items: T[]): T[][] { if (items.length < 2) return [items]; return items.flatMap((item, index) => permute([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest])); }

describe('updated inspection event contract', () => {
  it('captures a fixed-width HLC and seen vector', () => {
    const capture = new CaptureLayer('laptop-a', 'report-1', () => 1000);
    const first = capture.capture({ kind: 'document', path: 'site.name', op: 'set', value: 'Pump Station 7' });
    const second = capture.capture({ kind: 'context', path: 'accessibility.textSize', op: 'set', value: 'large' });
    expect(first.hlc).toMatch(/^\d{13}:\d{6}:laptop-a$/);
    expect(first.seen).toEqual({});
    expect(second.seen).toEqual({ 'laptop-a': 1 });
    expect(second.device_seq).toBe(2);
  });

  it('flags remote HLC timestamps more than five minutes ahead', () => {
    const capture = new CaptureLayer('laptop-a', 'report-1', () => 1_000_000);
    const remote = makeEvent('future', 'tablet-b', 1, 1_301_001, 'site.name', 'Future site');
    expect(capture.observe(remote).clockWarning).toBe(true);
    expect(capture.observe(makeEvent('near', 'tablet-b', 2, 1_300_000, 'site.name', 'Near site')).clockWarning).toBe(false);
  });

  it('continues a device sequence after observing its persisted event', () => {
    const capture = new CaptureLayer('laptop-a', 'report-1', () => 1000);
    capture.observe(makeEvent('existing', 'laptop-a', 8, 900, 'site.name', 'Pump Station 7'));

    expect(capture.capture({ kind: 'document', path: 'site.name', op: 'set', value: 'North site' }).device_seq).toBe(9);
  });

  it('materializes site, checklist, notes, sign-off, and recomputes risk score', () => {
    const result = reduceEvents('report-1', [
      makeEvent('i1', 'a', 1, 1, 'checklist', item('leak', 'm'), { op: 'insert' }),
      makeEvent('i2', 'a', 2, 2, 'checklist.leak.status', 'fail'),
      makeEvent('i3', 'a', 3, 3, 'checklist.leak.note', 'Seal is wet'),
      makeEvent('i4', 'a', 4, 4, 'site.name', 'Pump Station 7'),
      makeEvent('i5', 'a', 5, 5, 'stage', 'Sign-off'),
      makeEvent('i6', 'a', 6, 6, 'notes', 'Follow up tomorrow'),
      makeEvent('i7', 'a', 7, 7, 'signOff.inspectorName', 'Vista'),
      makeEvent('i8', 'a', 8, 8, 'signOff.declaration', 'I inspected this site.'),
    ]);
    expect(result.document.site.name).toBe('Pump Station 7');
    expect(result.document.checklist.leak.note).toBe('Seal is wet');
    expect(result.document.stage).toBe('Sign-off');
    expect(result.document.signOff.inspectorName).toBe('Vista');
    expect(result.document.riskScore).toMatchObject({ level: 'High', color: 'red', failedCount: 1 });
  });

  it('captures and restores the text-only evidence note', () => {
    const capture = new CaptureLayer('laptop-a', 'report-1', () => 100);
    const event = capture.capture({ kind: 'document', path: 'evidenceNote', op: 'set', value: 'Photo register ref PS7-04' });
    const result = restore('report-1', [event]);
    expect(result.state.document.evidenceNote).toBe('Photo register ref PS7-04');
    expect(result.unsavedEventCount).toBe(1);
  });

  it('restores per-device accessibility context and most recently active device', () => {
    const result = reduceEvents('report-1', [
      makeEvent('c1', 'laptop-a', 1, 10, 'stage', 'Checklist', { kind: 'context' }),
      makeEvent('c2', 'laptop-a', 2, 11, 'accessibility', { textSize: 'large', highContrast: true, reducedMotion: true, focusTarget: { itemId: 'leak', control: 'note' }, readingPosition: { section: 'Checklist', itemId: 'leak', offset: 0.4 } }, { kind: 'context' }),
      makeEvent('c3', 'tablet-b', 1, 12, 'stage', 'Site', { kind: 'context' }),
    ]);
    expect(result.activeDeviceId).toBe('tablet-b');
    expect(result.workspaceByDevice['laptop-a'].accessibility.highContrast).toBe(true);
    expect(result.workspaceByDevice['laptop-a'].accessibility.focusTarget.itemId).toBe('leak');
  });
});

describe('updated deterministic merge rules', () => {
  it('records concurrent checklist-note conflicts but not sequential overwrites', () => {
    const concurrent = reduceEvents('report-1', [makeEvent('a', 'a', 1, 10, 'checklist.leak.note', 'A'), makeEvent('b', 'b', 1, 10, 'checklist.leak.note', 'B')]);
    expect(concurrent.conflicts).toHaveLength(1);
    const sequential = reduceEvents('report-1', [makeEvent('a', 'a', 1, 10, 'checklist.leak.note', 'A'), makeEvent('b', 'b', 1, 11, 'checklist.leak.note', 'B', { seen: { a: 1 } })]);
    expect(sequential.conflicts).toHaveLength(0);
  });

  it('marks a conflict resolved only after a causal restore observes both versions', () => {
    const result = reduceEvents('report-1', [
      makeEvent('winner', 'a', 1, 10, 'checklist.leak.note', 'Current value'),
      makeEvent('loser', 'b', 1, 10, 'checklist.leak.note', 'Previous value'),
      makeEvent('resolution', 'a', 2, 11, 'checklist.leak.note', 'Current value', {
        op: 'restore',
        seen: { a: 1, b: 1 },
      }),
      makeEvent('resolution-again', 'a', 3, 12, 'checklist.leak.note', 'Previous value', {
        op: 'restore',
        seen: { a: 2, b: 1 },
      }),
    ]);

    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].status).toBe('resolved');
    expect(result.conflicts[0].resolution_event?.event_id).toBe('resolution-again');
  });

  it('makes checklist delete win over a late edit and retains the edit', () => {
    const result = reduceEvents('report-1', [makeEvent('edit', 'b', 1, 99, 'checklist.leak.note', 'restore me'), makeEvent('delete', 'a', 1, 1, 'checklist.leak', null, { op: 'delete' })]);
    expect(result.document.checklist.leak).toBeUndefined();
    expect(result.document.checklistTombstones.leak.event_id).toBe('delete');
    expect(result.conflicts.some((conflict) => conflict.reason === 'delete-wins' && conflict.loser_event.event_id === 'edit')).toBe(true);
  });

  it('does not report a delete-wins conflict for a sequential same-device edit and delete', () => {
    const result = reduceEvents('report-1', [
      makeEvent('insert', 'a', 1, 1, 'checklist', item('leak', 'm'), { op: 'insert' }),
      makeEvent('edit', 'a', 2, 2, 'checklist.leak.status', 'fail', { seen: { a: 1 } }),
      makeEvent('delete', 'a', 3, 3, 'checklist.leak', null, { op: 'delete', seen: { a: 2 } }),
    ]);

    expect(result.document.checklist.leak).toBeUndefined();
    expect(result.conflicts).toHaveLength(0);
  });

  it('does not let a field-level restore recreate a deleted checklist item', () => {
    const result = reduceEvents('report-1', [
      makeEvent('insert', 'a', 1, 1, 'checklist', item('leak', 'm'), { op: 'insert' }),
      makeEvent('field-restore', 'b', 1, 2, 'checklist.leak.note', 'stale note', { op: 'restore' }),
      makeEvent('delete', 'a', 2, 3, 'checklist.leak', null, { op: 'delete' }),
    ]);

    expect(result.document.checklist.leak).toBeUndefined();
    expect(result.document.checklistTombstones.leak.event_id).toBe('delete');
  });

  it('allows a later explicit restore event to revive a deleted checklist item', () => {
    const deleted = item('leak', 'm', 'wet seal');
    const result = reduceEvents('report-1', [
      makeEvent('insert', 'a', 1, 1, 'checklist', deleted, { op: 'insert' }),
      makeEvent('delete', 'a', 2, 2, 'checklist.leak', null, { op: 'delete' }),
      makeEvent('restore', 'a', 3, 3, 'checklist.leak', deleted, { op: 'restore' }),
    ]);
    expect(result.document.checklist.leak).toEqual(deleted);
    expect(result.document.checklistTombstones.leak).toBeUndefined();
  });

  it('converges under event permutations and duplicate delivery with fractional ordering', () => {
    const between = fractionalBetween('a', 'c');
    const events = [makeEvent('1', 'a', 1, 1, 'checklist', item('left', 'a'), { op: 'insert' }), makeEvent('2', 'b', 1, 1, 'checklist', item('right', 'c'), { op: 'insert' }), makeEvent('3', 'c', 1, 2, 'checklist', item('middle-b', between), { op: 'insert' }), makeEvent('4', 'd', 1, 2, 'checklist', item('middle-a', between), { op: 'insert' })];
    const expected = reduceEvents('report-1', events);
    for (const ordering of permute(events)) expect(reduceEvents('report-1', [...ordering, ...ordering.slice(0, 2)])).toEqual(expected);
  });

  it('preserves distinct checklist inserts when item fields are updated', () => {
    const firstItem = item('first', 'm');
    const secondItem = item('second', 't');
    const events = [
      makeEvent('first-insert', 'a', 1, 1, 'checklist', firstItem, { op: 'insert' }),
      makeEvent('first-note', 'a', 2, 2, 'checklist.first.note', 'Seal is wet'),
      makeEvent('second-insert', 'a', 3, 3, 'checklist', secondItem, { op: 'insert' }),
    ];
    const expected = reduceEvents('report-1', events);

    expect(expected.document.checklist).toEqual({
      first: { ...firstItem, note: 'Seal is wet' },
      second: secondItem,
    });
    for (const ordering of permute(events)) expect(reduceEvents('report-1', ordering)).toEqual(expected);
  });
});

describe('restore and sync facade', () => {
  it('restores unsaved drafts from local events and deduplicates event IDs', () => {
    const engine = new SyncEngine('report-1');
    const one = makeEvent('one', 'a', 1, 1, 'notes', 'offline note');
    expect(engine.apply(one)).toBe(true);
    expect(engine.apply(one)).toBe(false);
    const result = restore('report-1', engine.getEvents());
    expect(result.unsavedEventCount).toBe(1);
    expect(result.state.document.notes).toBe('offline note');
  });
});
