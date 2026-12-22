import { test, expect, modernWorkspace, checkpointReply } from './fixtures.js';
import { createDraft } from '../../engine.js';
import { reportSnapshot } from '../../server/report-data.js';
import { graphRecords } from '../../graph-data.js';
import {
  periodKey,
  workspaceDrafts,
  hasEnteredData,
  samePeriodContent,
} from '../../draft-records.js';
const user = {
  id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
  username: 'draft-user',
  role: 'operator',
  mustChangePassword: false,
};
const empty = () =>
  modernWorkspace({
    version: 4,
    drafts: { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND') },
    reportLinks: {},
  });
const cell = (page, side = 'start') =>
  page.locator('.meter-input[data-row="0"][data-meter="0"][data-side="' + side + '"]');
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
  await page.route('**/api/time', (r) =>
    r.fulfill({
      json: {
        unixMs: Date.UTC(2026, 8, 24, 1),
        source: 'time.cloudflare.com',
        protocol: 'NTP',
        sampleAgeMs: 0,
        uncertaintyMs: 5,
        stratum: 2,
      },
    }),
  );
  await page.route('**/api/auth', (r) => r.fulfill({ json: { available: true, user } }));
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
  await cell(page, 'end').fill('110');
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
  const second = page.locator('.meter-input[data-row="1"][data-meter="0"][data-side="start"]');
  await second.fill('200');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  await expect(cell(page, 'end')).toHaveValue('130');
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
  const initial = empty();
  initial.drafts.JRE.startDate = '2026-09-23';
  initial.drafts.JRE.endDate = '2026-09-24';
  initial.drafts.JRE.rows[0].start[0] = '100';
  const state = await setup(page, { workspace: initial });
  // The other device edits another reading of the same daily period.
  state.workspace = structuredClone(state.workspace);
  state.workspace.drafts.JRE.rows[1].start[0] = '555';
  state.version++;
  const third = page.locator('.meter-input[data-row="2"][data-meter="0"][data-side="start"]');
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
  const initial = empty();
  initial.drafts.JRE.startDate = '2026-09-23';
  initial.drafts.JRE.endDate = '2026-09-24';
  await setup(page, { workspace: initial });
  const r32 = (side) => page.locator(`[data-gas="R32"] [data-gas-point="${side}"]`);
  await cell(page).fill('100');
  await cell(page, 'end').fill('110');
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
  state.workspace = empty();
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
    ...empty(),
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
  const recovery = await page.evaluate(
    (id) => JSON.parse(sessionStorage.getItem('midea_energy_draft_v4_' + id)),
    user.id,
  );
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
