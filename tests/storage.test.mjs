import { positiveMeterConfig } from './fixtures/meter-config-positive.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergePeriodEdits,
  periodKey,
  hasEnteredData,
  queueDepartedPeriods,
  restorePeriodQueue,
  samePeriodContent,
  createDraftBackup,
  restoreDraftBackup,
  MAX_BACKUP_BYTES,
  sameWorkspace,
  undoWorkspace,
  fillRestoredPeriods,
  changeDraftPeriod,
  restorePeriodDraft,
} from '../storage.js';
import {
  createDraft,
  createWorkingHoursDraft,
  createNightShiftDraft,
  calculateDraft,
} from '../engine.js';
import { planPeriodAutosaves } from '../server/period-autosaves.js';
import { reportSnapshot } from '../server/report-data.js';
import { graphValues } from '../graph-data.js';
import { exampleDraft } from '../examples.js';

test('offline edits to newly present optional observations retain stored cells missing from the seed', () => {
  const stored = {
    water: { start: '', end: '42.00' },
    airCompressor: { start: '', end: '350,000' },
    additionalReadings: [
      { start: '', end: '80.0' },
      { start: '', end: '' },
      { start: '', end: '' },
      { start: '', end: '' },
    ],
  };
  const edited = {
    water: { start: '30.000', end: '' },
    airCompressor: { start: '320', end: '' },
    additionalReadings: [
      { start: '75', end: '' },
      { start: '', end: '' },
      { start: '', end: '' },
      { start: '', end: '' },
    ],
  };
  assert.deepEqual(mergePeriodEdits(stored, {}, edited), {
    water: { start: '30.000', end: '42.00' },
    airCompressor: { start: '320', end: '350,000' },
    additionalReadings: [{ start: '75', end: '80.0' }, ...edited.additionalReadings.slice(1)],
  });
  assert.throws(
    () => mergePeriodEdits({ water: { start: '31', end: '' } }, {}, edited),
    /DRAFT_CONFLICT/,
  );
  assert.equal(
    mergePeriodEdits(stored, stored, { ...stored, water: { start: '', end: '' } }).water.end,
    '',
  );
});

test('rejects concurrent refill list edits rather than dropping or mixing events by index', () => {
  const event = (reading) => ({
    before: { reading, temperature: '' },
    after: { reading: '80', temperature: '' },
  });
  const seed = { refills: [event('40'), event('50')] };
  const add = { refills: [...seed.refills, event('60')] };
  const remove = { refills: [seed.refills[1]] };
  const correct = { refills: [event('41'), seed.refills[1]] };
  for (const [stored, base, edited] of [
    [add, seed, remove],
    [add, seed, correct],
    [correct, seed, remove],
    [{ refills: [event('42')] }, { refills: [] }, { refills: [event('43')] }],
    [{ refills: [seed.refills[1], event('60')] }, seed, correct],
  ]) {
    assert.throws(() => mergePeriodEdits(stored, base, edited), /DRAFT_CONFLICT/);
  }
  assert.deepEqual(mergePeriodEdits(seed, seed, remove), remove);
  assert.deepEqual(mergePeriodEdits(add, seed, add), add);
  assert.deepEqual(
    mergePeriodEdits(
      { ...add, enabled: true },
      { ...seed, enabled: true },
      { ...seed, enabled: false },
    ),
    { ...add, enabled: false },
  );
});
test('loading a previously filled date retains known readings and applies only edits made during its load', () => {
  const stored = createDraft('JRE', '2026-10-29', '2026-10-30');
  stored.rows[0].start[0] = '123';
  stored.rows[0].end[0] = '140';
  const seed = createDraft('JRE', '2026-10-29', '2026-10-30'),
    edited = structuredClone(seed);
  edited.rows[1].end[0] = '5';
  const result = mergePeriodEdits(stored, seed, edited);
  assert.equal(result.rows[0].start[0], '123');
  assert.equal(result.rows[0].end[0], '140');
  assert.equal(result.rows[1].end[0], '5');
  assert.equal(stored.rows[1].end[0], '');
});
test('deliberate edits and clears survive hydration without treating unloaded blanks as clears', () => {
  const stored = { reading: '100', other: '80' },
    seed = { reading: '100', other: '' },
    edited = { reading: '', other: '' };
  assert.deepEqual(mergePeriodEdits(stored, seed, edited), { reading: '', other: '80' });
});

test('server rejects navigating blank local fields onto an archived document without its observed version', async () => {
  const filled = createDraft('JRE', '2026-10-29', '2026-10-30');
  filled.rows[0].start[0] = '100';
  filled.rows[0].end[0] = '125';
  const snapshot = reportSnapshot(filled, { allowPartial: true });
  const client = {
    query: async () => ({
      rows: [
        {
          id: 'stored',
          plant: 'JRE',
          report_kind: 'daily',
          start_date: filled.startDate,
          end_date: filled.endDate,
          snapshot,
          version: 8,
          base_revision: 0,
          checkpoint_revision: 0,
        },
      ],
    }),
  };
  const blank = createDraft('JRE', filled.startDate, filled.endDate);
  await assert.rejects(
    planPeriodAutosaves(client, 'owner', [blank], {
      previous: { drafts: { JRE: createDraft('JRE', '2026-10-27', '2026-10-28') } },
    }),
    (e) => e.message === 'DRAFT_CONFLICT',
  );
  assert.equal(snapshot.draft.rows[0].start[0], '100');
  const allowed = await planPeriodAutosaves(client, 'owner', [blank], {
    previous: {},
    versions: { 'JRE:daily:2026-10-29:2026-10-30': 8 },
  });
  assert.equal(allowed.changes.length, 1);
});

test('offline edits conflicting with previously unseen stored readings stop instead of overwriting', () => {
  assert.throws(
    () => mergePeriodEdits({ reading: '200' }, { reading: '' }, { reading: '150' }),
    /DRAFT_CONFLICT/,
  );
});

test('opening unchanged stored readings does not rewrite output with the current calculator', async () => {
  const draft = createDraft('JRE', '2026-10-29', '2026-10-30');
  draft.rows[0].start[0] = '100';
  draft.rows[0].end[0] = '125';
  const snapshot = reportSnapshot(draft, { allowPartial: true });
  snapshot.output.reportText = 'Preserved historical output';
  const client = {
    query: async () => ({
      rows: [
        {
          id: 'stored',
          plant: 'JRE',
          report_kind: 'daily',
          start_date: draft.startDate,
          end_date: draft.endDate,
          snapshot,
          version: 1,
          base_revision: 0,
          checkpoint_revision: 0,
        },
      ],
    }),
  };
  const plan = await planPeriodAutosaves(client, 'owner', [draft]);
  assert.equal(plan.changes.length, 0);
  assert.equal(snapshot.output.reportText, 'Preserved historical output');
  const edited = structuredClone(draft);
  edited.rows[0].end[0] = '130';
  assert.equal((await planPeriodAutosaves(client, 'owner', [edited])).changes.length, 1);
  assert.equal(snapshot.output.reportText, 'Preserved historical output');
});

const owner = 'b89c2b90-bbee-4a90-bd68-a0e9fc761352';
const workspace = () => ({
  version: 4,
  autosaveLayout: 1,
  drafts: {
    JRE: createDraft('JRE', '2026-10-14', '2026-10-15'),
    UNILAND: createDraft('UNILAND', '2026-10-14', '2026-10-15'),
  },
  workingHours: {
    JRE: createWorkingHoursDraft('JRE', '2026-10-14'),
    UNILAND: createWorkingHoursDraft('UNILAND', '2026-10-14'),
  },
  nightShifts: {
    JRE: createNightShiftDraft('JRE', '2026-10-14'),
    UNILAND: createNightShiftDraft('UNILAND', '2026-10-14'),
  },
});
test('dated partial documents preserve invalid raw input and expose only available calculated values', () => {
  for (const plant of ['JRE', 'UNILAND'])
    for (const collection of ['drafts', 'workingHours', 'nightShifts']) {
      const d = workspace()[collection][plant];
      assert.ok(periodKey(d));
      assert.equal(hasEnteredData(d), false);
      d.rows[0].start[0] = '100';
      d.rows[0].end[0] = '110';
      d.water = { start: '123,', end: '' };
      d.gas.entries[3].start.temperature = '99';
      assert.equal(hasEnteredData(d), true);
      const result = reportSnapshot(d, { allowPartial: true });
      assert.equal(result.complete, false);
      assert.equal(result.draft.water.start, '123,');
      assert.equal(result.draft.gas.entries[3].start.temperature, '99');
      const values = graphValues(result, plant);
      assert.equal(values.w0, null);
      assert.ok(values.r0 > 0);
      assert.throws(() => reportSnapshot(d), /INCOMPLETE_REPORT/);
    }
});
test('period departure journals the exact previous data, coalesces replacements and ignores examples', () => {
  const before = workspace();
  before.drafts.JRE.rows[0].start[0] = '123.';
  const original = structuredClone(before);
  const after = workspace();
  after.drafts.JRE.startDate = '2026-10-15';
  after.drafts.JRE.endDate = '2026-10-16';
  let queue = queueDepartedPeriods([], before, after);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].rows[0].start[0], '123.');
  before.drafts.JRE.rows[0].start[0] = '';
  queue = queueDepartedPeriods(queue, before, after);
  assert.equal(queue.length, 1);
  assert.equal(hasEnteredData(queue[0]), false);
  assert.deepEqual(original.drafts.JRE.rows[0].start, ['123.']);
  before.drafts.JRE.isExample = true;
  assert.deepEqual(queueDepartedPeriods([], before, after), []);
  after.drafts.JRE.startDate = '';
  assert.equal(periodKey(after.drafts.JRE), null);
  assert.throws(() => restorePeriodQueue([after.drafts.JRE]));
});
test('manual checkpoint equality ignores key order and engine labels but retains every raw field and output difference', () => {
  const draft = workspace().drafts.JRE;
  const a = { draft, output: { reportText: 'x', worksheetText: 'y' }, engineVersion: 'old' };
  const b = {
    output: { worksheetText: 'y', reportText: 'x' },
    engineVersion: 'new',
    draft: structuredClone(draft),
  };
  assert.equal(samePeriodContent(a, b), true);
  b.draft.rows[0].start[0] = '0';
  assert.equal(samePeriodContent(a, b), false);
  b.draft = structuredClone(draft);
  b.output.reportText = 'z';
  assert.equal(samePeriodContent(a, b), false);
});
test('v5 backup preserves pending periods without secrets and legacy backups leave the journal unspecified', () => {
  const w = workspace();
  const departed = structuredClone(w.drafts.JRE);
  departed.rows[0].start[0] = '77.';
  departed.password = 'synthetic-only';
  w.pendingPeriods = [departed];
  const raw = createDraftBackup(w, owner);
  assert.equal(raw.includes('synthetic-only'), false);
  const restored = restoreDraftBackup(raw, owner);
  assert.equal(restored.pendingPeriods[0].rows[0].start[0], '77.');
  assert.equal(restored.autosaveLayout, 1);
  const old = JSON.parse(raw);
  old.version = 4;
  delete old.pendingPeriods;
  assert.equal('pendingPeriods' in restoreDraftBackup(JSON.stringify(old), owner), false);
  const bad = JSON.parse(raw);
  bad.pendingPeriods[0].startDate = '';
  assert.throws(() => restoreDraftBackup(JSON.stringify(bad), owner), /backupInvalid/);
  bad.pendingPeriods = {};
  assert.throws(() => restoreDraftBackup(JSON.stringify(bad), owner), /backupInvalid/);
});

// draft backup
{
  const owner = 'b89c2b90-bbee-4a90-bd68-a0e9fc761352';
  const workspace = () => ({
    version: 4,
    drafts: { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND') },
  });

  test('backup preserves incomplete electricity, gas, refills, water, extra pairs and original decimal strings', () => {
    const input = workspace();
    for (const plant of ['JRE', 'UNILAND']) {
      const d = input.drafts[plant];
      d.startDate = '2026-10-12';
      d.endDate = '2026-10-13';
      d.rows[0].start[0] = '123,000';
      d.water = { start: '100.', end: '' };
      d.gas.entries[3] = {
        enabled: true,
        start: { reading: '1000', temperature: '33,5', unit: 'mm' },
        end: { reading: '', temperature: '', unit: 'mm' },
        refills: [
          {
            before: { reading: '800', temperature: '30', unit: 'mm' },
            after: { reading: '1200', temperature: '40', unit: 'mm' },
          },
        ],
      };
      d.utilities[0].note = '<img src=x onerror=alert(1)>';
    }
    input.drafts.JRE.additionalReadings = [
      { start: '100,25', end: '' },
      ...Array.from({ length: 3 }, () => ({ start: '', end: '' })),
    ];
    const before = JSON.stringify(input);
    const restored = restoreDraftBackup(createDraftBackup(input, owner), owner);
    for (const plant of ['JRE', 'UNILAND']) {
      for (const key of [
        'rows',
        'utilities',
        'gas',
        'water',
        'additionalReadings',
        'startDate',
        'endDate',
      ])
        assert.deepEqual(restored.drafts[plant][key], input.drafts[plant][key]);
    }
    assert.deepEqual(restored.reportLinks, {});
    assert.equal(JSON.stringify(input), before);
  });

  test('backup strips report links, sessions, untrusted fields and calculated totals', () => {
    const input = workspace();
    input.reportLinks = { JRE: { id: owner, revision: 1 } };
    input.cookie = 'synthetic-cookie';
    input.drafts.JRE.password = 'synthetic-password';
    input.drafts.JRE.gas.entries[0].kg = 999;
    const raw = createDraftBackup(input, owner);
    for (const text of ['reportLinks', 'synthetic-cookie', 'synthetic-password'])
      assert.equal(raw.includes(text), false);
    const parsed = JSON.parse(raw);
    assert.equal('kg' in parsed.workspace.drafts.JRE.gas.entries[0], false);
    parsed.workspace.drafts.JRE.rows[0].start[0] = 'x'.repeat(51);
    assert.throws(() => restoreDraftBackup(JSON.stringify(parsed), owner), /backupInvalid/);
  });

  test('backup rejects other accounts, corrupt files, unsupported versions and oversized content', () => {
    const raw = createDraftBackup(workspace(), owner);
    assert.throws(
      () => restoreDraftBackup(raw, '0d8ed4b6-5c2b-4f18-b91e-c051dfca530e'),
      /backupAccount/,
    );
    for (const value of [
      '{',
      'null',
      raw.replace('"version": 5', '"version": 99'),
      ' '.repeat(MAX_BACKUP_BYTES + 1),
    ])
      assert.throws(() => restoreDraftBackup(value, owner), /backupInvalid/);
    const parsed = JSON.parse(raw);
    parsed.workspace.drafts.UNILAND.gas.version = 'unknown';
    assert.throws(() => restoreDraftBackup(JSON.stringify(parsed), owner), /backupInvalid/);
  });

  test('complete backup round trip preserves the copied report and worksheet bytes', () => {
    const input = {
      version: 4,
      drafts: { JRE: exampleDraft('JRE'), UNILAND: exampleDraft('UNILAND') },
    };
    const restored = restoreDraftBackup(createDraftBackup(input, owner), owner);
    for (const plant of ['JRE', 'UNILAND']) {
      assert.equal(
        calculateDraft(restored.drafts[plant]).reportSectionText,
        calculateDraft(input.drafts[plant]).reportSectionText,
      );
      assert.equal(
        calculateDraft(restored.drafts[plant]).worksheetText,
        calculateDraft(input.drafts[plant]).worksheetText,
      );
    }
  });
}

test('draft comparison ignores JSON object key order without hiding changed observations', () => {
  const left = {
    version: 4,
    drafts: { JRE: { rows: [{ start: ['1,20', '2'], end: ['3', '4'] }] } },
  };
  const right = {
    drafts: { JRE: { rows: [{ end: ['3', '4'], start: ['1,20', '2'] }] } },
    version: 4,
  };
  const before = JSON.stringify(left);
  assert.equal(sameWorkspace(left, right), true);
  const altered = structuredClone(right);
  altered.drafts.JRE.rows[0].start.reverse();
  assert.equal(sameWorkspace(left, altered), false);
  altered.drafts.JRE.rows[0].start = ['1.20', '2'];
  assert.equal(sameWorkspace(left, altered), false);
  assert.equal(sameWorkspace(left, { ...right, futureCollection: {} }), false);
  assert.equal(sameWorkspace(left, { drafts: right.drafts }), false);
  assert.equal(sameWorkspace(left, null), false);
  assert.equal(JSON.stringify(left), before);
});

// Undo takes back one action and keeps what was typed after it.
const undoCopy = () => ({
  drafts: {
    JRE: createDraft('JRE', '2026-10-05', '2026-10-06'),
    UNILAND: createDraft('UNILAND', '2026-10-05', '2026-10-06'),
  },
  workingHours: {
    JRE: createWorkingHoursDraft('JRE', '2026-10-06'),
    UNILAND: createWorkingHoursDraft('UNILAND', '2026-10-06'),
  },
  nightShifts: {
    JRE: createNightShiftDraft('JRE', '2026-10-06'),
    UNILAND: createNightShiftDraft('UNILAND', '2026-10-06'),
  },
  reportLinks: {},
  pendingPeriods: [],
});
// The action clears the first JRE meter, also where the shift shares it.
function clearedCopies() {
  const before = undoCopy();
  before.drafts.JRE.rows[0].start[0] = '100';
  before.drafts.JRE.rows[0].end[0] = '110';
  before.workingHours.JRE.rows[0].start[0] = '110';
  const after = structuredClone(before);
  after.drafts.JRE.rows[0].start[0] = after.drafts.JRE.rows[0].end[0] = '';
  after.workingHours.JRE.rows[0].start[0] = '';
  return { before, after };
}

test('Undo keeps readings typed later in another field, the same field and the other factory', () => {
  const { before, after } = clearedCopies();
  const now = structuredClone(after);
  now.drafts.JRE.rows[0].start[0] = '105';
  now.drafts.JRE.rows[1].start[0] = '7';
  now.drafts.UNILAND.rows[0].start[0] = '500';
  const { workspace, changed } = undoWorkspace(before, after, now);
  assert.equal(changed, true);
  assert.equal(workspace.drafts.JRE.rows[0].start[0], '105');
  assert.equal(workspace.drafts.JRE.rows[0].end[0], '110');
  assert.equal(workspace.drafts.JRE.rows[1].start[0], '7');
  assert.equal(workspace.workingHours.JRE.rows[0].start[0], '110');
  assert.deepEqual(workspace.drafts.UNILAND, now.drafts.UNILAND);
});

test('Undo gives a shared reading that was typed later to every mode, also to a returned period', () => {
  const { before, after } = clearedCopies();
  const now = structuredClone(after);
  now.drafts.JRE.rows[0].end[0] = now.workingHours.JRE.rows[0].start[0] = '112';
  let { workspace } = undoWorkspace(before, after, now);
  assert.equal(workspace.drafts.JRE.rows[0].end[0], '112');
  assert.equal(workspace.workingHours.JRE.rows[0].start[0], '112');
  assert.equal(workspace.drafts.JRE.rows[0].start[0], '100');

  // The action moved Daily away. The 08:00 readings were then typed in the shift only.
  before.drafts.JRE.water = { start: '', end: '' };
  const moved = structuredClone(before);
  moved.drafts.JRE = createDraft('JRE', '2026-10-01', '2026-10-02');
  const later = structuredClone(moved);
  later.workingHours.JRE.rows[0].start[0] = '113';
  later.workingHours.JRE.water = { start: '55', end: '' };
  ({ workspace } = undoWorkspace(before, moved, later));
  assert.equal(workspace.drafts.JRE.startDate, '2026-10-05');
  assert.equal(workspace.drafts.JRE.rows[0].end[0], '113');
  assert.equal(workspace.drafts.JRE.water.end, '55');
  assert.equal(workspace.workingHours.JRE.rows[0].start[0], '113');
});

test('Undo takes back a collection that the action created, except the part typed later', () => {
  const before = undoCopy();
  delete before.drafts.JRE.water;
  delete before.drafts.JRE.additionalReadings;
  const after = structuredClone(before);
  after.drafts.JRE.water = { start: '', end: '40' };
  after.drafts.JRE.additionalReadings = Array.from({ length: 4 }, () => ({ start: '', end: '9' }));
  const now = structuredClone(after);
  now.drafts.JRE.water.start = '30';
  now.drafts.JRE.additionalReadings[1].end = '11';
  const undone = undoWorkspace(before, after, now).workspace.drafts.JRE;
  assert.deepEqual(undone.water, { start: '30', end: '' });
  assert.deepEqual(
    undone.additionalReadings.map((row) => row.end),
    ['', '11', '', ''],
  );
  const plain = undoWorkspace(before, after, structuredClone(after)).workspace.drafts.JRE;
  assert.equal(plain.water, undefined);
});

test('Undo returns a removed gas refill and keeps later readings of the same tank', () => {
  const point = (reading) => ({ reading, temperature: '' });
  const refill = (value) => ({ before: point(value), after: point(value + '0') });
  const before = undoCopy();
  Object.assign(before.drafts.JRE.gas.entries[0], {
    enabled: true,
    start: point('80'),
    refills: [refill('1'), refill('2')],
  });
  const after = structuredClone(before);
  after.drafts.JRE.gas.entries[0].refills.shift();
  const now = structuredClone(after);
  now.drafts.JRE.gas.entries[0].end = point('60');
  now.drafts.JRE.gas.entries[0].refills[0].after = point('25');
  const tank = ({ workspace }) => workspace.drafts.JRE.gas.entries[0];
  const undone = tank(undoWorkspace(before, after, now));
  assert.deepEqual(
    undone.refills.map((event) => [event.before.reading, event.after.reading]),
    [
      ['1', '10'],
      ['2', '25'],
    ],
  );
  assert.equal(undone.start.reading, '80');
  assert.equal(undone.end.reading, '60');

  // The other direction: an added refill goes again only while nobody typed in it.
  const filled = structuredClone(before);
  filled.drafts.JRE.gas.entries[0].refills[0].before = point('3');
  assert.equal(tank(undoWorkspace(after, before, filled)).refills.length, 2);
  assert.equal(tank(undoWorkspace(after, before, structuredClone(before))).refills.length, 1);
});

test('Undo keeps a tank on when its reading was typed after it was switched on', () => {
  const before = undoCopy();
  const after = structuredClone(before);
  after.drafts.JRE.gas.entries[0].enabled = true;
  const now = structuredClone(after);
  now.drafts.JRE.gas.entries[0].start.reading = '70';
  const [tank] = undoWorkspace(before, after, now).workspace.drafts.JRE.gas.entries;
  assert.equal(tank.enabled, true);
  assert.equal(tank.start.reading, '70');
});

test('Undo of a date change returns the whole period and queues later readings of the new one', () => {
  const { before } = clearedCopies();
  const after = structuredClone(before);
  after.drafts.JRE = createDraft('JRE', '2026-10-06', '2026-10-07');
  after.drafts.JRE.rows[0].start[0] = '110';
  after.pendingPeriods = [before.drafts.JRE];
  // Nothing typed: the new period makes no record.
  const plain = undoWorkspace(before, after, structuredClone(after));
  assert.deepEqual(plain.workspace.drafts.JRE, before.drafts.JRE);
  assert.deepEqual(plain.workspace.pendingPeriods, []);
  assert.deepEqual(plain.baseline.drafts.JRE, before.drafts.JRE);

  const now = structuredClone(after);
  now.drafts.JRE.rows[0].end[0] = '120';
  const other = createDraft('UNILAND', '2026-10-01', '2026-10-02');
  now.pendingPeriods.push(other);
  const { workspace } = undoWorkspace(before, after, now);
  assert.equal(workspace.drafts.JRE.startDate, '2026-10-05');
  assert.equal(workspace.drafts.JRE.rows[0].end[0], '110');
  const waiting = new Map(workspace.pendingPeriods.map((d) => [periodKey(d), d]));
  assert.equal(waiting.get('JRE:daily:2026-10-06:2026-10-07').rows[0].end[0], '120');
  assert.ok(waiting.has(periodKey(other)));
});

test('Undo is not possible when later readings of the new period cannot get their own record', () => {
  const { before } = clearedCopies();
  // Only the time changed, so both periods share one record.
  const after = structuredClone(before);
  after.workingHours.JRE.endTime = after.nightShifts.JRE.startTime = '18:00';
  const now = structuredClone(after);
  now.workingHours.JRE.rows[0].end[0] = '118';
  const timed = undoWorkspace(before, after, now);
  assert.equal(timed.changed, false);
  assert.deepEqual(timed.workspace, now);
  assert.equal(undoWorkspace(before, after, structuredClone(after)).changed, true);
  // A new period without valid dates has no record either.
  const undated = structuredClone(before);
  undated.drafts.JRE.endDate = '';
  const typed = structuredClone(undated);
  typed.drafts.JRE.rows[1].start[0] = '5';
  assert.equal(undoWorkspace(before, undated, typed).changed, false);
});

test('characters that the database cannot store leave a restored draft, other text stays', () => {
  const draft = createDraft('JRE', '2026-10-05', '2026-10-06');
  draft.utilities[0].note = 'a\0b\ud83d c \ud83d\ude00 \udc00 \u4e2d\ufffd\\u0000';
  assert.equal(
    restorePeriodDraft(draft).utilities[0].note,
    'ab c \ud83d\ude00  \u4e2d\ufffd\\u0000',
  );
});

test('a restored backup does not blank unsent readings of a period that is not on the page', () => {
  const workspace = () => ({
    drafts: { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND') },
    workingHours: {
      JRE: createWorkingHoursDraft('JRE'),
      UNILAND: createWorkingHoursDraft('UNILAND'),
    },
    nightShifts: { JRE: createNightShiftDraft('JRE'), UNILAND: createNightShiftDraft('UNILAND') },
  });
  const typed = createDraft('JRE', '2026-10-05', '2026-10-06');
  typed.rows[0].start[0] = '100';
  typed.rows[1].start[0] = '201';
  typed.water = { start: '7', end: '' };
  typed.gas.entries[0].enabled = true;
  typed.gas.entries[0].start.reading = '50';
  const old = createDraft('JRE', '2026-10-05', '2026-10-06');
  old.rows[1].start[0] = '200';
  old.water = { start: '', end: '9' };
  const expected = (draft) => {
    assert.equal(draft.rows[0].start[0], '100');
    assert.equal(draft.rows[1].start[0], '200');
    assert.deepEqual(draft.water, { start: '7', end: '9' });
    assert.equal(draft.gas.entries[0].start.reading, '50');
  };
  const other = createDraft('JRE', '2026-10-08', '2026-10-09');
  const queue = fillRestoredPeriods(workspace(), [typed, other], [old]);
  assert.deepEqual(queue.map(periodKey), [typed, other].map(periodKey));
  expected(queue[0]);
  const active = workspace();
  active.drafts.JRE = old;
  assert.deepEqual(fillRestoredPeriods(active, [typed, other], []), [other]);
  expected(active.drafts.JRE);
});

test('a restored backup never moves a reading to another shift time', () => {
  const collection = (create) => ({ JRE: create('JRE'), UNILAND: create('UNILAND') });
  const workspace = {
    drafts: collection(createDraft),
    workingHours: collection(createWorkingHoursDraft),
    nightShifts: collection(createNightShiftDraft),
  };
  const waiting = createWorkingHoursDraft('JRE', '2026-12-01', '08:00', '16:00');
  waiting.rows[1].end[0] = '777';
  const backup = createWorkingHoursDraft('JRE', '2026-12-01', '08:00', '17:00');
  backup.rows[0].end[0] = '500';
  assert.throws(() => fillRestoredPeriods(workspace, [waiting], [backup]), /shiftConflict/);
});

test('the first dates of a draft keep its manual totals, notes and refills', () => {
  const draft = createDraft('JRE');
  draft.utilities[0] = { value: '12.5', note: 'tank changed' };
  draft.gas.entries[0].enabled = true;
  draft.gas.entries[0].refills = [
    { before: { reading: '10', temperature: '' }, after: { reading: '90', temperature: '' } },
  ];
  const check = (next) => {
    assert.deepEqual(next.utilities[0], draft.utilities[0]);
    assert.deepEqual(next.gas.entries[0].refills, draft.gas.entries[0].refills);
  };
  const half = changeDraftPeriod(draft, '2026-12-01', '');
  check(half);
  const dated = changeDraftPeriod(half, '2026-12-01', '2026-12-02', draft);
  check(dated);
  // Another period starts without them.
  const other = changeDraftPeriod(dated, '2026-12-05', '2026-12-06');
  assert.equal(other.utilities[0].value, '');
  assert.deepEqual(other.gas.entries[0].refills, []);
});

test('a merge never moves a reading to another shift time', () => {
  const shift = (endTime, end = '', start = '') => {
    const draft = createWorkingHoursDraft('JRE', '2026-11-20', '08:00', endTime);
    draft.rows[0].start[0] = start;
    draft.rows[0].end[0] = end;
    return draft;
  };
  const merge = (stored, seed, edited) => mergePeriodEdits(stored, seed, edited);
  // Another device moved the end of the shift; this page typed the reading of the old time.
  assert.throws(
    () => merge(shift('17:15'), shift('17:00'), shift('17:00', '160')),
    /DRAFT_CONFLICT/,
  );
  // This page moved the time; another device typed the reading of the old time.
  assert.throws(
    () => merge(shift('17:00', '160'), shift('17:00'), shift('17:15')),
    /DRAFT_CONFLICT/,
  );
  // The page did not know the stored time when it typed.
  assert.throws(
    () => merge(shift('17:00', '101'), shift('17:15'), shift('17:15', '102')),
    /CONFLICT/,
  );
  const flow = shift('17:00');
  flow.water = { start: '', end: '5' };
  assert.throws(() => merge(shift('17:15'), shift('17:00'), flow), /DRAFT_CONFLICT/);
  const gas = shift('17:00');
  gas.gas.entries[1].end.reading = '5';
  assert.throws(() => merge(shift('17:15'), shift('17:00'), gas), /DRAFT_CONFLICT/);
  // The other side of the period and a reading that the time change removed still merge.
  const other = merge(shift('17:15'), shift('17:00'), shift('17:00', '', '7'));
  assert.deepEqual([other.endTime, other.rows[0].start[0]], ['17:15', '7']);
  const moved = merge(shift('17:00', '160'), shift('17:00', '160'), shift('17:15'));
  assert.deepEqual([moved.endTime, moved.rows[0].end[0]], ['17:15', '']);
});

test('a merge never drops a reading of a meter that the earlier start time does not have', () => {
  const { resolver, addedId } = positiveMeterConfig('JRE');
  const newer = resolver.get('JRE', 1);
  const added = newer.document.rows.findIndex(({ id }) => id === addedId);
  const seed = createNightShiftDraft('JRE', '2026-12-05', '17:15', '08:00', newer);
  const edited = structuredClone(seed);
  edited.rows[added].end[0] = '103';
  const stored = createNightShiftDraft('JRE', '2026-12-05', '17:00', '08:00');
  stored.water = { start: '101', end: '' };
  assert.throws(() => mergePeriodEdits(stored, seed, edited, resolver.get), /DRAFT_CONFLICT/);
  // The same start time belongs to one version, so the newer version keeps every reading.
  stored.startTime = '17:15';
  const merged = mergePeriodEdits(stored, seed, edited, resolver.get);
  assert.equal(merged.rows[added].end[0], '103');
  assert.equal(merged.water.start, '101');
});
