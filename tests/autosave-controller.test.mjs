import test from 'node:test';
import assert from 'node:assert/strict';
import { createDraft, createWorkingHoursDraft, createNightShiftDraft } from '../engine.js';
import { changeDraftPeriod, restoreWorkspace, STORAGE_KEY } from '../storage.js';
import { createDraftAutosave } from '../ui/drafts.js';
import { createMeterConfigResolver } from '../meter-config.js';
import { positiveMeterConfig } from './fixtures/meter-config-positive.mjs';
async function harness(
  t,
  { tombstone = false, journal = false, journalUnchanged = false, options: extra = {} } = {},
) {
  const savedGlobals = Object.fromEntries(
    ['document', 'window', 'sessionStorage', 'localStorage', 'confirm'].map((k) => [
      k,
      Object.getOwnPropertyDescriptor(globalThis, k),
    ]),
  );
  const elements = new Map(),
    tab = new Map(),
    browser = new Map();
  globalThis.document = {
    addEventListener() {},
    createElement() {
      return { textContent: '', append() {}, addEventListener() {}, setAttribute() {} };
    },
    getElementById(id) {
      if (!elements.has(id))
        elements.set(id, {
          hidden: false,
          textContent: '',
          dataset: {},
          events: {},
          addEventListener(type, handler) {
            this.events[type] = handler;
          },
          replaceChildren() {},
          append() {},
        });
      return elements.get(id);
    },
  };
  globalThis.window = { addEventListener() {} };
  globalThis.confirm = () => true;
  globalThis.sessionStorage = {
    setItem(k, v) {
      tab.set(k, v);
    },
    getItem(k) {
      return tab.get(k) || null;
    },
    removeItem(k) {
      tab.delete(k);
    },
  };
  globalThis.localStorage = {
    get length() {
      return browser.size;
    },
    key(index) {
      return [...browser.keys()][index] ?? null;
    },
    setItem(k, v) {
      browser.set(k, v);
    },
    getItem(k) {
      return browser.get(k) ?? null;
    },
    removeItem(k) {
      browser.delete(k);
    },
  };
  let workspace = {
    version: 4,
    autosaveLayout: 1,
    reportLinks: {},
    drafts: {
      JRE: createDraft('JRE', '2026-10-03', '2026-10-04'),
      UNILAND: createDraft('UNILAND'),
    },
    workingHours: Object.fromEntries(
      ['JRE', 'UNILAND'].map((p) => [p, createWorkingHoursDraft(p)]),
    ),
    nightShifts: Object.fromEntries(['JRE', 'UNILAND'].map((p) => [p, createNightShiftDraft(p)])),
  };
  workspace.drafts.JRE.rows[0].start[0] = '100';
  workspace.drafts.JRE.rows[0].end[0] = '110';
  if (journal) workspace = restoreWorkspace(JSON.stringify(workspace));
  const initial = structuredClone(workspace);
  let cloud = tombstone ? null : structuredClone(workspace),
    version = journal ? 3 : tombstone ? 7 : 1;
  const writes = [],
    gates = {};
  const autosave = createDraftAutosave({
    ...extra,
    read: () => workspace,
    apply: (w) => {
      workspace = w || structuredClone(initial);
      gates.onApply?.(workspace);
    },
    localSaved() {},
    request: async (_, options = {}) => {
      if (_.includes('?period=')) {
        const key = new URL('http://local' + _).searchParams.get('period');
        return typeof gates.periodDocument === 'function'
          ? gates.periodDocument(key)
          : gates.periodDocument || { key, draft: null, version: 0 };
      }
      if (options.body) {
        writes.push(structuredClone(options.body));
        const sent = structuredClone(options.body);
        if (gates.failWrites) throw Error('OFFLINE');
        if (gates.holdWrite)
          await new Promise((resolve) => {
            gates.releaseWrite = resolve;
          });
        if (options.body.workspace === null && gates.holdDelete)
          await new Promise((resolve) => {
            gates.releaseDelete = resolve;
          });
        if (options.body.baseVersion !== version) {
          if (!journal || !journalUnchanged) throw Error('DRAFT_CONFLICT');
          return {
            version,
            updated_at: '2026-10-24T01:00:00Z',
            unchanged: true,
            recordsChanged: false,
          };
        }
        cloud = sent.workspace;
        version++;
        if (gates.loseAnswer) throw Error('TIMEOUT');
      }
      if (!options.body && gates.holdRead)
        await new Promise((resolve) => {
          gates.releaseRead = resolve;
        });
      return {
        workspace: cloud,
        version: options.body && gates.invalidAck ? gates.invalidAck.version : version,
        updated_at: '2026-10-24T01:00:00Z',
        records: options.body ? undefined : gates.remoteRecords,
      };
    },
  });
  t.after(() => {
    autosave.reset(null);
    for (const [k, descriptor] of Object.entries(savedGlobals)) {
      if (descriptor) Object.defineProperty(globalThis, k, descriptor);
      else delete globalThis[k];
    }
  });
  if (journal) {
    const archived = createDraft('JRE', '2026-10-01', '2026-10-02');
    archived.rows[0].start[0] = '500';
    tab.set(
      STORAGE_KEY + '_b89c2b90-bbee-4a90-bd68-a0e9fc761352',
      JSON.stringify({
        ...workspace,
        tabRecovery: { version: 1, pending: true, pendingPeriods: [archived] },
      }),
    );
  }
  autosave.reset({ id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352' });
  assert.equal(await autosave.flushAll(), !journal || journalUnchanged);
  return {
    autosave,
    writes,
    read: () => workspace,
    setDraft: (d) => {
      workspace.drafts.JRE = d;
    },
    cloud: () => cloud,
    gates,
    browser,
    tab,
    status: () => elements.get('save-status').textContent,
    reopen: () => {
      autosave.reset(null);
      tab.clear();
      workspace = structuredClone(initial);
      autosave.reset({ id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352' });
    },
    advanceVersion: (next) => {
      version = next;
    },
    click: (id) => elements.get(id).events.click(),
    recovery: () => {
      const raw = tab.get(STORAGE_KEY + '_b89c2b90-bbee-4a90-bd68-a0e9fc761352');
      return raw ? JSON.parse(raw) : null;
    },
  };
}

test('two-field period changes preserve the original observation without archiving the intermediate period', async (t) => {
  const { autosave, writes, read, setDraft } = await harness(t);
  const origin = structuredClone(read().drafts.JRE);
  setDraft(changeDraftPeriod(read().drafts.JRE, '2026-10-03', '2026-10-05', origin));
  autosave.changed({ periodOnly: true });
  setDraft(changeDraftPeriod(read().drafts.JRE, '2026-10-04', '2026-10-05', origin));
  autosave.changed({ periodOnly: true });
  assert.equal(await autosave.flushAll(), true);
  assert.equal(writes.length, 1);
  assert.deepEqual(
    writes[0].periods.map((d) => [d.startDate, d.endDate]),
    [['2026-10-03', '2026-10-04']],
  );
  assert.equal(writes[0].workspace.drafts.JRE.rows[0].start[0], '110');
  assert.equal(writes[0].periods[0].rows[0].end[0], '110');
});

test('a first read with an unknown meter version asks for the versions and then saves', async (t) => {
  const { resolver } = positiveMeterConfig('JRE');
  let known = createMeterConfigResolver();
  const { autosave, read, cloud, reopen, advanceVersion } = await harness(t, {
    options: {
      lookup: (factory, version) => known.get(factory, version),
      beforeWrite: async () => {
        known = resolver;
        return true;
      },
    },
  });
  // Another device saved with a version that was published after this page read the versions.
  known = createMeterConfigResolver();
  const next = createDraft('JRE', '2026-12-06', '2026-12-07', resolver.get('JRE', 1));
  cloud().drafts.JRE = next;
  advanceVersion(5);
  reopen();
  assert.equal(await autosave.flush(), false);
  assert.equal(await autosave.flushAll(), true);
  assert.equal(read().drafts.JRE.meterConfigVersion, 1);
});

test('Save verification recreates an active workspace after a nonzero-version tombstone', async (t) => {
  const { autosave, writes, cloud } = await harness(t, { tombstone: true });
  assert.equal(await autosave.verify(), true);
  assert.ok(cloud());
  assert.equal(writes.length, 1);
  assert.equal(writes[0].baseVersion, 7);
  assert.equal(autosave.pending(), false);
});

test('reloading an identical workspace keeps the original token for unsynced archived periods', async (t) => {
  const { autosave, writes } = await harness(t, { journal: true });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].baseVersion, 1);
  assert.equal(autosave.pending(), true);
  assert.equal(autosave.workspace().pendingPeriods[0].rows[0].start[0], '500');
});

test('an identical queued-period retry is acknowledged without adopting its token early', async (t) => {
  const { autosave, writes } = await harness(t, { journal: true, journalUnchanged: true });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].baseVersion, 1);
  assert.equal(autosave.pending(), false);
  assert.deepEqual(autosave.workspace().pendingPeriods, []);
});

const tick = () => new Promise((resolve) => setImmediate(resolve));
test('explicit account recovery can leave a damaged journal without sending its malformed queue', async (t) => {
  const { autosave, tab, click, writes, status, read } = await harness(t, { tombstone: true });
  tab.set(
    STORAGE_KEY + '_b89c2b90-bbee-4a90-bd68-a0e9fc761352',
    JSON.stringify({
      ...read(),
      tabRecovery: { version: 7, pending: true, pendingPeriods: { broken: true } },
    }),
  );
  autosave.reset({ id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352' });
  assert.match(status(), /recovery copy is damaged/);
  click('draft-load-cloud');
  await tick();
  assert.equal(status(), 'All changes saved to your account.');
  assert.equal(writes.length, 0);
  assert.equal(autosave.pending(), false);
});

for (const version of [undefined, 0])
  test(`a ${version === undefined ? 'missing' : 'regressing'} acknowledgment version keeps raw input pending`, async (t) => {
    const { autosave, gates, read, recovery, browser } = await harness(t);
    gates.invalidAck = { version };
    read().drafts.JRE.rows[0].end[0] = '130.';
    autosave.changed();
    assert.equal(await autosave.flushAll(), false);
    assert.equal(autosave.pending(), true);
    assert.equal(recovery().tabRecovery.version, 1);
    assert.equal(recovery().drafts.JRE.rows[0].end[0], '130.');
    assert.equal(browser.size, 1);
    assert.equal(JSON.parse([...browser.values()][0]).drafts.JRE.rows[0].end[0], '130.');
  });

function queuedReading(value = '777') {
  const d = createDraft('JRE', '2026-10-01', '2026-10-02');
  d.rows[0].start[0] = value;
  return d;
}
test('loading the account copy cannot discard queue edits made during the request', async (t) => {
  const { autosave, gates, click } = await harness(t, { journal: true });
  gates.holdRead = true;
  click('draft-load-cloud');
  await tick();
  assert.equal(typeof gates.releaseRead, 'function');
  autosave.restorePeriods([queuedReading()]);
  autosave.changed();
  gates.releaseRead();
  await tick();
  assert.equal(autosave.workspace().pendingPeriods[0]?.rows[0].start[0], '777');
  assert.equal(autosave.pending(), true);
});
test('deleting the active draft retains queue edits made while deletion is pending', async (t) => {
  const { autosave, gates, recovery } = await harness(t);
  gates.holdDelete = true;
  const deleted = autosave.forget();
  await tick();
  assert.equal(typeof gates.releaseDelete, 'function');
  autosave.restorePeriods([queuedReading()]);
  autosave.changed();
  gates.releaseDelete();
  assert.equal(await deleted, true);
  assert.equal(recovery()?.tabRecovery.pendingPeriods[0]?.rows[0].start[0], '777');
  assert.equal(autosave.pending(), true);
});
test('verification cannot acknowledge queue edits or adopt another device token while reading', async (t) => {
  const { autosave, gates, advanceVersion, writes } = await harness(t);
  gates.holdRead = true;
  const checking = autosave.verify();
  await tick();
  autosave.restorePeriods([queuedReading()]);
  autosave.changed();
  advanceVersion(3);
  gates.releaseRead();
  gates.holdRead = false;
  assert.equal(await checking, false);
  assert.equal(await autosave.flushAll(), false);
  assert.equal(writes[0]?.baseVersion, 1);
  assert.equal(autosave.workspace().pendingPeriods[0]?.rows[0].start[0], '777');
});

test('reverting to the last local snapshot after a server conflict must not claim it is saved', async (t) => {
  const { autosave, read, cloud, advanceVersion, recovery } = await harness(t);
  const original = structuredClone(read());
  cloud().drafts.JRE.rows[0].end[0] = '999';
  advanceVersion(2);
  read().drafts.JRE.rows[0].end[0] = '120';
  autosave.changed();
  assert.equal(await autosave.flushAll(), false);
  read().drafts.JRE.rows[0].end[0] = original.drafts.JRE.rows[0].end[0];
  autosave.changed();
  assert.equal(autosave.pending(), true);
  assert.equal(recovery().tabRecovery.pending, true);
  assert.notEqual(
    document.getElementById('save-status').textContent,
    'All changes saved to your account.',
  );
  assert.equal(cloud().drafts.JRE.rows[0].end[0], '999');
  autosave.reset({ id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352' });
  assert.equal(await autosave.flushAll(), false);
  assert.equal(read().drafts.JRE.rows[0].end[0], original.drafts.JRE.rows[0].end[0]);
  assert.equal(autosave.pending(), true);
});

test('Save verifies the current autosave without creating repeated writes or checkpoints', async (t) => {
  const { autosave, read, writes } = await harness(t);
  read().drafts.JRE.rows[0].end[0] = '130';
  autosave.changed();
  assert.equal(await autosave.verify(), true);
  assert.equal(writes.length, 1);
  assert.equal(await autosave.verify(), true);
  assert.equal(writes.length, 1);
});
test('verification adopts a newer account copy when this tab has no edits of its own', async (t) => {
  const { autosave, cloud, advanceVersion, writes, read, recovery } = await harness(t);
  cloud().drafts.JRE.rows[0].end[0] = '999';
  advanceVersion(2);
  assert.equal(await autosave.verify(), true);
  assert.equal(writes.length, 0);
  assert.equal(read().drafts.JRE.rows[0].end[0], '999');
  assert.equal(cloud().drafts.JRE.rows[0].end[0], '999');
  assert.equal(recovery().tabRecovery.conflict, false);
});

test('edits to different readings on two devices merge instead of raising a conflict', async (t) => {
  const { autosave, cloud, advanceVersion, writes, read, status } = await harness(t);
  // Another device changed the End reading and the second meter; this tab changed the third.
  cloud().drafts.JRE.rows[0].end[0] = '115';
  cloud().drafts.JRE.rows[1].start[0] = '200';
  advanceVersion(5);
  read().drafts.JRE.rows[2].start[0] = '300';
  autosave.changed();
  assert.equal(await autosave.flushAll(), true);
  const sent = writes.at(-1);
  assert.equal(sent.baseVersion, 5);
  assert.equal(sent.workspace.drafts.JRE.rows[0].start[0], '100');
  assert.equal(sent.workspace.drafts.JRE.rows[0].end[0], '115');
  assert.equal(sent.workspace.drafts.JRE.rows[1].start[0], '200');
  assert.equal(sent.workspace.drafts.JRE.rows[2].start[0], '300');
  assert.equal(read().drafts.JRE.rows[0].end[0], '115');
  assert.equal(cloud().drafts.JRE.rows[2].start[0], '300');
  assert.equal(status(), 'All changes saved to your account.');
});

test('a plant this tab never opened takes the other device copy while local edits merge', async (t) => {
  const { autosave, cloud, advanceVersion, writes, read, status } = await harness(t);
  // This tab has an undated, empty UNILAND slot; another device dated it and entered a reading.
  const uniland = createDraft('UNILAND', '2026-10-03', '2026-10-04');
  uniland.rows[0].start[0] = '7';
  cloud().drafts.UNILAND = uniland;
  advanceVersion(3);
  read().drafts.JRE.rows[2].start[0] = '300';
  autosave.changed();
  assert.equal(await autosave.flushAll(), true);
  assert.equal(writes.at(-1).baseVersion, 3);
  assert.equal(read().drafts.UNILAND.startDate, '2026-10-03');
  assert.equal(read().drafts.UNILAND.rows[0].start[0], '7');
  assert.equal(cloud().drafts.UNILAND.rows[0].start[0], '7');
  assert.equal(cloud().drafts.JRE.rows[2].start[0], '300');
  assert.equal(status(), 'All changes saved to your account.');
});

test('an empty slot this tab dated at sign-in does not block merging another device edit', async (t) => {
  const { autosave, cloud, advanceVersion, read, status } = await harness(t);
  // NTP dated the empty UNILAND slot locally before any write; the account copy is undated.
  read().drafts.UNILAND = createDraft('UNILAND', '2026-12-21', '2026-12-22');
  cloud().drafts.JRE.rows[1].start[0] = '555';
  advanceVersion(4);
  read().drafts.JRE.rows[2].start[0] = '77';
  autosave.changed();
  assert.equal(await autosave.flushAll(), true);
  assert.equal(read().drafts.UNILAND.startDate, '2026-12-21');
  assert.equal(cloud().drafts.UNILAND.startDate, '2026-12-21');
  assert.equal(cloud().drafts.JRE.rows[1].start[0], '555');
  assert.equal(cloud().drafts.JRE.rows[2].start[0], '77');
  assert.equal(status(), 'All changes saved to your account.');
});

test('undated readings from another device are never replaced by an empty dated slot', async (t) => {
  const { autosave, cloud, advanceVersion, read, status } = await harness(t);
  read().drafts.UNILAND = createDraft('UNILAND', '2026-12-21', '2026-12-22');
  // Undated partial readings exist only in the account workspace, not in a period record.
  cloud().drafts.UNILAND.rows[0].start[0] = '42';
  advanceVersion(4);
  read().drafts.JRE.rows[2].start[0] = '77';
  autosave.changed();
  assert.equal(await autosave.flushAll(), false);
  assert.equal(cloud().drafts.UNILAND.rows[0].start[0], '42');
  assert.match(status(), /Another tab or device/);
});

test('a dated local period never replaces undated readings from another device', async (t) => {
  const { autosave, cloud, advanceVersion, read, status } = await harness(t);
  // The account slot moved to an undated draft with a reading; this tab keeps its dated period.
  const undated = createDraft('JRE');
  undated.rows[0].start[0] = '222';
  cloud().drafts.JRE = undated;
  advanceVersion(4);
  read().drafts.JRE.rows[2].start[0] = '77';
  autosave.changed();
  assert.equal(await autosave.flushAll(), false);
  assert.equal(cloud().drafts.JRE.rows[0].start[0], '222');
  assert.equal(read().drafts.JRE.rows[2].start[0], '77');
  assert.match(status(), /Another tab or device/);
});

test('the same reading changed differently on two devices stays an explicit conflict', async (t) => {
  const { autosave, cloud, advanceVersion, writes, read, status } = await harness(t);
  cloud().drafts.JRE.rows[0].end[0] = '999';
  advanceVersion(2);
  read().drafts.JRE.rows[0].end[0] = '120';
  read().drafts.JRE.rows[1].start[0] = '200';
  autosave.changed();
  assert.equal(await autosave.flushAll(), false);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].baseVersion, 1);
  assert.equal(cloud().drafts.JRE.rows[0].end[0], '999');
  assert.equal(read().drafts.JRE.rows[0].end[0], '120');
  assert.equal(read().drafts.JRE.rows[1].start[0], '200');
  assert.match(status(), /Another tab or device/);
});

test('a reload with pending edits merges a newer account copy and keeps both changes', async (t) => {
  const { autosave, cloud, advanceVersion, writes, read, gates } = await harness(t);
  gates.failWrites = true;
  read().drafts.JRE.rows[2].start[0] = '300';
  autosave.changed();
  assert.equal(await autosave.flushAll(), false);
  gates.failWrites = false;
  cloud().drafts.JRE.rows[1].start[0] = '200';
  advanceVersion(4);
  autosave.reset({ id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352' });
  assert.equal(await autosave.flushAll(), true);
  assert.equal(writes.at(-1).baseVersion, 4);
  assert.equal(cloud().drafts.JRE.rows[1].start[0], '200');
  assert.equal(cloud().drafts.JRE.rows[2].start[0], '300');
  assert.equal(read().drafts.JRE.rows[1].start[0], '200');
});

test('verification accepts schema defaults without ignoring raw reading differences', async (t) => {
  const { autosave, cloud, writes } = await harness(t);
  cloud().workingHours.JRE.isExample = false;
  cloud().workingHours.JRE.importIssues = [];
  assert.equal(await autosave.verify(), true);
  assert.equal(writes.length, 0);
  cloud().drafts.JRE.rows[0].start[0] = '777';
  assert.equal(await autosave.verify(), false);
});

test('a content conflict without a version change remains explicit after reload', async (t) => {
  const { autosave, cloud, writes, recovery } = await harness(t);
  cloud().drafts.JRE.rows[0].start[0] = '999';
  assert.equal(await autosave.verify(), false);
  assert.equal(recovery().tabRecovery.conflict, true);
  autosave.reset({ id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352' });
  assert.equal(await autosave.flushAll(), false);
  assert.equal(writes.length, 0);
  assert.equal(cloud().drafts.JRE.rows[0].start[0], '999');
});

test('account initialization writes newly seeded observations before confirming them', async (t) => {
  const { autosave, gates, writes, cloud, status, reopen } = await harness(t);
  gates.onApply = (workspace) => {
    // Opening the reporting form can seed an observation from a matching shift.
    workspace.drafts.JRE.rows[1].start[0] = '800.001';
  };
  gates.holdWrite = true;
  reopen();
  const saving = autosave.flushAll();
  await tick();
  assert.equal(writes[0]?.workspace.drafts.JRE.rows[1].start[0], '800.001');
  assert.notEqual(status(), 'All changes saved to your account.');
  assert.equal(cloud().drafts.JRE.rows[1].start[0], '');
  gates.releaseWrite();
  assert.equal(await saving, true);
  assert.equal(cloud().drafts.JRE.rows[1].start[0], '800.001');
});

test('a workspace reload cannot replace the concurrency token of a queued period', async (t) => {
  const { autosave, gates, recovery, writes } = await harness(t);
  const key = 'JRE:daily:2026-10-03:2026-10-04';
  const saved = recovery();
  saved.tabRecovery.pending = true;
  saved.tabRecovery.pendingPeriods = [structuredClone(saved.drafts.JRE)];
  saved.tabRecovery.pendingPeriods[0].rows[0].start[0] = '777';
  saved.tabRecovery.periodVersions = [[key, 4]];
  sessionStorage.setItem(
    STORAGE_KEY + '_b89c2b90-bbee-4a90-bd68-a0e9fc761352',
    JSON.stringify(saved),
  );
  gates.remoteRecords = [{ key, version: 5 }];
  gates.failWrites = true;
  autosave.reset({ id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352' });
  assert.equal(await autosave.flushAll(), false);
  assert.equal(writes.at(-1)?.periodVersions[key], 4);
  assert.equal(recovery().tabRecovery.periodVersions.find(([k]) => k === key)?.[1], 4);
});

test('loading the account copy does not acknowledge values seeded while applying it', async (t) => {
  const { autosave, cloud, advanceVersion, click, gates, status, writes, read } = await harness(t);
  cloud().drafts.JRE.rows[0].start[0] = '999';
  advanceVersion(2);
  read().drafts.JRE.rows[0].start[0] = '555';
  autosave.changed();
  assert.equal(await autosave.verify(), false);
  gates.onApply = (workspace) => (workspace.drafts.JRE.rows[1].start[0] = '840');
  gates.holdWrite = true;
  click('draft-load-cloud');
  await tick();
  assert.equal(writes.at(-1)?.workspace.drafts.JRE.rows[1].start[0], '840');
  assert.notEqual(status(), 'All changes saved to your account.');
  gates.releaseWrite();
  await tick();
  assert.equal(cloud().drafts.JRE.rows[1].start[0], '840');
});

test('first edit of an unobserved period preserves stored fields absent from the local form', async (t) => {
  const { autosave, read, gates, writes } = await harness(t);
  const stored = structuredClone(read().drafts.JRE);
  stored.rows[1].start[0] = '500';
  gates.periodDocument = { key: 'JRE:daily:2026-10-03:2026-10-04', draft: stored, version: 8 };
  read().drafts.JRE.rows[0].end[0] = '130';
  autosave.changed();
  assert.equal(await autosave.flushAll(), true);
  assert.equal(writes[0].workspace.drafts.JRE.rows[1].start[0], '500');
  assert.equal(writes[0].workspace.drafts.JRE.rows[0].end[0], '130');
});

test('offline revisiting and reload retain edits to a previously saved period', async (t) => {
  const { autosave, read, setDraft, gates, writes, cloud } = await harness(t);
  const key = 'JRE:daily:2026-10-03:2026-10-04',
    original = structuredClone(read().drafts.JRE);
  gates.periodDocument = (k) => ({
    key: k,
    draft: k === key ? original : null,
    version: k === key ? 1 : 0,
  });
  gates.failWrites = true;
  read().drafts.JRE.rows[0].end[0] = '120';
  autosave.changed();
  const next = createDraft('JRE', '2026-10-04', '2026-10-05');
  next.rows[0].start[0] = '120';
  const install = (loaded) => {
    setDraft(loaded[0]);
    autosave.changed({ periodOnly: true });
  };
  assert.equal(await autosave.navigate([next], install), true);
  assert.equal(
    await autosave.navigate([createDraft('JRE', '2026-10-03', '2026-10-04')], install),
    true,
  );
  assert.equal(read().drafts.JRE.rows[0].start[0], '100');
  assert.equal(read().drafts.JRE.rows[0].end[0], '120');
  autosave.reset({ id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352' });
  gates.failWrites = false;
  assert.equal(await autosave.flushAll(), true);
  assert.equal(cloud().drafts.JRE.rows[0].start[0], '100');
  assert.equal(cloud().drafts.JRE.rows[0].end[0], '120');
  assert.equal(writes.at(-1).workspace.drafts.JRE.rows[0].end[0], '120');
});

test('malformed baseline recovery is retained instead of silently replaced', async (t) => {
  const { autosave, read, writes, recovery } = await harness(t);
  const key = STORAGE_KEY + '_b89c2b90-bbee-4a90-bd68-a0e9fc761352';
  sessionStorage.setItem(
    key,
    JSON.stringify({
      ...read(),
      tabRecovery: { version: 1, pending: true, periodBases: 'invalid' },
    }),
  );
  autosave.reset({ id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352' });
  assert.equal(await autosave.flushAll(), false);
  assert.equal(writes.length, 0);
  assert.equal(recovery().tabRecovery.periodBases, 'invalid');
});

test('closing a tab before autosave keeps partial readings for the next authenticated visit', async (t) => {
  const { autosave, read, reopen, cloud, browser } = await harness(t);
  for (const collection of ['drafts', 'workingHours', 'nightShifts'])
    for (const plant of ['JRE', 'UNILAND']) {
      const draft = read()[collection][plant];
      draft.rows[0].end[0] = '130.';
      draft.water = { start: '100,25', end: '' };
      draft.utilities[0].note = 'Synthetic pending note';
      if (plant === 'JRE') {
        draft.gas.entries[3].start = { reading: '999.123456', temperature: '', unit: 'kg' };
        draft.additionalReadings = [
          { start: '10', end: '' },
          ...Array.from({ length: 3 }, () => ({ start: '', end: '' })),
        ];
      }
    }
  const expected = structuredClone(read());
  autosave.changed();
  reopen();
  await tick();
  assert.deepEqual(read(), expected);
  reopen();
  await tick();
  assert.deepEqual(read(), expected);
  assert.equal(await autosave.flushAll(), true);
  assert.deepEqual(cloud(), expected);
  assert.equal(
    browser.size,
    0,
    'Acknowledged duplicate recoveries are removed without keeping redundant copies',
  );
});

test('blocked browser recovery scanning does not discard the existing pending tab copy', async (t) => {
  const { autosave, read, cloud } = await harness(t);
  read().drafts.JRE.rows[0].end[0] = '140';
  autosave.changed();
  localStorage.key = () => {
    throw Error('STORAGE_BLOCKED');
  };
  autosave.reset({ id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352' });
  assert.equal(await autosave.flushAll(), true);
  assert.equal(cloud().drafts.JRE.rows[0].end[0], '140');
});

test('a recovery copy changed by its original writer is not deleted by another acknowledgment', async (t) => {
  const { autosave, read, browser, reopen } = await harness(t);
  read().drafts.JRE.rows[0].end[0] = '150';
  autosave.changed();
  reopen();
  await tick();
  const [sourceKey, source] = [...browser][0];
  const updated = JSON.parse(source);
  updated.drafts.JRE.rows[0].end[0] = '160';
  browser.set(sourceKey, JSON.stringify(updated));
  assert.equal(await autosave.flushAll(), true);
  assert.equal(JSON.parse(browser.get(sourceKey)).drafts.JRE.rows[0].end[0], '160');
});

test('a fresh server read removes exact recovery copies while preserving unique and queued readings', async (t) => {
  const { autosave, browser, cloud, read, reopen, writes } = await harness(t);
  const owner = 'b89c2b90-bbee-4a90-bd68-a0e9fc761352';
  const prefix = STORAGE_KEY + '_pending_' + owner + '_';
  for (const name of [
    'identical-one',
    'identical-two',
    'unique',
    'raw-format',
    'queued',
    'conflicted',
  ]) {
    const copy = structuredClone(cloud());
    copy.tabRecovery = { owner, version: 1, pending: true, pendingPeriods: [] };
    if (name === 'unique') copy.drafts.JRE.rows[0].end[0] = '111,00';
    if (name === 'raw-format') copy.drafts.JRE.rows[0].end[0] = '110.00';
    if (name === 'queued') copy.tabRecovery.pendingPeriods.push(queuedReading());
    if (name === 'conflicted') copy.tabRecovery.conflict = true;
    browser.set(prefix + name, JSON.stringify(copy));
  }
  const retained = [...browser].slice(2);
  reopen();
  await autosave.flushAll();
  assert.deepEqual(
    [...browser.keys()],
    retained.map(([key]) => key),
  );
  for (const [key, raw] of retained) assert.equal(browser.get(key), raw);
  assert.deepEqual(read(), restoreWorkspace(JSON.stringify(cloud())));
  assert.equal(writes.length, 0);
});

test('an acknowledged write cannot adopt edits typed while that request was in flight', async (t) => {
  const { autosave, read, gates, recovery } = await harness(t);
  read().drafts.JRE.rows[0].end[0] = '120';
  autosave.changed();
  gates.holdWrite = true;
  const saving = autosave.flush();
  await tick();
  assert.equal(typeof gates.releaseWrite, 'function');
  read().drafts.JRE.rows[0].end[0] = '130';
  autosave.changed();
  gates.releaseWrite();
  gates.holdWrite = false;
  assert.equal(await saving, false);
  const base = recovery().tabRecovery.periodBases.find(
    ([key]) => key === 'JRE:daily:2026-10-03:2026-10-04',
  )[1];
  assert.equal(base.rows[0].end[0], '120');
  assert.equal(read().drafts.JRE.rows[0].end[0], '130');
  assert.equal(autosave.pending(), true);
});

test('a late acknowledgment leaves the latest raw edits pending across both factories and all modes', async (t) => {
  const { autosave, read, cloud, gates, writes, recovery, status } = await harness(t);
  const setReadings = (value) => {
    for (const collection of ['drafts', 'workingHours', 'nightShifts'])
      for (const draft of Object.values(read()[collection])) draft.rows[0].end[0] = value;
    autosave.changed();
    return structuredClone(read());
  };
  const first = setReadings('00120,500');
  gates.holdWrite = true;
  const pending = autosave.flush();
  await tick();
  assert.deepEqual(writes[0].workspace, first);
  const latest = setReadings('00130.050');
  gates.holdWrite = false;
  gates.releaseWrite();
  assert.equal(await pending, false);
  assert.deepEqual(cloud(), first);
  assert.deepEqual(read(), latest);
  assert.deepEqual(recovery().drafts, latest.drafts);
  assert.deepEqual(recovery().workingHours, latest.workingHours);
  assert.deepEqual(recovery().nightShifts, latest.nightShifts);
  assert.equal(recovery().tabRecovery.pending, true);
  assert.notEqual(status(), 'All changes saved to your account.');
  assert.equal(await autosave.flushAll(), true);
  assert.deepEqual(writes[1].workspace, latest);
  assert.deepEqual(cloud(), latest);
});

test('a restored backup never loses silently to another stored copy of its period', async (t) => {
  const { autosave, gates, read, setDraft, status, writes } = await harness(t);
  const stored = createDraft('JRE', '2026-10-05', '2026-10-06');
  stored.rows[0].start[0] = '999';
  gates.periodDocument = (key) => ({ key, draft: stored, version: 4 });
  const backup = createDraft('JRE', '2026-10-05', '2026-10-06');
  backup.rows[0].start[0] = '200';
  setDraft(backup);
  autosave.restorePeriods([]);
  autosave.changed();
  assert.equal(await autosave.flushAll(), false);
  assert.equal(read().drafts.JRE.rows[0].start[0], '200');
  assert.match(status(), /Choose which copy to keep/);
  assert.equal(writes.length, 0);
});

test('a restored backup fills the blanks of the stored period and keeps its other readings', async (t) => {
  const { autosave, gates, setDraft, writes } = await harness(t);
  const stored = createDraft('JRE', '2026-10-05', '2026-10-06');
  stored.rows[1].start[0] = '50';
  gates.periodDocument = (key) =>
    key.includes('2026-10-05')
      ? { key, draft: stored, version: 4 }
      : { key, draft: null, version: 0 };
  const backup = createDraft('JRE', '2026-10-05', '2026-10-06');
  backup.rows[0].start[0] = '200';
  setDraft(backup);
  autosave.restorePeriods([]);
  autosave.changed();
  assert.equal(await autosave.flushAll(), true);
  const saved = writes.at(-1).workspace.drafts.JRE;
  assert.equal(saved.rows[0].start[0], '200');
  assert.equal(saved.rows[1].start[0], '50');
});

test('after the account copy was chosen, a value typed back is not lost to another device', async (t) => {
  const { autosave, gates, read, cloud, advanceVersion, click, writes } = await harness(t);
  gates.remoteRecords = [{ key: 'JRE:daily:2026-10-03:2026-10-04', version: 2 }];
  const draft = structuredClone(read().drafts.JRE);
  gates.periodDocument = (key) => ({ key, draft, version: 1 });
  cloud().drafts.JRE.rows[0].end[0] = '120';
  advanceVersion(2);
  read().drafts.JRE.rows[0].end[0] = '130';
  autosave.changed();
  assert.equal(await autosave.flushAll(), false);
  click('draft-load-cloud');
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(read().drafts.JRE.rows[0].end[0], '120');
  // 110 is the value from before the conflict. Another device saves another meter meanwhile.
  cloud().drafts.JRE.rows[1].start[0] = '5';
  advanceVersion(3);
  read().drafts.JRE.rows[0].end[0] = '110';
  autosave.changed();
  assert.equal(await autosave.flushAll(), true);
  assert.equal(writes.at(-1).workspace.drafts.JRE.rows[0].end[0], '110');
  assert.equal(writes.at(-1).workspace.drafts.JRE.rows[1].start[0], '5');
});

test('an offline import into another period does not clear its stored reading', async (t) => {
  const { autosave, gates, read, setDraft } = await harness(t);
  gates.failWrites = true;
  read().drafts.JRE.rows[1].start[0] = '7';
  autosave.changed();
  assert.equal(await autosave.flushAll(), false);
  // The meter stood still: its End is 110 in both periods.
  const stored = createDraft('JRE', '2026-10-04', '2026-10-05');
  stored.rows[0].end[0] = '110';
  gates.periodDocument = (key) =>
    key.includes('2026-10-05')
      ? { key, draft: stored, version: 4 }
      : { key, draft: null, version: 0 };
  const target = createDraft('JRE', '2026-10-04', '2026-10-05');
  let installed;
  assert.equal(
    await autosave.navigate([target], ([draft]) => {
      installed = draft;
    }),
    true,
  );
  installed.rows[0].start[0] = '110';
  setDraft(installed);
  autosave.changed();
  gates.failWrites = false;
  assert.equal(await autosave.flushAll(), true);
  assert.equal(read().drafts.JRE.rows[0].start[0], '110');
  assert.equal(read().drafts.JRE.rows[0].end[0], '110');
});

test('readings without a period join the stored period that is chosen for them', async (t) => {
  const { autosave, gates, read, setDraft } = await harness(t);
  const stored = createDraft('JRE', '2026-10-05', '2026-10-06');
  stored.rows[0].start[0] = '200';
  gates.periodDocument = (key) => ({ key, draft: stored, version: 4 });
  const choose = async (value) => {
    const undated = createDraft('JRE');
    undated.rows[value === '777' ? 1 : 0].start[0] = value;
    setDraft(undated);
    autosave.changed();
    const target = changeDraftPeriod(undated, '2026-10-05', '2026-10-06');
    let installed;
    await autosave.navigate([target], ([draft]) => (installed = draft), true);
    return installed;
  };
  const joined = await choose('777');
  assert.equal(joined.rows[0].start[0], '200');
  assert.equal(joined.rows[1].start[0], '777');
  // A different value for the same reading is never chosen silently.
  await assert.rejects(choose('201'), /DRAFT_CONFLICT/);
  assert.equal(read().drafts.JRE.rows[0].start[0], '201');
});

test('a number that is completed after a write without an answer is saved without a conflict', async (t) => {
  const { autosave, gates, read, cloud, writes, status } = await harness(t);
  read().drafts.JRE.rows[0].end[0] = '12';
  autosave.changed();
  gates.loseAnswer = true;
  assert.equal(await autosave.flush(), false);
  gates.loseAnswer = false;
  assert.equal(cloud().drafts.JRE.rows[0].end[0], '12');
  read().drafts.JRE.rows[0].end[0] = '125';
  autosave.changed();
  assert.equal(await autosave.flushAll(), true);
  assert.equal(writes.at(-1).workspace.drafts.JRE.rows[0].end[0], '125');
  assert.notEqual(status(), 'conflict');
});

test('a correction back to the last saved value replaces a write without an answer', async (t) => {
  const { autosave, gates, read, cloud } = await harness(t);
  const type = (value) => {
    read().drafts.JRE.rows[0].end[0] = value;
    autosave.changed();
  };
  type('12');
  assert.equal(await autosave.flushAll(), true);
  type('15');
  gates.loseAnswer = true;
  assert.equal(await autosave.flush(), false);
  gates.loseAnswer = false;
  assert.equal(cloud().drafts.JRE.rows[0].end[0], '15');
  type('12');
  assert.equal(autosave.pending(), true);
  assert.equal(await autosave.flushAll(), true);
  assert.equal(read().drafts.JRE.rows[0].end[0], '12');
  assert.equal(cloud().drafts.JRE.rows[0].end[0], '12');
});

test('another device that saves in between does not bring an undone write back', async (t) => {
  const { autosave, gates, read, cloud, advanceVersion } = await harness(t);
  const type = (value) => {
    read().drafts.JRE.rows[0].end[0] = value;
    autosave.changed();
  };
  type('12');
  assert.equal(await autosave.flushAll(), true);
  type('');
  gates.loseAnswer = true;
  assert.equal(await autosave.flush(), false);
  gates.loseAnswer = false;
  assert.equal(cloud().drafts.JRE.rows[0].end[0], '');
  // The other device changed the other factory only.
  cloud().drafts.UNILAND = createDraft('UNILAND', '2026-10-03', '2026-10-04');
  cloud().drafts.UNILAND.rows[1].start[0] = '7';
  advanceVersion(9);
  type('12');
  assert.equal(await autosave.flushAll(), true);
  assert.equal(read().drafts.JRE.rows[0].end[0], '12');
  assert.equal(cloud().drafts.JRE.rows[0].end[0], '12');
  assert.equal(cloud().drafts.UNILAND.rows[1].start[0], '7');
});

test('another device that changed the same reading after a lost answer is still a conflict', async (t) => {
  const { autosave, gates, read, cloud, advanceVersion } = await harness(t);
  read().drafts.JRE.rows[0].end[0] = '12';
  autosave.changed();
  gates.loseAnswer = true;
  assert.equal(await autosave.flush(), false);
  gates.loseAnswer = false;
  cloud().drafts.JRE.rows[0].end[0] = '999';
  advanceVersion(3);
  read().drafts.JRE.rows[0].end[0] = '125';
  autosave.changed();
  assert.equal(await autosave.flushAll(), false);
  assert.equal(autosave.conflicted(), true);
  assert.equal(cloud().drafts.JRE.rows[0].end[0], '999');
});

test('an equal workspace of another device does not confirm a queued correction', async (t) => {
  const { autosave, writes, read, setDraft, cloud, gates, advanceVersion } = await harness(t);
  const stored = structuredClone(read().drafts.JRE);
  gates.periodDocument = (key) =>
    key.includes('10-03')
      ? { key, version: 1, draft: structuredClone(stored) }
      : { key, version: 0, draft: null };
  gates.failWrites = true;
  read().drafts.JRE.rows[0].start[0] = '777';
  autosave.changed();
  await autosave.flushAll();
  const next = createDraft('JRE', '2026-10-04', '2026-10-05');
  next.rows[0].start[0] = '110';
  setDraft(next);
  autosave.changed({ periodOnly: true });
  await autosave.flushAll();
  // The other device moved to the same day. The queued correction was never stored.
  cloud().drafts.JRE = structuredClone(next);
  advanceVersion(2);
  gates.failWrites = false;
  await autosave.flushAll();
  const sent = writes.filter((write) => write.periods?.length).at(-1);
  assert.equal(sent.baseVersion, 2);
  assert.equal(sent.periods[0].rows[0].start[0], '777');
});

test('an example without dates does not join a stored period', async (t) => {
  const { autosave, gates, read, setDraft } = await harness(t);
  const stored = createDraft('JRE', '2026-10-05', '2026-10-06');
  stored.rows[0].start[0] = '200';
  gates.periodDocument = (key) => ({ key, draft: stored, version: 4 });
  const example = createDraft('JRE');
  example.isExample = true;
  example.rows[1].start[0] = '777';
  setDraft(example);
  autosave.changed();
  const target = changeDraftPeriod(example, '2026-10-05', '2026-10-06');
  await assert.rejects(
    autosave.navigate([target], () => assert.fail('must not open'), true),
    /DRAFT_CONFLICT/,
  );
  assert.equal(read().drafts.JRE.rows[1].start[0], '777');
});

test('a period that was read but never shown keeps its stored readings after an offline move', async (t) => {
  const h = await harness(t);
  const stored = createWorkingHoursDraft('JRE', '2026-10-05'),
    night = createNightShiftDraft('JRE', '2026-10-05');
  stored.rows[0].start[0] = '777';
  let nightFails = true;
  h.gates.periodDocument = (key) => {
    if (key.includes(':workingHours:2026-10-05'))
      return { key, draft: structuredClone(stored), version: 4 };
    if (nightFails && key.includes(':nightShift:')) throw Error('OFFLINE');
    return { key, draft: null, version: 0 };
  };
  const move = () =>
    h.autosave.navigate([structuredClone(stored), night].map(blank), ([day, next]) => {
      h.read().workingHours.JRE = day;
      h.read().nightShifts.JRE = next;
      h.autosave.changed({ periodOnly: true });
    });
  const blank = (draft) =>
    draft.periodKind === 'nightShift'
      ? createNightShiftDraft('JRE', draft.startDate)
      : createWorkingHoursDraft('JRE', draft.startDate);
  await assert.rejects(move());
  h.read().drafts.JRE.rows[0].end[0] = '111';
  h.autosave.changed();
  h.gates.failWrites = true;
  assert.equal(await move(), true);
  h.gates.failWrites = nightFails = false;
  assert.equal(await h.autosave.flushAll(), true);
  assert.equal(h.read().workingHours.JRE.rows[0].start[0], '777');
  assert.equal(h.cloud().workingHours.JRE.rows[0].start[0], '777');
  assert.equal(h.cloud().drafts.JRE.rows[0].end[0], '111');
});

test('a waiting reading joins the period that another device opened in the same slot', async (t) => {
  const { autosave, gates, read, setDraft, cloud, advanceVersion } = await harness(t);
  const day = (first, second) => {
    const draft = createDraft('JRE', '2026-10-05', '2026-10-06');
    draft.rows[0].start[0] = first;
    draft.rows[1].start[0] = second;
    return draft;
  };
  const home = structuredClone(read().drafts.JRE);
  const move = (target) =>
    autosave.navigate([target], ([draft]) => {
      setDraft(draft);
      autosave.changed({ periodOnly: true });
    });
  await move(day('', ''));
  gates.failWrites = true;
  read().drafts.JRE.rows[0].start[0] = '113';
  autosave.changed();
  await move(structuredClone(home));
  // The other device shows the same day and has typed another meter.
  cloud().drafts.JRE = day('', '112');
  advanceVersion(9);
  gates.periodDocument = (key) =>
    key.includes('2026-10-05')
      ? { key, draft: day('', '112'), version: 2 }
      : { key, draft: structuredClone(home), version: 1 };
  gates.failWrites = false;
  assert.equal(await autosave.flushAll(), true);
  assert.equal(autosave.conflicted(), false);
  assert.equal(cloud().drafts.JRE.startDate, '2026-10-05');
  assert.equal(cloud().drafts.JRE.rows[0].start[0], '113');
  assert.equal(cloud().drafts.JRE.rows[1].start[0], '112');
});

test('a second date change does not undo what was read for a waiting period', async (t) => {
  const { autosave, gates, read, setDraft, writes } = await harness(t);
  const stored = createDraft('JRE', '2026-10-05', '2026-10-06');
  stored.rows[0].start[0] = '777';
  let readable = false;
  gates.periodDocument = (key) => {
    if (!readable) throw Error('OFFLINE');
    return key.includes('2026-10-05')
      ? { key, draft: structuredClone(stored), version: 4 }
      : { key, draft: null, version: 0 };
  };
  const move = (start, end) =>
    autosave.navigate([createDraft('JRE', start, end)], ([draft]) => {
      setDraft(draft);
      autosave.changed({ periodOnly: true });
    });
  gates.failWrites = true;
  read().drafts.JRE.rows[0].end[0] = '111';
  autosave.changed();
  await move('2026-10-05', '2026-10-06');
  read().drafts.JRE.rows[1].start[0] = '5';
  autosave.changed();
  await move('2026-10-07', '2026-10-08');
  // The account can be read again, but the write still fails.
  readable = true;
  await move('2026-10-09', '2026-10-10');
  gates.failWrites = false;
  assert.equal(await autosave.flushAll(), true);
  const sent = writes.at(-1).periods.find((draft) => draft.startDate === '2026-10-05');
  assert.equal(sent.rows[1].start[0], '5');
  assert.equal(sent.rows[0].start[0], '777');
});

test('a date change does not blank the period that a merge opened while it waited', async (t) => {
  const { autosave, gates, read, setDraft, cloud, advanceVersion } = await harness(t);
  const theirs = createDraft('JRE', '2026-10-05', '2026-10-06');
  theirs.rows[0].start[0] = '10008';
  gates.periodDocument = (key) =>
    key.includes('2026-10-05')
      ? { key, draft: structuredClone(theirs), version: 3 }
      : { key, draft: null, version: 0 };
  read().drafts.UNILAND = createDraft('UNILAND', '2026-10-03', '2026-10-04');
  read().drafts.UNILAND.rows[0].start[0] = '4';
  autosave.changed();
  assert.equal(await autosave.flushAll(), true);
  cloud().drafts.JRE = structuredClone(theirs);
  advanceVersion(9);
  read().drafts.UNILAND.rows[0].start[0] = '5';
  autosave.changed();
  // The merge succeeds and the write after it fails.
  gates.onApply = () => (gates.failWrites = true);
  await autosave.navigate([createDraft('JRE', '2026-10-05', '2026-10-06')], ([draft]) => {
    setDraft(draft);
    autosave.changed({ periodOnly: true });
  });
  assert.equal(gates.failWrites, true);
  gates.onApply = null;
  gates.failWrites = false;
  assert.equal(await autosave.flushAll(), true);
  assert.equal(read().drafts.JRE.rows[0].start[0], '10008');
  assert.equal(cloud().drafts.JRE.rows[0].start[0], '10008');
  assert.equal(cloud().drafts.UNILAND.rows[0].start[0], '5');
});

test('a date change does not replace undated readings that a merge brought while it waited', async (t) => {
  const { autosave, read, setDraft, cloud, advanceVersion } = await harness(t);
  setDraft(createDraft('JRE'));
  autosave.changed();
  assert.equal(await autosave.flushAll(), true);
  cloud().drafts.JRE.rows[0].start[0] = '10007';
  advanceVersion(9);
  setDraft(createDraft('JRE', '2026-10-05', ''));
  autosave.changed({ periodOnly: true });
  const done = await autosave.navigate(
    [createDraft('JRE', '2026-10-05', '2026-10-06')],
    ([draft]) => {
      setDraft(draft);
      autosave.changed({ periodOnly: true });
    },
  );
  assert.equal(await autosave.flushAll(), true);
  assert.equal(read().drafts.JRE.rows[0].start[0], '10007');
  assert.equal(cloud().drafts.JRE.rows[0].start[0], '10007');
  assert.equal(done, false);
});

test('a merge does not leave out a shared reading that only the neighbouring period shows', async (t) => {
  const { autosave, read, cloud, advanceVersion } = await harness(t);
  const day = createWorkingHoursDraft('JRE', '2026-10-05'),
    night = createNightShiftDraft('JRE', '2026-10-05'),
    counters = (side, value) =>
      Array.from({ length: 4 }, (_, i) => ({ start: '', end: '', ...(!i && { [side]: value }) }));
  read().workingHours.JRE = structuredClone(day);
  read().nightShifts.JRE = structuredClone(night);
  autosave.changed();
  assert.equal(await autosave.flushAll(), true);
  // Another device saves T0 at the time where both periods meet.
  cloud().workingHours.JRE.additionalReadings = counters('end', '101');
  cloud().nightShifts.JRE.additionalReadings = counters('start', '101');
  advanceVersion(9);
  // This page has read only the stored Night Shift and then enters another meter.
  read().nightShifts.JRE.additionalReadings = counters('start', '101');
  read().workingHours.JRE.rows[0].end[0] = '102';
  autosave.changed();
  assert.equal(await autosave.flushAll(), true);
  assert.equal(cloud().workingHours.JRE.rows[0].end[0], '102');
  assert.equal(cloud().nightShifts.JRE.additionalReadings[0].start, '101');
  assert.equal(cloud().workingHours.JRE.additionalReadings?.[0].end, '101');
});
