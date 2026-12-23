import { test, expect } from './fixtures.js';
import { createDraft, createWorkingHoursDraft, createNightShiftDraft } from '../../engine.js';
import { periodKey, sameWorkspace, WORKSPACE_COLLECTIONS } from '../../storage.js';
import { buildBuiltinMeterConfig, createMeterConfigResolver } from '../../meter-config.js';
import {
  assertMeterConfigVersion,
  assertStoredMeterConfigVersion,
  resolveDraftConfig,
} from '../../server/meter-config-store.js';
import { planPeriodAutosaves } from '../../server/period-autosaves.js';

// JRE version 1 from 2026-12-05 00:00 WIB with direct Indoor meters. Synthetic readings only.
const document = buildBuiltinMeterConfig('JRE');
for (const meter of document.rows.find(({ name }) => name === 'Indoor').meters)
  meter.factor = { kind: 'direct' };
const resolver = createMeterConfigResolver([
  { factory: 'JRE', version: 1, effectiveFrom: '2026-12-05T00:00+07:00', document },
]);
const catalog = { enabled: true, resolver };
const V0 = resolver.get('JRE', 0);
const V1 = resolver.get('JRE', 1);
const user = {
  id: 'abababab-abab-4bab-8bab-abababababab',
  username: 'synthetic-operator',
  role: 'operator',
  mustChangePassword: false,
  canEditMeterConfig: false,
};
const all = (workspace) =>
  WORKSPACE_COLLECTIONS.flatMap((c) => ['JRE', 'UNILAND'].map((p) => workspace?.[c]?.[p])).filter(
    Boolean,
  );
// Every meter gets its own value, so a reading at the wrong meter is visible.
const filled = (draft, start, end) => {
  draft.rows.forEach((row, i) =>
    row.start.forEach((_, j) => {
      row.start[j] = String(start + i * 20 + j);
      row.end[j] = end === null ? '' : String(end + i * 20 + j);
    }),
  );
  return draft;
};
const daily = (start, end, config, from = 1000, to = 1010) =>
  filled(createDraft('JRE', start, end, config), from, to);

// The account behind the page. It uses the version checks of the real server; the trigger of
// migration 015 has the same rule: supplied version = version in force at the period start.
async function account(page, { drafts = {}, stored = [] } = {}) {
  const pair = (create) => ({ JRE: create('JRE'), UNILAND: create('UNILAND') });
  const state = {
    version: 1,
    posts: [],
    errors: [],
    periods: new Map(stored.map((d) => [periodKey(d), { version: 1, draft: d }])),
    workspace: {
      version: 4,
      autosaveLayout: 1,
      drafts: pair(createDraft),
      workingHours: pair(createWorkingHoursDraft),
      nightShifts: pair(createNightShiftDraft),
      reportLinks: {},
    },
  };
  for (const [collection, draft] of Object.entries(drafts)) {
    state.workspace[collection].JRE = draft;
    state.periods.set(periodKey(draft), { version: 1, draft });
  }
  state.workspace = JSON.parse(JSON.stringify(state.workspace));
  const check = async (body) => {
    for (const collection of WORKSPACE_COLLECTIONS)
      for (const factory of ['JRE', 'UNILAND']) {
        const prior = state.workspace?.[collection]?.[factory];
        const raw = body.workspace?.[collection]?.[factory];
        if (sameWorkspace(prior, raw)) continue;
        if (!raw || periodKey(prior) === periodKey(raw)) assertStoredMeterConfigVersion(raw, prior);
        assertMeterConfigVersion(raw, resolveDraftConfig(catalog, raw));
      }
    const list = [...(body.periods || []), ...all(body.workspace)];
    const client = {
      query: async (_, [, json]) => ({
        rows: JSON.parse(json).map((p) => {
          const row = state.periods.get(
            [p.plant, p.report_kind, p.start_date, p.end_date].join(':'),
          );
          return {
            ...p,
            id: row ? 'stored' : null,
            snapshot: row ? { draft: row.draft, complete: false } : null,
            version: row?.version ?? null,
            base_revision: 0,
            checkpoint_revision: 0,
          };
        }),
      }),
    };
    await planPeriodAutosaves(client, user.id, list, {
      previous: state.workspace,
      versions: body.periodVersions,
      catalog,
      rawDrafts: new Map(list.map((d) => [periodKey(d), d])),
    });
    return list;
  };
  page.on('pageerror', (error) => state.errors.push(error.message));
  page.on('dialog', (dialog) => dialog.accept());
  await page.route('**/api/auth', (r) => r.fulfill({ json: { available: true, user } }));
  await page.route('**/api/time', (r) => r.fulfill({ status: 503, json: {} }));
  await page.route('**/api/drafts', async (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      const post = {
        sent: [...all(body.workspace), ...(body.periods || [])]
          .filter((d) => d.plantKey === 'JRE' && d.startDate)
          .map((d) => `${periodKey(d)} v${d.meterConfigVersion ?? 0}`),
        status: 200,
      };
      state.posts.push(post);
      try {
        if (body.baseVersion !== state.version)
          throw Object.assign(Error('DRAFT_CONFLICT'), { status: 409 });
        for (const draft of await check(body)) {
          const key = periodKey(draft);
          if (!key || !draft.rows.some((r) => [...r.start, ...r.end].some(Boolean))) continue;
          const old = state.periods.get(key);
          if (!old || !sameWorkspace(old.draft, draft))
            state.periods.set(key, { version: (old?.version || 0) + 1, draft });
        }
        state.workspace = body.workspace;
        state.version++;
      } catch (error) {
        post.status = error.status || 500;
        post.error = error.message;
        if (!error.status) state.errors.push(error.stack);
        return route.fulfill({ status: post.status, json: { error: error.message } });
      }
    }
    return route.fulfill({
      json: { version: state.version, workspace: state.workspace, records: [] },
    });
  });
  await page.route('**/api/drafts?**', (route) => {
    const key = new URL(route.request().url()).searchParams.get('period');
    const row = state.periods.get(key);
    return route.fulfill({ json: { key, draft: row?.draft ?? null, version: row?.version ?? 0 } });
  });
  await page.route('**/api/users?**', (route) => {
    const factory = new URL(route.request().url()).searchParams.get('factory');
    const index = { enabled: true, catalog: 'border', heads: { JRE: 1, UNILAND: 0 } };
    const versions = factory === 'JRE' ? [V0, V1] : [resolver.get('UNILAND', 0)];
    return route.fulfill({
      json: factory ? { ...index, factory, versions, nextAfter: null } : index,
    });
  });
  await page.goto('/');
  await expect(page.locator('.table-scroll')).toBeVisible();
  return state;
}

const indoor = (page, side) =>
  page.locator(`input[data-row="1"][data-meter="0"][data-side="${side}"]`);
const work = (date, config, from = 2000, to = 2010) =>
  filled(createWorkingHoursDraft('JRE', date, '08:00', '17:00', config), from, to);
const night = (date, config, from = 2010, to = 2020) =>
  filled(createNightShiftDraft('JRE', date, '17:00', '08:00', config), from, to);
// Wait until the page sent something, then until it settled on an answer.
async function saved(page, state) {
  await expect.poll(() => state.posts.length, { timeout: 8000 }).toBeGreaterThan(0);
  await expect(page.locator('#sync-pill-text')).toHaveText(/^(Saved|Review sync)/, {
    timeout: 8000,
  });
  expect(state.errors).toEqual([]);
  expect(state.posts.filter(({ status }) => status !== 200)).toEqual([]);
  await expect(page.locator('#sync-pill-text')).toHaveText(/^Saved/);
}
async function opened(page, setup, mode) {
  const state = await account(page, setup);
  if (mode) await page.locator('#reading-mode').selectOption(mode);
  await expect(page.locator('#sync-pill-text')).toHaveText(/^Saved/);
  state.posts.length = 0;
  return state;
}
const december = () => ({ drafts: { drafts: daily('2026-12-23', '2026-12-24', V1) } });

test.describe('a draft moved to before the start of its meter configuration version', () => {
  test('A: a new start date before the version saves with version 0 and accepts readings', async ({
    page,
  }) => {
    const state = await opened(page, december());
    await page.locator('#start-date').fill('2026-12-01');
    await saved(page, state);
    expect(state.workspace.drafts.JRE.meterConfigVersion).toBeUndefined();
    await indoor(page, 'start').fill('77');
    await expect(indoor(page, 'start')).toHaveValue('77');
    // The period that was left keeps its version and readings.
    const left = state.periods.get('JRE:daily:2026-12-23:2026-12-24').draft;
    expect([left.meterConfigVersion, left.rows[1].start[0]]).toEqual([1, '1020']);
  });

  test('A: readings of the other factory reach the account afterwards', async ({ page }) => {
    const state = await opened(page, december());
    await page.locator('#start-date').fill('2026-12-01');
    await expect.poll(() => state.posts.length, { timeout: 8000 }).toBeGreaterThan(0);
    await page.locator('[data-plant="UNILAND"]').click();
    await page.locator('input[data-row="0"][data-meter="0"][data-side="start"]').fill('4321');
    await expect
      .poll(() => state.workspace.drafts.UNILAND.rows[0].start[0], { timeout: 12000 })
      .toBe('4321');
  });

  test('B: a stored version 0 period opens when the dates are picked one after the other', async ({
    page,
  }) => {
    const state = await opened(page, {
      ...december(),
      stored: [daily('2026-12-01', '2026-12-02', V0, 100, 110)],
    });
    await page.locator('#start-date').fill('2026-12-01');
    await expect.poll(() => state.posts.length, { timeout: 8000 }).toBeGreaterThan(0);
    await page.locator('#end-date').fill('2026-12-02');
    await expect(page.locator('#end-date')).toHaveValue('2026-12-02');
    await expect(indoor(page, 'start')).toHaveValue('120', { timeout: 8000 });
    await saved(page, state);
  });

  for (const [name, stored] of [
    ['no stored shift', []],
    ['only After production stored', [work('2026-12-04', V0, 300, 310)]],
    ['both shifts stored', [work('2026-12-04', V0, 300, 310), night('2026-12-04', V0, 310, 320)]],
  ])
    test(`C: After production moves back across the border, ${name}`, async ({ page }) => {
      const state = await opened(
        page,
        {
          drafts: { workingHours: work('2026-12-05', V1), nightShifts: night('2026-12-05', V1) },
          stored,
        },
        'workingHours',
      );
      await page.locator('#work-date').fill('2026-12-04');
      await saved(page, state);
      expect(state.workspace.workingHours.JRE.meterConfigVersion).toBeUndefined();
      expect(state.workspace.nightShifts.JRE.meterConfigVersion).toBeUndefined();
    });

  test('D: Next day and Undo cross the border', async ({ page }) => {
    const state = await opened(page, {
      drafts: { drafts: daily('2026-12-04', '2026-12-05', V0) },
    });
    await page.locator('#next-day').click();
    await saved(page, state);
    expect(state.workspace.drafts.JRE.meterConfigVersion).toBe(1);
    await expect(indoor(page, 'start')).toHaveValue('1030');
    state.posts.length = 0;
    await page.locator('#undo-change').click();
    await saved(page, state);
    expect(state.workspace.drafts.JRE.meterConfigVersion).toBeUndefined();
    await expect(indoor(page, 'start')).toHaveValue('1020');
  });

  test('D: moving one day back uses the ratio of version 0 for shared readings', async ({
    page,
  }) => {
    // The morning of 4 December is known from After production, the end is carried.
    const state = await opened(page, {
      drafts: {
        drafts: daily('2026-12-05', '2026-12-06', V1, 1000, 1010),
        workingHours: work('2026-12-04', V0, 900, 910),
      },
    });
    await page.locator('#start-date').fill('2026-12-04');
    await page.locator('#end-date').fill('2026-12-05');
    await expect(indoor(page, 'end')).toHaveValue('1020', { timeout: 8000 });
    await expect(indoor(page, 'start')).toHaveValue('920');
    // 100 kWh x250 and 100 kWh x40. Direct ratios would give 200.
    await expect(page.locator('#report-preview')).toHaveValue(/Indoor[^\n]*29000\.00/);
    await saved(page, state);
  });
});
