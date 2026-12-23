import { test, expect } from './fixtures.js';
import { createDraft, createWorkingHoursDraft, createNightShiftDraft } from '../../engine.js';
import {
  periodKey,
  restoreWorkspace,
  sameWorkspace,
  WORKSPACE_COLLECTIONS,
} from '../../storage.js';
import { positiveMeterConfig } from '../fixtures/meter-config-positive.mjs';
import { buildBuiltinMeterConfig, createMeterConfigResolver } from '../../meter-config.js';
import {
  assertMeterConfigVersion,
  assertStoredMeterConfigVersion,
  resolveDraftConfig,
} from '../../server/meter-config-store.js';
import { planPeriodAutosaves } from '../../server/period-autosaves.js';

test('opening a period adopts the version in force without a dialog and keeps readings', async ({
  page,
}) => {
  const fixture = positiveMeterConfig('JRE');
  const user = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    username: 'synthetic-operator',
    role: 'operator',
    mustChangePassword: false,
    canEditMeterConfig: false,
  };
  let version = 1;
  let workspace = restoreWorkspace(
    JSON.stringify({
      version: 4,
      autosaveLayout: 1,
      drafts: {
        JRE: createDraft('JRE', '2026-12-06', '2026-12-07'),
        UNILAND: createDraft('UNILAND'),
      },
    }),
  );
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/auth', (route) => route.fulfill({ json: { available: true, user } }));
  await page.route('**/api/time', (route) =>
    route.fulfill({
      json: {
        unixMs: Date.UTC(2026, 11, 7, 1),
        source: 'time.cloudflare.com',
        protocol: 'NTP',
        stratum: 3,
        sampleAgeMs: 0,
        uncertaintyMs: 5,
      },
    }),
  );
  await page.route('**/api/drafts', (route) => {
    if (route.request().method() === 'POST') {
      workspace = route.request().postDataJSON().workspace;
      version++;
    }
    return route.fulfill({ json: { version, workspace, records: [] } });
  });
  await page.route('**/api/users?**', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const factory = params.get('factory');
    expect(route.request().headers()['x-meter-user']).toBe(user.id);
    const index = { enabled: true, catalog: 'test-catalog', heads: { JRE: 1, UNILAND: 0 } };
    const versions =
      factory === 'JRE'
        ? [fixture.resolver.get(factory, 0), fixture.config]
        : [fixture.resolver.get('UNILAND', 0)];
    return route.fulfill({
      json: factory ? { ...index, factory, versions, nextAfter: null } : index,
      headers: { ETag: '"test-catalog"' },
    });
  });
  const prompts = [];
  page.on('dialog', async (dialog) => {
    prompts.push(dialog.message());
    await dialog.accept();
  });
  await page.goto('/');
  await expect(page.locator('#start-date')).toHaveValue('2026-12-06');
  // The configured layout appears directly; the built-in name never renders.
  const renamed = page.getByRole('textbox', { name: `${fixture.renamed}, meter 1, Start reading` });
  await expect(renamed).toBeVisible();
  await expect(
    page.getByRole('textbox', { name: `${fixture.originalName}, meter 1, Start reading` }),
  ).toHaveCount(0);
  await expect(page.getByText(fixture.notes, { exact: true })).toBeVisible();
  await expect.poll(() => workspace.drafts.JRE.meterConfigVersion).toBe(1);
  await renamed.fill('123.450');
  await expect(renamed).toHaveValue('123.450');
  const added = page.getByRole('textbox', { name: `${fixture.name}, meter 1, Start reading` });
  await added.fill('11.002');
  await expect(added).toHaveValue('11.002');
  await expect.poll(() => workspace.drafts.JRE.rows[0].start[0]).toBe('11.002');
  expect(prompts).toEqual([]);
  expect(errors).toEqual([]);
});

test('a saved draft that predates a published version is remapped on open, keeping its readings', async ({
  page,
}) => {
  const fixture = positiveMeterConfig('JRE');
  const user = {
    id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    username: 'synthetic-operator',
    role: 'operator',
    mustChangePassword: false,
    canEditMeterConfig: false,
  };
  let version = 1;
  const stored = createDraft('JRE', '2026-12-06', '2026-12-07');
  stored.rows[2].start[0] = '123.4';
  let workspace = restoreWorkspace(
    JSON.stringify({
      version: 4,
      autosaveLayout: 1,
      drafts: { JRE: stored, UNILAND: createDraft('UNILAND') },
    }),
  );
  await page.route('**/api/auth', (route) => route.fulfill({ json: { available: true, user } }));
  await page.route('**/api/time', (route) =>
    route.fulfill({
      json: {
        unixMs: Date.UTC(2026, 11, 7, 1),
        source: 'time.cloudflare.com',
        protocol: 'NTP',
        stratum: 3,
        sampleAgeMs: 0,
        uncertaintyMs: 5,
      },
    }),
  );
  await page.route('**/api/drafts', (route) => {
    if (route.request().method() === 'POST') {
      workspace = route.request().postDataJSON().workspace;
      version++;
    }
    return route.fulfill({ json: { version, workspace, records: [] } });
  });
  await page.route('**/api/users?**', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const factory = params.get('factory');
    const index = { enabled: true, catalog: 'notice-catalog', heads: { JRE: 1, UNILAND: 0 } };
    const versions =
      factory === 'JRE'
        ? [fixture.resolver.get(factory, 0), fixture.config]
        : [fixture.resolver.get('UNILAND', 0)];
    return route.fulfill({
      json: factory ? { ...index, factory, versions, nextAfter: null } : index,
    });
  });
  await page.goto('/');
  await expect(page.locator('.meter-config-status')).toBeHidden();
  await expect(page.getByText(fixture.name, { exact: true }).first()).toBeVisible();
  await expect.poll(() => workspace.drafts.JRE.meterConfigVersion).toBe(1);
  expect(JSON.stringify(workspace.drafts.JRE.rows)).toContain('123.4');
});

test('the reading table and totals stay hidden while the catalog loads', async ({ page }) => {
  const fixture = positiveMeterConfig('JRE');
  const user = {
    id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    username: 'synthetic-operator',
    role: 'operator',
    mustChangePassword: false,
    canEditMeterConfig: false,
  };
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  await page.route('**/api/auth', (route) => route.fulfill({ json: { available: true, user } }));
  await page.route('**/api/users?**', async (route) => {
    await gate;
    const params = new URL(route.request().url()).searchParams;
    const factory = params.get('factory');
    const index = { enabled: true, catalog: 'gate-catalog', heads: { JRE: 1, UNILAND: 0 } };
    const versions =
      factory === 'JRE'
        ? [fixture.resolver.get(factory, 0), fixture.config]
        : [fixture.resolver.get('UNILAND', 0)];
    return route.fulfill({
      json: factory ? { ...index, factory, versions, nextAfter: null } : index,
    });
  });
  await page.goto('/');
  const status = page.locator('.meter-config-status');
  await expect(status).toBeVisible();
  await expect(status).toHaveText('Loading meter configuration');
  await expect(page.locator('.table-scroll')).toBeHidden();
  release();
  await expect(status).toBeHidden();
  await expect(page.locator('.table-scroll')).toBeVisible();
});

test('the power engineer loads the built editor and stylesheet only when opening it', async ({
  page,
}) => {
  const user = {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    username: 'power-engineer',
    role: 'admin',
    mustChangePassword: false,
    canEditMeterConfig: true,
  };
  const assets = new Set([
    '/ui/meter-config-editor.js',
    '/i18n/meter-config.js',
    '/meter-config-editor.css',
  ]);
  const requests = [];
  const errors = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (assets.has(path)) requests.push(path);
  });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/auth', (route) => route.fulfill({ json: { available: true, user } }));
  await page.route('**/api/users?**', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const factory = params.get('factory');
    const index = { enabled: true, catalog: 'synthetic-editor', heads: { JRE: 0, UNILAND: 0 } };
    return route.fulfill({
      json: factory
        ? {
            ...index,
            factory,
            versions: [createMeterConfigResolver().get(factory, 0)],
            nextAfter: null,
          }
        : index,
    });
  });
  await page.goto('/');
  await page.locator('#account-session summary').click();
  const open = page.getByRole('button', { name: 'Meter configuration' });
  await expect(open).toBeVisible();
  expect(requests).toEqual([]);
  const replies = [...assets].map((path) =>
    page.waitForResponse((response) => new URL(response.url()).pathname === path),
  );
  await open.click();
  await expect(page.getByRole('dialog', { name: 'Meter configuration' })).toBeVisible();
  for (const response of await Promise.all(replies)) expect(response.status()).toBe(200);
  expect(errors).toEqual([]);
});

test('the editor entry stays visible while a slow catalog loads and opens once it arrives', async ({
  page,
}) => {
  const user = {
    id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    username: 'power-engineer',
    role: 'admin',
    mustChangePassword: false,
    canEditMeterConfig: true,
  };
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  await page.route('**/api/auth', (route) => route.fulfill({ json: { available: true, user } }));
  await page.route('**/api/users?**', async (route) => {
    await gate;
    const params = new URL(route.request().url()).searchParams;
    const factory = params.get('factory');
    const index = { enabled: true, catalog: 'slow-editor', heads: { JRE: 0, UNILAND: 0 } };
    return route.fulfill({
      json: factory
        ? {
            ...index,
            factory,
            versions: [createMeterConfigResolver().get(factory, 0)],
            nextAfter: null,
          }
        : index,
    });
  });
  await page.goto('/');
  await page.locator('#account-session summary').click();
  const open = page.locator('#open-meter-config');
  await expect(open).toBeVisible();
  await expect(open).toHaveText('Meter configuration');
  await open.click();
  await expect(open).toHaveText('Loading meter configuration');
  await expect(open).toHaveAttribute('aria-busy', 'true');
  release();
  // The same click continues into the editor once the catalog arrives.
  await expect(page.getByRole('dialog', { name: 'Meter configuration' })).toBeVisible();
  await expect(open).not.toHaveAttribute('aria-busy', 'true');
  await expect(open).toHaveText('Meter configuration');
});

test('operators never see the editor entry', async ({ page }) => {
  const user = {
    id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    username: 'operator',
    role: 'operator',
    mustChangePassword: false,
    canEditMeterConfig: false,
  };
  await page.route('**/api/auth', (route) => route.fulfill({ json: { available: true, user } }));
  await page.goto('/');
  await page.locator('#account-session summary').click();
  await expect(page.locator('#open-meter-config')).toBeHidden();
});

test.describe('step up confirm', () => {
  const editor = {
    id: '25f00cef-87a7-4366-a915-40febce0c8fe',
    username: 'power-engineer',
    role: 'admin',
    mustChangePassword: false,
    canEditMeterConfig: true,
  };

  test.beforeEach(async ({ page }) => {
    await page.route('**/api/auth', (route) =>
      route.fulfill({ json: { available: true, user: editor } }),
    );
    await page.route('**/api/time', (route) => route.fulfill({ status: 503, json: {} }));
    await page.route('**/api/reports**', (route) => route.fulfill({ json: { reports: [] } }));
    await page.goto('/');
    await expect(page.locator('#report-workspace')).toBeVisible();
    await page.evaluate(async () => {
      const { confirmMeterConfigChange } = await import('/ui/step-up-confirm.js');
      const opener = document.createElement('button');
      opener.textContent = 'Review meter changes';
      opener.type = 'button';
      const result = document.createElement('output');
      result.id = 'meter-config-test-result';
      opener.addEventListener('click', async () => {
        result.textContent = '';
        const confirmation = await confirmMeterConfigChange({
          title: 'Review JRE meter configuration',
          summaryLines: [
            'JRE, 12 December 2026 at 08:00 WIB',
            document.documentElement.lang === 'en'
              ? 'Main Total meter ratio: Direct (×1)'
              : '<img src=x onerror=alert(1)>',
          ],
          warning: 'This version applies to periods starting at the effective time.',
        });
        result.textContent =
          confirmation === null
            ? 'cancelled'
            : confirmation.password === 'test-only'
              ? 'submitted'
              : 'unexpected';
      });
      document.querySelector('#report-workspace').prepend(opener, result);
    });
  });

  test('localizes the warning and supports a complete keyboard-only confirmation', async ({
    page,
  }, testInfo) => {
    const opener = page.getByRole('button', { name: 'Review meter changes' });
    const dialog = page.getByRole('dialog', { name: 'Review JRE meter configuration' });
    const password = dialog.locator('input[type=password]');
    const result = page.locator('#meter-config-test-result');
    for (const [language, warning, question, submitText, cancelText] of [
      ['zh-CN', '警告', '确定要提交此更改吗？', '提交更改', '取消'],
      ['id', 'Peringatan', 'Anda yakin ingin mengirim perubahan ini?', 'Kirim perubahan', 'Batal'],
      ['en', 'Warning', 'Are you sure you want to submit this change?', 'Submit change', 'Cancel'],
    ]) {
      await page.locator('#language-select').selectOption(language);
      await opener.focus();
      await page.keyboard.press('Enter');
      const submit = dialog.getByRole('button', { name: submitText, exact: true });
      const cancel = dialog.getByRole('button', { name: cancelText, exact: true });
      await expect(dialog).toBeVisible();
      await expect(dialog).toHaveAttribute('aria-modal', 'true');
      const heading = dialog.getByRole('heading', { name: warning, exact: true });
      await expect(heading).toBeVisible();
      await expect(heading.locator('svg.panel-svg')).toHaveAttribute('aria-hidden', 'true');
      await expect(heading.locator('svg path')).toHaveCount(3);
      await expect(dialog.getByText(question, { exact: true })).toBeVisible();
      if (language !== 'en') {
        await expect(
          dialog.getByText('<img src=x onerror=alert(1)>', { exact: true }),
        ).toBeVisible();
      }
      await expect(dialog.locator('img')).toHaveCount(0);
      await expect(password).toBeFocused();
      await expect(password).toHaveValue('');
      await expect(password).toHaveAttribute('autocomplete', 'current-password');
      await expect(submit).toBeDisabled();
      await page.keyboard.press('Shift+Tab');
      await expect(cancel).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(password).toBeFocused();
      if (language === 'en') {
        await expect(password).toHaveCSS('outline-style', 'none');
        await expect(password).toHaveCSS('border-top-color', 'rgb(38, 149, 189)');
        await expect(password).toHaveCSS('box-shadow', 'rgba(38, 149, 189, 0.09) 0px 0px 0px 4px');
        await page.screenshot({
          path: testInfo.outputPath('meter-config-confirm.png'),
          animations: 'disabled',
        });
      }
      await page.keyboard.type('test-only');
      await expect(submit).toBeEnabled();
      await page.keyboard.press('Shift+Tab');
      await expect(submit).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(password).toBeFocused();
      await page.keyboard.press(language === 'en' ? 'Enter' : 'Escape');
      await expect(dialog).toHaveCount(0);
      await expect(result).toHaveText(language === 'en' ? 'submitted' : 'cancelled');
      await expect(opener).toBeFocused();
    }
  });

  test('account changes clear the password, and both motion preferences suppress the animation', async ({
    page,
  }) => {
    const opener = page.getByRole('button', { name: 'Review meter changes' });
    const dialog = page.getByRole('dialog', { name: 'Review JRE meter configuration' });
    const password = dialog.locator('input[type=password]');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await opener.click();
    await expect(dialog).toHaveCSS('animation-name', 'none');
    await password.fill('test-only');
    await page.evaluate(() =>
      dispatchEvent(new StorageEvent('storage', { key: 'midea_account_changed' })),
    );
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('#meter-config-test-result')).toHaveText('cancelled');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.locator('#application-surface').evaluate((surface) => {
      surface.dataset.panelMotion = 'off';
    });
    await opener.click();
    await expect(dialog).toHaveCSS('animation-name', 'none');
    await expect(password).toHaveValue('');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
  });
});

test.describe('a draft moved to before the start of its version', () => {
  // JRE version 1 from 2026-12-05 00:00 WIB with direct Indoor meters. Synthetic readings only.
  const document = buildBuiltinMeterConfig('JRE');
  for (const meter of document.rows.find(({ name }) => name === 'Indoor').meters)
    meter.factor = { kind: 'direct' };
  const border = createMeterConfigResolver([
    { factory: 'JRE', version: 1, effectiveFrom: '2026-12-05T00:00+07:00', document },
  ]);
  const V0 = border.get('JRE', 0);
  const V1 = border.get('JRE', 1);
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
  async function account(page, { drafts = {}, stored = [], resolver = border } = {}) {
    const pair = (create) => ({ JRE: create('JRE'), UNILAND: create('UNILAND') });
    const catalog = { enabled: true, resolver };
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
          if (!raw || periodKey(prior) === periodKey(raw))
            assertStoredMeterConfigVersion(raw, prior);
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
      return route.fulfill({
        json: { key, draft: row?.draft ?? null, version: row?.version ?? 0 },
      });
    });
    await page.route('**/api/users?**', (route) => {
      const factory = new URL(route.request().url()).searchParams.get('factory');
      const index = { enabled: true, catalog: 'border', heads: { JRE: 1, UNILAND: 0 } };
      const versions =
        factory === 'JRE'
          ? [0, 1].map((v) => resolver.get('JRE', v))
          : [resolver.get('UNILAND', 0)];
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

  test('a start date before the version saves with version 0 and accepts readings', async ({
    page,
  }) => {
    const state = await opened(page, december());
    await page.locator('#start-date').fill('2026-12-01');
    await saved(page, state);
    expect(state.workspace.drafts.JRE.meterConfigVersion).toBeUndefined();
    await indoor(page, 'start').fill('77');
    await expect(indoor(page, 'start')).toHaveValue('77');
    // The other factory saves too.
    await page.locator('[data-plant="UNILAND"]').click();
    await page.locator('input[data-row="0"][data-meter="0"][data-side="start"]').fill('4321');
    await expect
      .poll(() => state.workspace.drafts.UNILAND.rows[0].start[0], { timeout: 12000 })
      .toBe('4321');
  });

  for (const [then, date] of [
    ['the same date', '2026-12-10'],
    ['another date of version 1', '2026-12-09'],
  ])
    for (const quickly of [false, true])
      test(`a cleared start date and then ${then} loses no reading, ${quickly ? 'quickly' : 'slowly'}`, async ({
        page,
      }) => {
        const { resolver, name, config } = positiveMeterConfig('JRE');
        const draft = daily('2026-12-10', '2026-12-12', config);
        const state = await opened(page, { drafts: { drafts: draft }, resolver });
        const before = structuredClone(state.workspace.drafts.JRE.rows);
        const left = () => state.periods.get('JRE:daily:2026-12-10:2026-12-12').draft.rows;
        const added = page.getByRole('textbox', { name: `${name}, meter 1, Start reading` });
        await expect(added).toHaveValue('1000');
        await page.locator('#start-date').fill('');
        await expect(added).toHaveCount(0);
        if (!quickly) {
          await saved(page, state);
          expect(state.workspace.drafts.JRE.meterConfigVersion).toBeUndefined();
          expect(left()).toEqual(before);
          state.posts.length = 0;
        }
        await page.locator('#start-date').fill(date);
        await expect(added).toHaveCount(1);
        await saved(page, state);
        expect(state.workspace.drafts.JRE).toMatchObject({
          startDate: date,
          meterConfigVersion: 1,
        });
        expect(left()).toEqual(before);
        // Back at the first date every reading is there, whatever was opened in between.
        if (date !== '2026-12-10') {
          state.posts.length = 0;
          await page.locator('#start-date').fill('2026-12-10');
          await expect(added).toHaveValue('1000', { timeout: 8000 });
          await saved(page, state);
        }
        expect(state.workspace.drafts.JRE.rows).toEqual(before);
        expect(left()).toEqual(before);
      });

  test('a cleared work date and then the same date loses no reading', async ({ page }) => {
    const state = await opened(
      page,
      { drafts: { workingHours: work('2026-12-10', V1), nightShifts: night('2026-12-10', V1) } },
      'workingHours',
    );
    const rows = () =>
      ['workingHours', 'nightShifts'].map((c) => structuredClone(state.workspace[c].JRE.rows));
    const before = rows();
    await page.locator('#work-date').fill('');
    await saved(page, state);
    expect(state.workspace.workingHours.JRE.meterConfigVersion).toBeUndefined();
    state.posts.length = 0;
    await page.locator('#work-date').fill('2026-12-10');
    await saved(page, state);
    expect(state.workspace.workingHours.JRE).toMatchObject({
      startDate: '2026-12-10',
      meterConfigVersion: 1,
    });
    expect(rows()).toEqual(before);
  });

  for (const quickly of [false, true])
    test(`a stored version 0 period opens when both dates change ${quickly ? 'quickly' : 'slowly'}`, async ({
      page,
    }) => {
      const state = await opened(page, {
        ...december(),
        stored: [daily('2026-12-01', '2026-12-02', V0, 100, 110)],
      });
      await page.locator('#start-date').fill('2026-12-01');
      if (!quickly)
        await expect.poll(() => state.posts.length, { timeout: 8000 }).toBeGreaterThan(0);
      await page.locator('#end-date').fill('2026-12-02');
      await expect(indoor(page, 'start')).toHaveValue('120', { timeout: 8000 });
      await saved(page, state);
    });

  for (const [name, stored] of [
    ['no shift is stored there', []],
    ['only After production is stored there', [work('2026-12-04', V0, 300, 310)]],
  ])
    test(`After production moves back when ${name}`, async ({ page }) => {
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

  test('the report uses the ratio of version 0 for shared readings', async ({ page }) => {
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
    // 100 kWh x250 and 100 kWh x40. Direct ratios would give 200.
    await expect(page.locator('#report-preview')).toHaveValue(/Indoor[^\n]*29000\.00/);
    await saved(page, state);
  });

  for (const unsaved of [false, true])
    test(`the value of a meter that version 0 does not have stays in the period that was left, ${unsaved ? 'typed just before the move' : 'and Undo brings it back'}`, async ({
      page,
    }) => {
      const { resolver, name, addedId, config } = positiveMeterConfig('JRE');
      const added = config.document.rows.findIndex(({ id }) => id === addedId);
      const draft = daily('2026-12-05', '2026-12-06', config);
      draft.rows[added] = { ...draft.rows[added], start: ['55.5'], end: [unsaved ? '' : '66.6'] };
      const state = await opened(page, { drafts: { drafts: draft }, resolver });
      const field = (side) =>
        page.getByRole('textbox', { name: `${name}, meter 1, ${side} reading` });
      if (unsaved) await field('End').fill('66.6');
      await page.locator('#start-date').fill('2026-12-04');
      await expect(field('End')).toHaveCount(0, { timeout: 8000 });
      await saved(page, state);
      expect(JSON.stringify(state.workspace.drafts.JRE)).not.toMatch(/55\.5|66\.6/);
      const left = () => state.periods.get('JRE:daily:2026-12-05:2026-12-06').draft.rows[added];
      expect(left()).toMatchObject({ start: ['55.5'], end: ['66.6'] });
      state.posts.length = 0;
      if (unsaved) await page.locator('#start-date').fill('2026-12-05');
      else await page.locator('#undo-change').click();
      await expect(field('Start')).toHaveValue('55.5', { timeout: 8000 });
      await expect(field('End')).toHaveValue('66.6');
      await saved(page, state);
      expect(state.workspace.drafts.JRE.rows[added]).toMatchObject({
        start: ['55.5'],
        end: ['66.6'],
      });
      expect(left()).toMatchObject({ start: ['55.5'], end: ['66.6'] });
    });

  test('a tab that an older page left in Review sync saves after Keep this draft', async ({
    page,
  }) => {
    const state = await opened(page, december());
    // Recovery copy of v0.13.7: refused twice, version 1 at a start before the version.
    const stuck = structuredClone(state.workspace);
    const left = stuck.drafts.JRE;
    stuck.drafts.JRE = daily('2026-12-01', '2026-12-24', V1);
    stuck.drafts.JRE.rows.forEach((row) => row.start.fill(''));
    stuck.drafts.UNILAND.rows[0].start[0] = '4321';
    await page.evaluate(
      ([owner, value]) => {
        for (const store of [sessionStorage, localStorage])
          for (const key of Object.keys(store))
            if (key.startsWith('midea_energy_draft_v4')) store.removeItem(key);
        const key = 'midea_energy_draft_v4_' + owner;
        // The old page must not write its own copy while it unloads.
        addEventListener('pagehide', () => sessionStorage.setItem(key, value));
      },
      [
        user.id,
        JSON.stringify({
          ...stuck,
          tabRecovery: {
            owner: user.id,
            version: state.version,
            pending: true,
            conflict: true,
            localAt: '2026-12-24T01:00:00.000Z',
            accountAt: null,
            pendingPeriods: [left],
            navigationSeeds: [],
            periodBases: [],
            replacements: [],
            periodVersions: [],
          },
        }),
      ],
    );
    await page.reload();
    await expect(page.locator('#start-date')).toHaveValue('2026-12-01');
    await expect(page.locator('#sync-pill-text')).toHaveText('Review sync');
    expect(state.posts).toEqual([]);
    await page.locator('#sync-menu > summary').click();
    await page.locator('#draft-keep-local').click();
    await saved(page, state);
    expect(state.workspace.drafts.JRE.meterConfigVersion).toBeUndefined();
    expect(state.workspace.drafts.JRE.rows[1].end[0]).toBe('1030');
    expect(state.workspace.drafts.UNILAND.rows[0].start[0]).toBe('4321');
    expect(state.periods.get('JRE:daily:2026-12-23:2026-12-24').draft).toMatchObject({
      meterConfigVersion: 1,
    });
  });
});
