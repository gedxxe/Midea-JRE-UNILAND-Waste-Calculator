import {
  test,
  expect,
  testUser,
  mockUser,
  mockTime,
  mockNoTime,
  mockDrafts,
  pageErrors,
  cell,
  modernWorkspace,
  dailyWorkspace,
  checkpointReply,
  tabCopy,
} from './fixtures.js';
import { createDraft, createWorkingHoursDraft, createNightShiftDraft } from '../../engine.js';
import { reportSnapshot } from '../../server/report-data.js';
import { graphRecords } from '../../graph-data.js';
import {
  periodKey,
  workspaceDrafts,
  hasEnteredData,
  samePeriodContent,
  createDraftBackup,
  restoreWorkspace,
} from '../../storage.js';
import { readFile } from 'node:fs/promises';
import { exampleDraft } from '../../examples.js';

const user = testUser('draft-user');
async function setup(page, { workspace = null } = {}) {
  const state = {
    workspace,
    version: workspace ? 1 : 0,
    writes: 0,
    reports: 0,
    offline: false,
    documents: new Map(),
  };
  const refs = () =>
    [...state.documents].map(([key, d]) => ({
      key,
      id: d.id,
      revision: Math.max(1, d.checkpoints.length),
      checkpointRevision: d.checkpoints.length,
    }));
  // Persistence tests advance minutes of time; motion has its own browser suite.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.install();
  await mockTime(page, Date.UTC(2026, 8, 24, 1));
  await mockUser(page, user);
  await page.route('**/api/drafts', (r) => {
    let recordsChanged = false;
    if (r.request().method() === 'POST') {
      state.writes++;
      if (state.offline) return r.abort();
      const body = r.request().postDataJSON();
      if (body.baseVersion !== state.version)
        return r.fulfill({ status: 409, json: { error: 'DRAFT_CONFLICT' } });
      state.workspace = body.workspace;
      state.version++;
      for (const draft of [...(body.periods || []), ...workspaceDrafts(body.workspace)]) {
        const key = periodKey(draft);
        const old = state.documents.get(key);
        if (!key || draft.isExample || (!old && !hasEnteredData(draft))) continue;
        const snapshot = reportSnapshot(draft, { allowPartial: true });
        if (!old || !samePeriodContent(old.snapshot, snapshot)) {
          state.documents.set(key, {
            id: old?.id || '0d8ed4b6-5c2b-4f18-b91e-c051dfca530e',
            snapshot,
            checkpoints: old?.checkpoints || [],
          });
          recordsChanged = true;
        }
      }
    }
    return r.fulfill({
      json: {
        workspace: modernWorkspace(state.workspace),
        version: state.version,
        updated_at: '2026-10-24T01:00:00Z',
        records: refs(),
        recordsChanged,
      },
    });
  });
  await page.route('**/api/reports**', (r) => {
    const params = new URL(r.request().url()).searchParams;
    if (r.request().method() === 'POST') {
      state.reports++;
      const body = r.request().postDataJSON(),
        key = periodKey(body.draft),
        snapshot = reportSnapshot(body.draft, { allowPartial: true });
      const doc = state.documents.get(key) || {
        id: '0d8ed4b6-5c2b-4f18-b91e-c051dfca530e',
        checkpoints: [],
      };
      const previous = doc.checkpoints.at(-1),
        unchanged = previous && samePeriodContent(previous, snapshot);
      if (!unchanged) doc.checkpoints.push(snapshot);
      doc.snapshot = snapshot;
      state.documents.set(key, doc);
      return checkpointReply(
        page,
        r,
        {
          id: doc.id,
          revision: doc.checkpoints.length,
          snapshot,
          unchanged: !!unchanged,
          records: refs(),
        },
        state,
      );
    }
    const docs = [...state.documents.values()];
    if (params.has('id')) {
      const d = docs.find((d) => d.id === params.get('id'));
      const revision = Number(params.get('revision'));
      return r.fulfill({
        json: {
          id: d.id,
          revision: Math.max(1, revision || d.checkpoints.length),
          latestRevision: Math.max(1, d.checkpoints.length),
          checkpointRevision: d.checkpoints.length,
          hasAutosave: true,
          autosaved: !revision,
          snapshot: revision ? d.checkpoints[revision - 1] : d.snapshot,
        },
      });
    }
    return r.fulfill({
      json: {
        hasMore: false,
        reports: docs.map((d) => ({
          id: d.id,
          plant: d.snapshot.draft.plantKey,
          start_date: d.snapshot.draft.startDate,
          end_date: d.snapshot.draft.endDate,
          revision: Math.max(1, d.checkpoints.length),
          autosaved: true,
          complete: d.snapshot.complete,
        })),
      },
    });
  });
  await page.route('**/api/graphs?**', (r) => {
    const p = Object.fromEntries(new URL(r.request().url()).searchParams);
    const rows = [...state.documents.values()]
      .filter(
        (d) =>
          d.snapshot.draft.plantKey === p.plant &&
          (d.snapshot.draft.periodKind || 'daily') === p.kind,
      )
      .map((d) => ({
        id: d.id,
        revision: Math.max(1, d.checkpoints.length),
        start_date: d.snapshot.draft.startDate,
        end_date: d.snapshot.draft.endDate,
        snapshot: d.snapshot,
        autosaved: true,
      }));
    return r.fulfill({ json: { ...p, records: graphRecords(rows, p.plant) } });
  });
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText(
    workspace ? /All changes saved|Autosave is ready/ : 'Autosave is ready.',
  );
  return state;
}
test('partial entries autosave, restore on reload and repeated Save only verifies the same document', async ({
  page,
}) => {
  const state = await setup(page);
  await cell(page).fill('123.');
  await page.clock.runFor(2900);
  expect(state.writes).toBe(0);
  await page.clock.runFor(200);
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.writes).toBe(1);
  expect(state.documents.size).toBe(1);
  await page.clock.runFor(90000);
  expect(state.writes).toBe(1);
  await cell(page).fill('124');
  await page.locator('#save-report').click();
  await page.clock.runFor(4100);
  await expect(page.locator('#toast')).toContainText('saved and verified');
  expect(state.reports).toBe(0);
  await page.reload();
  await expect(cell(page)).toHaveValue('124');
  await page.locator('#save-report').click();
  await page.clock.runFor(4100);
  await expect(page.locator('#toast')).toContainText('saved and verified');
  expect([...state.documents.values()][0].checkpoints).toHaveLength(0);
  await cell(page).fill('125');
  await page.clock.runFor(5100);
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  const doc = [...state.documents.values()][0];
  expect(doc.checkpoints).toHaveLength(0);
  expect(doc.snapshot.draft.rows[0].start[0]).toBe('125');
  await page.locator('#save-report').click();
  await page.clock.runFor(4100);
  await expect(page.locator('#toast')).toContainText('saved and verified');
});
test('partial autosaves populate monitoring and monthly table without a manual checkpoint', async ({
  page,
}) => {
  const state = await setup(page);
  await cell(page).fill('100');
  await cell(page, 0, 'end').fill('110');
  await page.locator('#open-graphs').click();
  await expect(page.locator('#graph-status')).toContainText('saved');
  expect(state.reports).toBe(0);
  expect([...state.documents.values()][0].checkpoints).toHaveLength(0);
  await page.locator('#graph-view-table').click();
  await expect(
    page.locator('#graph-matrix tr[data-metric="r0"] .matrix-value').filter({ hasText: /^10$/ }),
  ).toHaveCount(1);
  await expect(page.locator('#graph-warnings')).toContainText('incomplete');
});
test('another device editing different readings merges without a conflict and keeps the caret', async ({
  page,
}) => {
  const state = await setup(page);
  await cell(page).fill('100');
  await page.clock.runFor(3100);
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  state.workspace = structuredClone(state.workspace);
  state.workspace.drafts.JRE.rows[0].end[0] = '130';
  state.version++;
  const second = cell(page, 1);
  await second.fill('200');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  await expect(cell(page, 0, 'end')).toHaveValue('130');
  await expect(second).toHaveValue('200');
  await expect(second).toBeFocused();
  await page.keyboard.type('5');
  await expect(second).toHaveValue('2005');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('100');
  expect(state.workspace.drafts.JRE.rows[0].end[0]).toBe('130');
  expect(state.workspace.drafts.JRE.rows[1].start[0]).toBe('2005');
  await expect(page.locator('#draft-keep-local')).toBeHidden();
});
test('a date change after another device saved a different reading merges and moves the period', async ({
  page,
}) => {
  // Field report 2026-12-22: on a shared operator account the After-production date could not
  // be changed. The account copy still had undated empty slots that this tab had dated from NTP.
  const initial = dailyWorkspace();
  initial.drafts.JRE.startDate = '2026-09-23';
  initial.drafts.JRE.endDate = '2026-09-24';
  initial.drafts.JRE.rows[0].start[0] = '100';
  const state = await setup(page, { workspace: initial });
  // The other device edits another reading of the same daily period.
  state.workspace = structuredClone(state.workspace);
  state.workspace.drafts.JRE.rows[1].start[0] = '555';
  state.version++;
  const third = cell(page, 2);
  await third.fill('77');
  await page.locator('#reading-mode').selectOption('workingHours');
  await page.locator('#work-date').fill('2026-09-20');
  await page.clock.runFor(1000);
  await expect(page.locator('#save-status')).not.toContainText('Another tab or device');
  await expect(page.locator('#work-date')).toHaveValue('2026-09-20');
  await page.keyboard.press('Control+s');
  await expect.poll(() => state.workspace.workingHours.JRE.startDate).toBe('2026-09-20');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.workspace.drafts.JRE.rows[1].start[0]).toBe('555');
  expect(state.workspace.drafts.JRE.rows[2].start[0]).toBe('77');
});

test('Clear empties shared gas readings in the other recording mode as it does electricity', async ({
  page,
}) => {
  // Field question 2026-12-22: Clear emptied kWh but the gas reading came back.
  const initial = dailyWorkspace();
  initial.drafts.JRE.startDate = '2026-09-23';
  initial.drafts.JRE.endDate = '2026-09-24';
  await setup(page, { workspace: initial });
  const r32 = (side) => page.locator(`[data-gas="R32"] [data-gas-point="${side}"]`);
  await cell(page).fill('100');
  await cell(page, 0, 'end').fill('110');
  await page.locator('[data-gas-enable="R32"]').check();
  await r32('start').fill('587');
  await r32('end').fill('550');
  await page.locator('#reading-mode').selectOption('workingHours');
  await page.clock.runFor(1000);
  await page.locator('[data-gas-enable="R32"]').check();
  const shared = [await r32('start').inputValue(), await r32('end').inputValue()];
  expect(shared.some((value) => ['587', '550'].includes(value))).toBe(true);
  page.once('dialog', (d) => d.accept());
  await page.locator('#clear-plant').click();
  await page.locator('[data-gas-enable="R32"]').check();
  await expect(cell(page)).toHaveValue('');
  await expect(r32('start')).toHaveValue('');
  await expect(r32('end')).toHaveValue('');
  await page.locator('#reading-mode').selectOption('daily');
  await page.clock.runFor(1000);
  const daily = [await r32('start').inputValue(), await r32('end').inputValue()];
  // Only the observation shared with After production is cleared in Daily.
  expect(daily.filter((value) => value === '').length).toBe(
    shared.filter((value) => value !== '').length,
  );
});

test('a date change during a real sync conflict explains why and offers both copies', async ({
  page,
}) => {
  const state = await setup(page);
  await cell(page).fill('111');
  await page.clock.runFor(3100);
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  state.workspace = structuredClone(state.workspace);
  state.workspace.drafts.JRE.rows[0].start[0] = '222';
  state.version++;
  await cell(page).fill('120');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toContainText('Another tab or device');
  const before = await page.locator('#start-date').inputValue();
  await page.locator('#start-date').fill('2026-09-10');
  await page.clock.runFor(1000);
  await expect(page.locator('#toast')).toContainText(
    'Choose which copy to keep before changing the date.',
  );
  await expect(page.locator('#sync-menu')).toHaveAttribute('open', '');
  await expect(page.locator('#draft-keep-local')).toBeVisible();
  await expect(page.locator('#start-date')).toHaveValue(before);
  await expect(cell(page)).toHaveValue('120');
  expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('222');
});

test('newer account draft conflicts preserve both server data and local partial input', async ({
  page,
}) => {
  const state = await setup(page);
  await cell(page).fill('111');
  state.workspace = dailyWorkspace();
  state.workspace.drafts.JRE.rows[0].start[0] = '222';
  state.version = 1;
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toContainText('Another tab or device');
  await page.clock.runFor(120000);
  expect(state.writes).toBe(1);
  expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('222');
  page.on('dialog', (d) => d.accept());
  await page.locator('#sync-menu > summary').click();
  await page.locator('#draft-keep-local').click();
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('111');
});
test('offline departed-period journal survives reload and syncs both old and new partial periods', async ({
  page,
}) => {
  const state = await setup(page);
  state.offline = true;
  await cell(page).fill('555');
  const oldDate = await page.locator('#start-date').inputValue();
  await page.locator('#start-date').fill('2026-09-25');
  await page.locator('#end-date').fill('2026-09-26');
  await expect(page.locator('.entry-column')).not.toHaveAttribute('inert', '');
  await cell(page).fill('666');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toContainText('could not reach your account');
  await page.reload();
  await expect(cell(page)).toHaveValue('666');
  state.offline = false;
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(
    [...state.documents.values()].some(
      (d) => d.snapshot.draft.startDate === oldDate && d.snapshot.draft.rows[0].start[0] === '555',
    ),
  ).toBe(true);
  expect(
    [...state.documents.values()].some(
      (d) =>
        d.snapshot.draft.startDate === '2026-09-25' && d.snapshot.draft.rows[0].start[0] === '666',
    ),
  ).toBe(true);
  expect(state.reports).toBe(0);
});
test('combined readings show a neutral notice and inclusive report dates in days', async ({
  page,
}, info) => {
  await setup(page);
  await page.locator('#load-example').click();
  await page.locator('#start-date').fill('2026-09-18');
  await page.locator('#end-date').fill('2026-09-21');
  // Date changes no longer relabel example readings. Enter the new period's observation.
  await page.locator('.meter-input').first().fill('100');
  await expect(page.locator('#period-note')).toContainText('covers 3 days');
  await expect(page.locator('#period-note')).not.toHaveClass(/warning/);
  await expect(page.locator('#report-preview')).toHaveValue(/18-20 SEPTEMBER 2026 - 3 DAYS/);
  await expect(page.locator('#report-preview')).not.toHaveValue(/72 HOURS|not 24 hours/);
  await page.locator('#period-note').scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('period-notice.png') });
});

test('continuous editing syncs within fifteen seconds and late acknowledgments keep newer input pending', async ({
  page,
}) => {
  const state = await setup(page);
  // Do not add real browser/driver time to the simulated deadline.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 10000));
  const began = await page.evaluate(() => performance.now());
  await cell(page).fill('1');
  for (let i = 2; i <= 8; i++) {
    await page.clock.runFor(2000);
    await cell(page).fill(String(i));
  }
  expect((await page.evaluate(() => performance.now())) - began).toBe(14000);
  expect(state.writes).toBe(0);
  await page.clock.runFor(1100);
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.writes).toBe(1);
  await page.clock.resume();
  let release,
    started = false;
  await page.route(
    '**/api/drafts',
    async (r) => {
      if (r.request().method() !== 'POST') return r.fallback();
      const body = r.request().postDataJSON();
      started = true;
      await new Promise((resolve) => {
        release = resolve;
      });
      state.workspace = body.workspace;
      state.version++;
      await r.fulfill({ json: { version: state.version, updated_at: '2026-10-24T01:00:00Z' } });
    },
    { times: 1 },
  );
  await cell(page).fill('9');
  await page.keyboard.press('Control+s');
  await expect.poll(() => started).toBe(true);
  await cell(page).fill('10');
  release();
  await expect(page.locator('#save-status')).toContainText('Sync pending');
  await page.clock.runFor(5100);
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('10');
});
test('damaged local journal is not overwritten or sent automatically', async ({ page }) => {
  const state = await setup(page);
  const broken = JSON.stringify({
    ...dailyWorkspace(),
    tabRecovery: { version: 0, pending: true, pendingPeriods: { broken: true } },
  });
  await page.evaluate(
    ({ id, broken }) => sessionStorage.setItem('midea_energy_draft_v4_' + id, broken),
    { id: user.id, broken },
  );
  await page.reload();
  await expect(page.locator('#save-status')).toContainText('recovery copy is damaged');
  await page.clock.runFor(30000);
  expect(state.writes).toBe(0);
  expect(
    await page.evaluate((id) => sessionStorage.getItem('midea_energy_draft_v4_' + id), user.id),
  ).toBe(broken);
  await page.locator('#sync-menu > summary').click();
  await expect(page.locator('#draft-keep-local')).toBeHidden();
  page.once('dialog', (d) => d.accept());
  await page.locator('#draft-load-cloud').click();
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
});

test('reverting to an old saved value keeps a newer-device conflict and recovery pending until resolved', async ({
  page,
}) => {
  const state = await setup(page);
  await cell(page).fill('111');
  await page.clock.runFor(3100);
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  state.workspace = structuredClone(state.workspace);
  state.workspace.drafts.JRE.rows[0].start[0] = '222';
  state.version++;
  await cell(page).fill('120');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toContainText('Another tab or device');
  await cell(page).fill('111');
  await expect(page.locator('#save-status')).toContainText('Another tab or device');
  const recovery = await tabCopy(page);
  expect(recovery.tabRecovery.pending).toBe(true);
  expect(recovery.drafts.JRE.rows[0].start[0]).toBe('111');
  const writes = state.writes;
  await page.clock.runFor(120000);
  expect(state.writes).toBe(writes);
  expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('222');
  await page.reload();
  await expect(cell(page)).toHaveValue('111');
  await expect(page.locator('#save-status')).toContainText('Another tab or device');
  await page.locator('#sync-menu > summary').click();
  await expect(page.locator('#draft-load-cloud')).toBeVisible();
  await expect(page.locator('#draft-keep-local')).toBeVisible();
  for (const language of ['zh-CN', 'id', 'en'])
    await page.locator('#language-select').selectOption(language);
  await expect(page.locator('#save-status')).toContainText('Another tab or device');
  page.once('dialog', (d) => d.accept());
  await page.locator('#draft-load-cloud').click();
  await expect(cell(page)).toHaveValue('222');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.writes).toBe(writes);
});

// draft recovery
{
  const user = testUser('recovery-user');
  const workspace = () => ({
    version: 4,
    drafts: { JRE: exampleDraft('JRE'), UNILAND: exampleDraft('UNILAND') },
    reportLinks: {},
  });
  const file = (raw) => ({
    name: 'draft.json',
    mimeType: 'application/json',
    buffer: Buffer.from(raw),
  });
  async function setup(page, initial = workspace()) {
    const errors = pageErrors(page);
    const state = {
      workspace: initial,
      version: 1,
      writes: 0,
      reports: 0,
      offline: false,
      updated_at: '2026-10-13T01:23:45.000Z',
    };
    await page.clock.install({ time: new Date('2026-10-13T02:00:00Z') });
    await mockUser(page, user);
    await mockNoTime(page);
    await page.route('**/api/drafts', (r) => {
      if (r.request().method() === 'POST') {
        state.writes++;
        if (state.offline) return r.abort();
        const body = r.request().postDataJSON();
        if (body.baseVersion !== state.version)
          return r.fulfill({ status: 409, json: { error: 'DRAFT_CONFLICT' } });
        state.workspace = body.workspace;
        state.version++;
        state.updated_at = '2026-10-13T02:34:56.000Z';
      }
      return r.fulfill({
        json: {
          workspace: modernWorkspace(state.workspace),
          version: state.version,
          updated_at: state.updated_at,
        },
      });
    });
    await page.route('**/api/reports', (r) => {
      state.reports++;
      return r.fulfill({ json: {} });
    });
    await page.goto('/');
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
    return { state, errors };
  }

  test('account save timestamps are server-confirmed and stay unchanged on failed sync', async ({
    page,
  }, info) => {
    const { state, errors } = await setup(page);
    await expect(page.locator('#draft-storage-status')).toContainText('08:23:45');
    await cell(page).fill('100001');
    await expect(page.locator('#save-status')).toContainText('Sync pending');
    await expect(page.locator('#draft-storage-status')).toContainText('Tab copy:');
    await expect(page.locator('#draft-storage-status')).toContainText('08:23:45');
    state.offline = true;
    await page.keyboard.press('Control+s');
    await expect(page.locator('#save-status')).toContainText('could not reach your account');
    await expect(page.locator('#draft-storage-status')).toContainText('08:23:45');
    state.offline = false;
    await page.locator('#sync-menu > summary').click();
    await page.locator('#draft-retry').click();
    await expect(page.locator('#draft-storage-status')).toContainText('09:34:56');
    for (const language of ['zh-CN', 'id', 'en'])
      await page.locator('#language-select').selectOption(language);
    await page.locator('#sync-menu > summary').click();
    await page.locator('#draft-storage-status').scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('draft-status.png') });
    expect(errors).toEqual([]);
  });

  test('a date change says why it stops when another device added undated readings', async ({
    page,
  }) => {
    const undated = workspace();
    undated.drafts.JRE = createDraft('JRE');
    const { state, errors } = await setup(page, undated);
    await expect(page.locator('#start-date')).toHaveValue('');
    state.workspace = structuredClone(undated);
    state.workspace.drafts.JRE.rows[0].start[0] = '10007';
    state.version = 9;
    await page.locator('#start-date').fill('2026-10-05');
    await page.locator('#end-date').fill('2026-10-06');
    await page.locator('#end-date').press('Tab');
    await page.clock.runFor(2000);
    await expect(page.locator('#toast')).toContainText('Readings from another device were added');
    await expect(cell(page)).toHaveValue('10007');
    await expect(page.locator('#end-date')).toHaveValue('');
    expect(errors).toEqual([]);
  });

  test('a refused save is not shown as a lost connection and keeps the readings', async ({
    page,
  }) => {
    const { state, errors } = await setup(page);
    let answer = [400, 'INVALID_DRAFT'];
    await page.route('**/api/drafts', (r) =>
      answer && r.request().method() === 'POST'
        ? r.fulfill({ status: answer[0], json: { error: answer[1] } })
        : r.fallback(),
    );
    await cell(page).fill('100001');
    await page.keyboard.press('Control+s');
    const text = page.locator('#save-status');
    await expect(text).toContainText('did not accept these readings');
    await expect(page.locator('#sync-pill-text')).toHaveText('Not saved');
    await page.locator('#language-select').selectOption('id');
    await expect(text).toContainText('Akun belum menerima');
    await page.locator('#language-select').selectOption('zh-CN');
    await expect(text).toContainText('账户未接受');
    await page.locator('#language-select').selectOption('en');
    // An outage of the server is not a refusal.
    answer = [503, 'SERVICE_UNAVAILABLE'];
    await page.locator('#sync-menu > summary').click();
    await page.locator('#draft-retry').click();
    await expect(text).toContainText('could not reach your account');
    await expect(page.locator('#sync-pill-text')).toHaveText('Offline');
    answer = null;
    await page.locator('#draft-retry').click();
    await expect(text).toHaveText('All changes saved to your account.');
    await expect(cell(page)).toHaveValue('100001');
    expect(JSON.stringify(state.workspace)).toContain('100001');
    expect(errors).toEqual([]);
  });

  test('backup round trip restores both factories and partial gas/water, with workspace Undo and no report writes', async ({
    page,
  }) => {
    const { state, errors } = await setup(page);
    await page.locator('#water-start').fill('100,25');
    await page.locator('[data-gas-enable="R32"]').check();
    await page.locator('[data-gas="R32"] [data-gas-point="start"]').fill('1000');
    await expect(page.locator('[data-gas="R32"] [data-gas-temperature]')).toHaveCount(0);
    await page.locator('#sync-menu > summary').click();
    await page.locator('.draft-backup-tools summary').click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#download-draft-backup').click(),
    ]);
    const raw = await readFile(await download.path(), 'utf8');
    const parsed = JSON.parse(raw);
    expect(parsed.workspace.drafts.JRE.water).toEqual({ start: '100,25', end: '' });
    expect(parsed.workspace.drafts.JRE.gas.entries[3].start).toEqual({
      reading: '1000',
      temperature: '',
      unit: 'kg',
    });
    expect(parsed.workspace.drafts.JRE.gas.entries[3].end).toEqual({
      reading: '',
      temperature: '',
      unit: 'kg',
    });
    expect(parsed.workspace.reportLinks).toBeUndefined();
    await cell(page).fill('999');
    await page.locator('[data-plant="UNILAND"]').click();
    await cell(page).fill('888');
    page.once('dialog', (d) => d.accept());
    await page.locator('#draft-backup-file').setInputFiles(file(raw));
    await expect(cell(page)).toHaveValue(parsed.workspace.drafts.UNILAND.rows[0].start[0]);
    await page.locator('[data-plant="JRE"]').click();
    await expect(page.locator('#water-start')).toHaveValue('100,25');
    await expect(page.locator('[data-gas="R32"] [data-gas-point="start"]')).toHaveValue('1000');
    await expect(page.locator('[data-gas="R32"] [data-gas-unit="start"]')).toHaveValue('kg');
    await expect(page.locator('[data-gas="R32"] [data-gas-temperature]')).toHaveCount(0);
    await expect(page.locator('#copy-report')).toBeDisabled();
    await page.locator('#undo-change').click();
    await expect(cell(page)).toHaveValue('888');
    await page.locator('[data-plant="JRE"]').click();
    await expect(cell(page)).toHaveValue('999');
    await page.keyboard.press('Control+s');
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
    expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('999');
    expect(state.reports).toBe(0);
    expect(errors).toEqual([]);
  });

  test('invalid, oversized, foreign-account and cancelled restore leave the draft intact', async ({
    page,
  }) => {
    const { errors } = await setup(page);
    const before = await cell(page).inputValue();
    const foreign = createDraftBackup(workspace(), '0d8ed4b6-5c2b-4f18-b91e-c051dfca530e');
    for (const raw of ['{', ' '.repeat(2 * 1024 * 1024 + 1), foreign]) {
      await page.locator('#draft-backup-file').setInputFiles(file(raw));
      await expect(page.locator('#toast')).toBeVisible();
      await expect(cell(page)).toHaveValue(before);
    }
    const data = workspace();
    data.drafts.JRE.rows[0].start[0] = '777';
    page.once('dialog', (d) => d.dismiss());
    await page.locator('#draft-backup-file').setInputFiles(file(createDraftBackup(data, user.id)));
    await expect(cell(page)).toHaveValue(before);
    expect(errors).toEqual([]);
  });

  test('edits during asynchronous file reading cancel restore instead of replacing new input', async ({
    page,
  }) => {
    await setup(page);
    const raw = createDraftBackup(workspace(), user.id);
    await page.evaluate((raw) => {
      File.prototype.text = () =>
        new Promise((resolve) => {
          window.finishBackup = () => resolve(raw);
        });
    }, raw);
    await page.locator('#draft-backup-file').setInputFiles(file(raw));
    await cell(page).fill('777');
    await page.evaluate(() => window.finishBackup());
    await expect(page.locator('#toast')).toContainText('Entries changed');
    await expect(cell(page)).toHaveValue('777');
  });

  test('a different login invalidates a pending backup read and clears save timestamps', async ({
    page,
  }) => {
    await setup(page);
    const raw = createDraftBackup(workspace(), user.id);
    await page.evaluate((raw) => {
      File.prototype.text = () =>
        new Promise((resolve) => {
          window.finishBackup = () => resolve(raw);
        });
    }, raw);
    await page.locator('#draft-backup-file').setInputFiles(file(raw));
    await mockUser(page, null);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.locator('#report-workspace')).toBeHidden();
    await page.evaluate(() => window.finishBackup());
    await expect(page.locator('#draft-storage-status')).toHaveText('');
    await expect(page.locator('#toast')).toBeHidden();
  });

  test('tab-storage failure is distinguished from a confirmed account save', async ({ page }) => {
    const { state } = await setup(page);
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException('Synthetic quota limit', 'QuotaExceededError');
      };
    });
    state.offline = true;
    await cell(page).fill('12345');
    await Promise.all([
      page.waitForEvent('requestfailed', {
        predicate: (request) =>
          new URL(request.url()).pathname === '/api/drafts' && request.method() === 'POST',
      }),
      page.keyboard.press('Control+s'),
    ]);
    await expect(page.locator('#save-status')).toContainText('Could not save a local copy');
    await expect(page.locator('#draft-storage-status')).toContainText(
      'Tab copy could not be updated',
    );
    await expect(page.locator('#draft-storage-status')).toContainText('08:23:45');
    state.offline = false;
    await page.locator('#sync-menu > summary').click();
    await page.locator('#draft-retry').click();
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
    await expect(page.locator('#draft-storage-status')).toContainText(
      'Tab copy could not be updated',
    );
    await expect(page.locator('#draft-storage-status')).toContainText('09:34:56');
  });

  test('check notes focus exact R32 kg or legacy temperature, refill and Water fields without changing report bytes', async ({
    page,
  }) => {
    const { errors } = await setup(page);
    for (const plant of ['JRE', 'UNILAND']) {
      await page.locator(`[data-plant="${plant}"]`).click();
      await page.locator('[data-gas-enable="R32"]').check();
      await page.locator('[data-gas="R32"] [data-gas-point="start"]').fill('1000');
      const gas = page.locator('[data-gas="R32"]');
      if (plant === 'UNILAND') await gas.locator('[data-gas-temperature="start"]').fill('99');
      else await expect(gas.locator('[data-gas-temperature]')).toHaveCount(0);
      await page.locator('#water-start').fill('100');
      await page.locator('#check-data').click();
      const problem =
        plant === 'UNILAND' ? 'start. Enter R32 temperature' : 'end. Enter the raw gas reading';
      await page.locator('#validation-list button').filter({ hasText: problem }).click();
      if (plant === 'UNILAND') {
        await expect(gas.locator('[data-gas-temperature="start"]')).toBeFocused();
        await gas.locator('[data-gas-temperature="start"]').fill('33.5');
      } else {
        await expect(gas.locator('[data-gas-point="end"]')).toBeFocused();
        await gas.locator('[data-gas-point="end"]').fill('900');
        await expect(page.locator('#validation-list')).not.toContainText('Enter R32 temperature');
      }
      await page.locator('[data-add-refill="R32"]').click();
      await page.locator('#validation-list button').filter({ hasText: 'before0.' }).click();
      await expect(page.locator('[data-gas="R32"] [data-gas-point="before0"]')).toBeFocused();
      await page
        .locator('#validation-list button')
        .filter({ hasText: 'Water: enter both' })
        .click();
      await expect(page.locator('#water-end')).toBeFocused();
      const report = await page.locator('#report-preview').inputValue();
      for (const language of ['zh-CN', 'id', 'en']) {
        await page.locator('#language-select').selectOption(language);
        await expect(page.locator('#report-preview')).toHaveValue(report);
      }
    }
    expect(errors).toEqual([]);
  });
}

const id = 'b89c2b90-bbee-4a90-bd68-a0e9fc761352';

async function browserRecoverySetup(page, context) {
  const user = testUser('recovery-test');
  const workspace = modernWorkspace({
    version: 4,
    drafts: {
      JRE: createDraft('JRE', '2026-11-03', '2026-11-04'),
      UNILAND: createDraft('UNILAND', '2026-11-03', '2026-11-04'),
    },
    workingHours: Object.fromEntries(
      ['JRE', 'UNILAND'].map((p) => [p, createWorkingHoursDraft(p, '2026-11-03')]),
    ),
    nightShifts: Object.fromEntries(
      ['JRE', 'UNILAND'].map((p) => [p, createNightShiftDraft(p, '2026-11-03')]),
    ),
  });
  for (const collection of ['drafts', 'workingHours', 'nightShifts'])
    for (const draft of Object.values(workspace[collection])) draft.rows[0].start[0] = '100';
  const state = { workspace, version: 1, offline: false, expire: false, user, writes: 0 };
  await page.unroute('**/api/drafts');
  await page.unroute('**/api/drafts?**');
  await mockNoTime(context);
  await mockUser(context, () => state.user);
  await context.route(/\/api\/drafts(?:\?|$)/, (r) => {
    const key = new URL(r.request().url()).searchParams.get('period');
    if (state.offline) return r.abort();
    if (r.request().method() === 'POST') {
      if (state.expire) {
        state.user = null;
        return r.fulfill({ status: 401, json: { error: 'LOGIN_REQUIRED' } });
      }
      const body = r.request().postDataJSON();
      expect(r.request().headers()['x-meter-user']).toBe(id);
      if (body.baseVersion !== state.version)
        return r.fulfill({ status: 409, json: { error: 'DRAFT_CONFLICT' } });
      state.workspace = body.workspace;
      state.version++;
      state.writes++;
    }
    if (key) return r.fulfill({ json: { key, draft: null, version: 0 } });
    return r.fulfill({
      json: {
        workspace: state.workspace,
        version: state.version,
        updated_at: '2026-11-03T01:00:00Z',
        records: [],
      },
    });
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/app');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  return state;
}

test('closing an offline tab retains partial electricity, kg stock and Water without pressing Save', async ({
  page,
  context,
}) => {
  const state = await browserRecoverySetup(page, context);
  state.offline = true;
  await page.locator('.meter-input[data-row="0"][data-side="end"]').first().fill('130.');
  await page.locator('#additional-0-start').fill('1,25');
  await page.locator('[data-gas-enable="R32"]').check();
  await page.locator('[data-gas="R32"] [data-gas-point="start"]').fill('999.123456');
  await page.locator('#water-start').fill('100,25');
  await page.close();
  expect(state.writes).toBe(0);
  state.offline = false;
  const resumed = await context.newPage();
  await resumed.emulateMedia({ reducedMotion: 'reduce' });
  await resumed.goto('/app');
  await expect(resumed.locator('.meter-input[data-row="0"][data-side="end"]').first()).toHaveValue(
    '130.',
  );
  await expect(resumed.locator('#additional-0-start')).toHaveValue('1,25');
  await expect(resumed.locator('#water-start')).toHaveValue('100,25');
  await expect(resumed.locator('[data-gas="R32"] [data-gas-point="start"]')).toHaveValue(
    '999.123456',
  );
  await expect(resumed.locator('[data-gas="R32"] [data-gas-temperature]')).toHaveCount(0);
  await expect
    .poll(() => state.workspace.drafts.JRE.rows[0].end[0], { timeout: 12000 })
    .toBe('130.');
  await expect(resumed.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.workspace.drafts.JRE.gas.entries[3].start.unit).toBe('kg');
  await resumed.close();
});

test('incomplete readings autosave for both factories and every mode without manual Save', async ({
  page,
  context,
}) => {
  test.setTimeout(90000); // Six workflows retain their own 12-second autosave deadline.
  const state = await browserRecoverySetup(page, context);
  for (const plant of ['JRE', 'UNILAND']) {
    await page.locator(`[data-plant="${plant}"]`).click();
    for (const [mode, collection] of [
      ['daily', 'drafts'],
      ['workingHours', 'workingHours'],
      ['nightShift', 'nightShifts'],
    ]) {
      await page.locator('#reading-mode').selectOption(mode);
      const cell = page.locator('.meter-input[data-row="0"][data-side="end"]').first();
      const value = String(130 + state.writes);
      await cell.fill(value);
      await expect
        .poll(() => state.workspace[collection][plant].rows[0].end[0], { timeout: 12000 })
        .toBe(value);
      await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
      expect(periodKey(state.workspace[collection][plant])).not.toBeNull();
      expect(state.workspace[collection][plant].rows[1].end[0]).toBe('');
    }
  }
  expect(state.writes).toBeGreaterThanOrEqual(6);
});

test('session expiry keeps pending input before hiding the workspace and recovers it after login', async ({
  page,
  context,
}) => {
  const state = await browserRecoverySetup(page, context);
  const actor = state.user;
  state.expire = true;
  await page.locator('.meter-input[data-row="0"][data-side="end"]').first().fill('177.25');
  await expect(page.locator('#report-workspace')).toBeHidden({ timeout: 12000 });
  const copies = await page.evaluate(
    (id) =>
      Object.keys(localStorage)
        .filter((k) => k.startsWith('midea_energy_draft_v4_pending_' + id + '_'))
        .map((k) => JSON.parse(localStorage.getItem(k))),
    id,
  );
  expect(copies.some((copy) => copy.drafts.JRE.rows[0].end[0] === '177.25')).toBe(true);
  state.expire = false;
  state.user = actor;
  await page.reload();
  await expect(page.locator('.meter-input[data-row="0"][data-side="end"]').first()).toHaveValue(
    '177.25',
  );
  await expect
    .poll(() => state.workspace.drafts.JRE.rows[0].end[0], { timeout: 12000 })
    .toBe('177.25');
});

test('conflicting browser copies require selection and another owner remains private', async ({
  page,
  context,
}) => {
  const state = await browserRecoverySetup(page, context);
  await page.evaluate((id) => {
    const key = 'midea_energy_draft_v4_' + id;
    const original = JSON.parse(sessionStorage.getItem(key));
    for (const [suffix, value, owner, hour] of [
      ['one', '150', id, 3],
      ['two', '160', id, 4],
      ['foreign', '999', 'eb90c39b-1801-4aa4-98f7-bcb591e68c68', 5],
    ]) {
      const copy = structuredClone(original);
      copy.drafts.JRE.rows[0].end[0] = value;
      copy.tabRecovery.owner = owner;
      copy.tabRecovery.pending = true;
      copy.tabRecovery.localAt = `2026-11-03T0${hour}:00:00Z`;
      localStorage.setItem(
        'midea_energy_draft_v4_pending_' + owner + '_' + suffix,
        JSON.stringify(copy),
      );
    }
    sessionStorage.removeItem(key);
  }, id);
  await page.reload();
  await page.locator('#sync-menu > summary').click();
  const choices = page.locator('#draft-browser-recoveries');
  await expect(choices).toBeVisible();
  await expect(choices.locator('button')).toHaveCount(2);
  await expect(page.locator('.meter-input[data-row="0"][data-side="end"]').first()).toHaveValue('');
  await expect(page.locator('#save-status')).toContainText('need review');
  page.once('dialog', (dialog) => dialog.accept());
  await choices.getByRole('button', { name: /10:00:00 WIB/ }).click();
  await expect(page.locator('.meter-input[data-row="0"][data-side="end"]').first()).toHaveValue(
    '150',
  );
  await expect
    .poll(() => state.workspace.drafts.JRE.rows[0].end[0], { timeout: 12000 })
    .toBe('150');
  await expect(choices.locator('button')).toHaveCount(1);
  const retained = await page.evaluate(
    (id) =>
      JSON.parse(localStorage.getItem('midea_energy_draft_v4_pending_' + id + '_two')).drafts.JRE
        .rows[0].end[0],
    id,
  );
  expect(retained).toBe('160');
});
test('editing End then Start journals the original period, without an intermediate combined document', async ({
  page,
}) => {
  await page.clock.install();
  const state = {
    version: 1,
    workspace: dailyWorkspace(createDraft('JRE', '2026-10-03', '2026-10-04')),
  };
  state.workspace.drafts.JRE.rows[0].start[0] = '100';
  state.workspace.drafts.JRE.rows[0].end[0] = '110';
  const writes = [];
  await mockUser(page, testUser('period-test'));
  await mockNoTime(page);
  await mockDrafts(page, state, { onSave: (body) => writes.push(body) });
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  await page.locator('#end-date').fill('2026-10-05');
  await page.locator('#start-date').fill('2026-10-04');
  await expect(
    page.locator('input.meter-input[data-row="0"][data-side="start"]').first(),
  ).toHaveValue('110');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(writes).toHaveLength(1);
  expect(writes[0].periods.map((p) => [p.startDate, p.endDate])).toEqual([
    ['2026-10-03', '2026-10-04'],
  ]);
  expect(writes[0].periods[0].rows[0].end[0]).toBe('110');
  expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('110');
  expect(state.workspace.drafts.JRE.rows[0].end[0]).toBe('');
  // A pending valid range must not replace a newer, unfinished date edit.
  await page.locator('#end-date').fill('2026-10-08');
  await page.locator('#start-date').fill('2026-10-09');
  await page.clock.runFor(600);
  await expect(page.locator('#start-date')).toHaveValue('2026-10-09');
  await expect(page.locator('#end-date')).toHaveValue('2026-10-08');
});

test('Save recreates a deleted active draft and verifies it without a checkpoint', async ({
  page,
}) => {
  const state = {
    version: 1,
    workspace: dailyWorkspace(createDraft('JRE', '2026-10-03', '2026-10-04')),
  };
  state.workspace.drafts.JRE.rows[0].start[0] = '100';
  const writes = [];
  let reports = 0;
  await mockUser(page, testUser('period-test'));
  await mockNoTime(page);
  await mockDrafts(page, state, { onSave: (body) => writes.push(body) });
  await page.route('**/api/reports', (r) => {
    reports++;
    expect(state.workspace).not.toBeNull();
    return checkpointReply(
      page,
      r,
      { id: '0d8ed4b6-5c2b-4f18-b91e-c051dfca530e', revision: 1 },
      state,
    );
  });
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  page.once('dialog', (d) => d.accept());
  await page.locator('#forget-draft').click();
  await expect.poll(() => state.workspace).toBeNull();
  await page.locator('#save-report').click();
  await expect(page.locator('#toast')).toContainText('saved and verified');
  expect(reports).toBe(0);
  expect(writes.some((w) => w.workspace === null)).toBe(true);
  expect(writes.at(-1).workspace.drafts.JRE.rows[0].start[0]).toBe('100');
});

for (const conflict of [true, false])
  test(
    'reloading a pending period journal ' +
      (conflict ? 'detects a newer archived correction' : 'accepts an identical lost response') +
      ' before advancing its token',
    async ({ page }) => {
      await page.clock.install();
      const workspace = restoreWorkspace(
        JSON.stringify(dailyWorkspace(createDraft('JRE', '2026-10-03', '2026-10-04'))),
      );
      workspace.drafts.JRE.rows[0].start[0] = '100';
      const archived = createDraft('JRE', '2026-10-01', '2026-10-02');
      archived.rows[0].start[0] = '500';
      const writes = [];
      let archiveValue = conflict ? '700' : '500',
        overwrites = 0;
      await page.addInitScript(
        ({ workspace, archived, id }) =>
          sessionStorage.setItem(
            'midea_energy_draft_v4_' + id,
            JSON.stringify({
              ...workspace,
              tabRecovery: { version: 1, pending: true, pendingPeriods: [archived] },
            }),
          ),
        { workspace, archived, id },
      );
      await mockUser(page, testUser('period-test'));
      await mockNoTime(page);
      await page.route('**/api/drafts', (r) => {
        if (r.request().method() === 'POST') {
          const body = r.request().postDataJSON();
          writes.push(body);
          if (body.baseVersion !== 3) {
            if (conflict) return r.fulfill({ status: 409, json: { error: 'DRAFT_CONFLICT' } });
            return r.fulfill({ json: { version: 3, unchanged: true, recordsChanged: false } });
          }
          overwrites++;
          archiveValue = body.periods[0].rows[0].start[0];
        }
        return r.fulfill({ json: { workspace, version: 3 } });
      });
      await page.goto('/');
      await expect(page.locator('#save-status')).toContainText('Sync pending');
      await page.keyboard.press('Control+s');
      await expect(page.locator('#save-status')).toContainText(
        conflict ? 'Another tab or device' : 'All changes saved',
      );
      expect(writes).toHaveLength(1);
      expect(writes[0].baseVersion).toBe(1);
      expect(overwrites).toBe(0);
      expect(archiveValue).toBe(conflict ? '700' : '500');
      const queued = await page.evaluate(
        (id) =>
          JSON.parse(sessionStorage.getItem('midea_energy_draft_v4_' + id)).tabRecovery
            .pendingPeriods,
        id,
      );
      expect(queued).toHaveLength(conflict ? 1 : 0);
    },
  );

test('revisiting a populated date loads stored readings before autosave and preserves edits during loading', async ({
  page,
}) => {
  const state = {
    version: 1,
    workspace: dailyWorkspace(createDraft('JRE', '2026-10-27', '2026-10-28')),
  };
  let release;
  state.workspace.drafts.JRE.rows[0].start[0] = '10';
  state.workspace.drafts.JRE.rows[0].end[0] = '20';
  const stored = createDraft('JRE', '2026-10-29', '2026-10-30');
  stored.rows[0].start[0] = '100';
  stored.rows[0].end[0] = '125';
  const writes = [];
  await mockUser(page, testUser('navigation-test'));
  await mockNoTime(page);
  await mockDrafts(page, state, { onSave: (body) => writes.push(body) });
  await page.route('**/api/drafts?**', async (r) => {
    const key = new URL(r.request().url()).searchParams.get('period');
    await new Promise((resolve) => {
      release = resolve;
    });
    return r.fulfill({ json: { key, draft: stored, version: 8 } });
  });
  await page.goto('/');
  await expect(page.locator('#save-status')).toContainText('All changes saved');
  await page.locator('#start-date').fill('2026-10-29');
  await page.locator('#end-date').fill('2026-10-30');
  await page.keyboard.press('Control+s');
  await expect.poll(() => !!release).toBe(true);
  await expect(page.locator('#report-workspace')).toHaveAttribute('inert', '');
  release();
  await expect(
    page.locator('input.meter-input[data-row="0"][data-side="start"]').first(),
  ).toHaveValue('100');
  await expect(
    page.locator('input.meter-input[data-row="0"][data-side="end"]').first(),
  ).toHaveValue('125');
  await expect(page.locator('#report-workspace')).not.toHaveAttribute('inert', '');
  await page.locator('input.meter-input[data-row="1"][data-side="end"]').first().fill('5');
  await expect.poll(() => writes.at(-1)?.workspace?.drafts?.JRE?.rows[0].start[0]).toBe('100');
  expect(writes.at(-1).workspace.drafts.JRE.rows[0].start[0]).toBe('100');
  expect(writes.at(-1).periodVersions['JRE:daily:2026-10-29:2026-10-30']).toBe(8);
  await expect(page.locator('#save-draft')).toHaveCount(0);
});

test('opening a record with blank cells keeps the same readings of the shift', async ({ page }) => {
  const initial = dailyWorkspace(createDraft('JRE', '2026-10-01', '2026-10-02'));
  const shift = createWorkingHoursDraft('JRE', '2026-10-06');
  shift.rows[0].start[0] = '110';
  initial.workingHours.JRE = shift;
  const state = await setup(page, { workspace: initial });
  const record = createDraft('JRE', '2026-10-05', '2026-10-06');
  record.rows[0].start[0] = '100';
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  state.documents.clear();
  state.documents.set(periodKey(record), {
    id: '0d8ed4b6-5c2b-4f18-b91e-c051dfca530e',
    snapshot: reportSnapshot(record, { allowPartial: true }),
    checkpoints: [],
  });
  await page.locator('#open-history').click();
  await page.locator('#history-list button').first().click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#use-history').click();
  await expect(cell(page)).toHaveValue('100');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.workspace.workingHours.JRE.rows[0].start[0]).toBe('110');
  await expect(cell(page, 0, 'end')).toHaveValue('110');
});

test('readings typed without a date are kept when a stored period is chosen', async ({ page }) => {
  const state = await setup(page, { workspace: dailyWorkspace() });
  const stored = createDraft('JRE', '2026-10-05', '2026-10-06');
  stored.rows[0].start[0] = '100';
  await page.route('**/api/drafts?**', (route) => {
    const key = new URL(route.request().url()).searchParams.get('period');
    const known = key === periodKey(stored);
    return route.fulfill({ json: { key, draft: known ? stored : null, version: known ? 3 : 0 } });
  });
  await page.locator('#start-date').fill('');
  await page.locator('#end-date').fill('');
  await cell(page, 1).fill('777');
  await page.locator('#start-date').fill('2026-10-05');
  await page.locator('#end-date').fill('2026-10-06');
  await expect(cell(page)).toHaveValue('100');
  await expect(cell(page, 1)).toHaveValue('777');
  await savedInAccount(page);
  expect(state.workspace.drafts.JRE.rows[1].start[0]).toBe('777');
  // The page keeps an entered value that differs, and says why the date did not change.
  await page.locator('#start-date').fill('');
  await page.locator('#end-date').fill('');
  await cell(page).fill('101');
  await page.locator('#start-date').fill('2026-10-05');
  await page.locator('#end-date').fill('2026-10-06');
  await expect(page.locator('#toast')).toContainText('already has other stored readings');
  await expect(cell(page)).toHaveValue('101');
  await expect(page.locator('#start-date')).toHaveValue('2026-10-05');
  await expect(page.locator('#end-date')).toHaveValue('');
});

test('leaving the page at once still sends a shift that was not read from the account', async ({
  page,
}) => {
  const state = await setup(page, {
    workspace: dailyWorkspace(createDraft('JRE', '2026-10-05', '2026-10-06')),
  });
  await savedInAccount(page);
  await page.locator('#reading-mode').selectOption('workingHours');
  await cell(page).fill('4321');
  const writes = state.writes;
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect.poll(() => state.writes).toBe(writes + 1);
  expect(state.workspace.workingHours.JRE.rows[0].start[0]).toBe('4321');
});

test('Undo stays after a date change that first merges the stored copy of the left period', async ({
  page,
}) => {
  const state = await setup(page, {
    workspace: dailyWorkspace(createDraft('JRE', '2026-10-05', '2026-10-06')),
  });
  const stored = createWorkingHoursDraft('JRE', '2026-10-05');
  stored.rows[1].start[0] = '200';
  await page.route('**/api/drafts?**', (route) => {
    const key = new URL(route.request().url()).searchParams.get('period');
    const known = key === periodKey(stored);
    return route.fulfill({ json: { key, draft: known ? stored : null, version: known ? 3 : 0 } });
  });
  await savedInAccount(page);
  await page.locator('#reading-mode').selectOption('workingHours');
  await cell(page).fill('100');
  await page.locator('#work-date').fill('2026-10-07');
  await expect(cell(page)).toHaveValue('');
  await expect(page.locator('#report-workspace')).not.toHaveAttribute('inert', '');
  await page.locator('#undo-change').click();
  await expect(page.locator('#work-date')).toHaveValue('2026-10-05');
  await expect(cell(page)).toHaveValue('100');
  await expect(cell(page, 1)).toHaveValue('200');
  await savedInAccount(page);
  expect(state.workspace.workingHours.JRE.rows[1].start[0]).toBe('200');
});

const savedInAccount = async (page) => {
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
};
const undoWorkspaceStart = () => {
  const initial = dailyWorkspace(
    createDraft('JRE', '2026-10-01', '2026-10-02'),
    createDraft('UNILAND', '2026-10-01', '2026-10-02'),
  );
  initial.drafts.JRE.rows[0].start[0] = '100';
  initial.drafts.JRE.rows[0].end[0] = '110';
  return initial;
};

test('Undo takes back only its action and keeps readings typed later in both factories', async ({
  page,
}) => {
  const state = await setup(page, { workspace: undoWorkspaceStart() });
  await page.locator('#clear-plant').click();
  await expect(cell(page)).toHaveValue('');
  await page.locator('[data-plant="UNILAND"]').click();
  await cell(page).fill('500');
  await cell(page, 1).fill('600');
  await savedInAccount(page);
  expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('');
  await page.locator('#undo-change').click();
  await expect(cell(page)).toHaveValue('100');
  await expect(cell(page, 0, 'end')).toHaveValue('110');
  await expect(page.locator('#undo-change')).toBeHidden();
  await page.locator('[data-plant="UNILAND"]').click();
  await expect(cell(page)).toHaveValue('500');
  await expect(cell(page, 1)).toHaveValue('600');
  await savedInAccount(page);
  expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('100');
  expect(state.workspace.drafts.UNILAND.rows[0].start[0]).toBe('500');
  expect(state.workspace.drafts.UNILAND.rows[1].start[0]).toBe('600');

  // The same factory: one cell typed again after Clear.
  await page.locator('[data-plant="JRE"]').click();
  await page.locator('#clear-plant').click();
  await cell(page).fill('105');
  await page.locator('#undo-change').click();
  await expect(cell(page)).toHaveValue('105');
  await expect(cell(page, 0, 'end')).toHaveValue('110');
  await savedInAccount(page);
  expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('105');
});

test('Undo of a paste keeps the cell that was typed after it', async ({ page }) => {
  const state = await setup(page, { workspace: undoWorkspaceStart() });
  await cell(page).evaluate((input) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', '400\t500');
    input.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }),
    );
  });
  await expect(cell(page, 0, 'end')).toHaveValue('500');
  await cell(page, 1).fill('7');
  await page.locator('#undo-change').click();
  await expect(cell(page)).toHaveValue('100');
  await expect(cell(page, 0, 'end')).toHaveValue('110');
  await expect(cell(page, 1)).toHaveValue('7');
  await savedInAccount(page);
  expect(state.workspace.drafts.JRE.rows[1].start[0]).toBe('7');
});

test('Undo of a date change keeps readings typed in the new period in the account', async ({
  page,
}) => {
  const state = await setup(page, { workspace: undoWorkspaceStart() });
  await page.locator('#start-date').fill('2026-10-02');
  await page.locator('#end-date').fill('2026-10-03');
  await page.clock.runFor(500);
  await expect(cell(page)).toHaveValue('110');
  await expect(page.locator('.entry-column')).not.toHaveAttribute('inert', '');
  await cell(page, 0, 'end').fill('120');
  await page.locator('#undo-change').click();
  await expect(page.locator('#start-date')).toHaveValue('2026-10-01');
  await expect(cell(page, 0, 'end')).toHaveValue('110');
  await savedInAccount(page);
  const stored = state.documents.get('JRE:daily:2026-10-02:2026-10-03').snapshot.draft;
  expect(stored.rows[0].start[0]).toBe('110');
  expect(stored.rows[0].end[0]).toBe('120');
  expect(state.workspace.drafts.JRE.rows[0].end[0]).toBe('110');
});

test('Undo after a restored backup keeps what was typed since', async ({ page }) => {
  const state = await setup(page, { workspace: undoWorkspaceStart() });
  const other = undoWorkspaceStart();
  other.drafts.JRE.rows[0].start[0] = '777';
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#draft-backup-file').setInputFiles({
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(createDraftBackup(other, user.id)),
  });
  await expect(cell(page)).toHaveValue('777');
  await cell(page, 1).fill('800');
  await page.locator('#undo-change').click();
  await expect(cell(page)).toHaveValue('100');
  await expect(cell(page, 1)).toHaveValue('800');
  await savedInAccount(page);
  expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('100');
  expect(state.workspace.drafts.JRE.rows[1].start[0]).toBe('800');
});

test('a restored backup keeps newer unsent readings of a period that is not on the page', async ({
  page,
}) => {
  const state = await setup(page, { workspace: undoWorkspaceStart() });
  const choose = async (start, end) => {
    await page.locator('#start-date').fill(start);
    await page.locator('#end-date').fill(end);
    await page.clock.runFor(500);
    await expect(page.locator('.entry-column')).not.toHaveAttribute('inert', '');
  };
  await savedInAccount(page);
  state.offline = true;
  // The backup was made while this period waited with one reading only.
  const older = undoWorkspaceStart();
  const waiting = createDraft('JRE', '2026-10-05', '2026-10-06');
  waiting.rows[1].start[0] = '200';
  const backup = createDraftBackup({ ...older, pendingPeriods: [waiting] }, user.id);
  await choose('2026-10-05', '2026-10-06');
  await cell(page).fill('777');
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#draft-backup-file').setInputFiles({
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(backup),
  });
  await expect(page.locator('#start-date')).toHaveValue('2026-10-01');
  state.offline = false;
  await savedInAccount(page);
  const stored = state.documents.get('JRE:daily:2026-10-05:2026-10-06').snapshot.draft;
  expect(stored.rows[0].start[0]).toBe('777');
  expect(stored.rows[1].start[0]).toBe('200');
});

test('a date can change again after undated readings joined their period', async ({ page }) => {
  await setup(page, { workspace: dailyWorkspace() });
  const next = createDraft('JRE', '2026-10-06', '2026-10-07');
  next.rows[1].start[0] = '900';
  await page.route('**/api/drafts?**', (route) => {
    const key = new URL(route.request().url()).searchParams.get('period');
    const known = key === periodKey(next);
    return route.fulfill({ json: { key, draft: known ? next : null, version: known ? 3 : 0 } });
  });
  const choose = async (start, end) => {
    await page.locator('#start-date').fill(start);
    await page.locator('#end-date').fill(end);
  };
  await choose('', '');
  await cell(page, 1, 'end').fill('777');
  await choose('2026-10-05', '2026-10-06');
  await savedInAccount(page);
  // Its End differs from the stored Start of the next period. That is no reason to stay.
  await page.locator('#end-date').fill('2026-10-07');
  await page.locator('#start-date').fill('2026-10-06');
  await page.keyboard.press('Enter');
  await expect(page.locator('#start-date')).toHaveValue('2026-10-06');
  await expect(cell(page, 1)).toHaveValue('900');
});
