import { test, expect, openSignIn, checkpointReply, modernWorkspace } from './fixtures.js';
import { exampleDraft } from '../../examples.js';
import { reportSnapshot } from '../../server/report-data.js';
import { readFile } from 'node:fs/promises';
import { graphRecords } from '../../graph-data.js';
import { PUBLIC_FILES } from '../../scripts/assets.mjs';
import { analyticsMarkup } from '../../scripts/analytics-config.mjs';
import { createDraft } from '../../engine.js';
import { restoreWorkspace } from '../../storage.js';

test('account drafts, required password change, historian revisions, and logout work across languages', async ({
  page,
}, testInfo) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const account = {
    id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
    username: 'test-operator',
    role: 'operator',
    mustChangePassword: true,
  };
  let user = null;
  let saved = null;
  let revision = 0;
  let checkpointPosts = 0;
  await page.route('**/api/time', (route) =>
    route.fulfill({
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
  await page.route('**/api/auth', async (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      if (body.action === 'login') user = { ...account };
      if (body.action === 'changePassword') user = { ...account, mustChangePassword: false };
      if (body.action === 'logout') user = null;
    }
    await route.fulfill({ json: { available: true, user } });
  });
  await page.route('**/api/reports**', async (route) => {
    expect(route.request().headers()['x-meter-user']).toBe(account.id);
    if (route.request().method() === 'POST') {
      checkpointPosts++;
      const body = route.request().postDataJSON();
      const next = reportSnapshot(body.draft);
      const unchanged = JSON.stringify(next) === JSON.stringify(saved);
      saved = next;
      if (!unchanged) revision++;
      await checkpointReply(page, route, {
        id: '0d8ed4b6-5c2b-4f18-b91e-c051dfca530e',
        revision,
        snapshot: saved,
        unchanged,
      });
    } else if (new URL(route.request().url()).searchParams.has('id')) {
      await route.fulfill({
        json: {
          id: '0d8ed4b6-5c2b-4f18-b91e-c051dfca530e',
          revision,
          latestRevision: revision,
          snapshot: saved,
        },
      });
    } else
      await route.fulfill({
        json: {
          hasMore: false,
          reports: saved
            ? [
                {
                  id: '0d8ed4b6-5c2b-4f18-b91e-c051dfca530e',
                  plant: 'JRE',
                  start_date: saved.draft.startDate,
                  end_date: saved.draft.endDate,
                  revision,
                },
              ]
            : [],
        },
      });
  });
  const guest = JSON.stringify({
    version: 4,
    drafts: { JRE: exampleDraft('JRE'), UNILAND: exampleDraft('UNILAND') },
  });
  await page.addInitScript((value) => {
    if (!localStorage.getItem('midea_energy_draft_v4'))
      localStorage.setItem('midea_energy_draft_v4', value);
  }, guest);
  await page.goto('/');
  await expect(page.locator('#login-form')).toBeHidden();
  await openSignIn(page);
  await expect(page.locator('#login-form')).toBeVisible();
  await expect(page.locator('#report-workspace')).toBeHidden();
  await expect(page.locator('#save-draft')).toBeHidden();
  await expect(page.locator('#skip-table')).toBeHidden();
  for (const language of ['zh-CN', 'id', 'en']) {
    await page.locator('#language-select').selectOption(language);
    await expect(page.locator('#report-workspace')).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  await page.screenshot({ path: testInfo.outputPath('login.png'), fullPage: true });
  await page.locator('#login-username').fill('test-operator');
  await page.locator('#login-password').fill('Test-only password 123');
  await page.locator('#login-submit').click();
  await expect(page.locator('#password-required')).toBeVisible();
  await expect(page.locator('#report-workspace')).toBeHidden();
  await expect(page.locator('#save-report')).toBeHidden();
  await expect(page.locator('.meter-input').first()).toHaveValue('');
  await page.locator('#current-password').fill('Test-only password 123');
  await page.locator('#new-password').fill('New test-only password 456');
  await page.locator('#confirm-password').fill('New test-only password 456');
  await page.locator('#password-submit').click();
  await expect(page.locator('#save-report')).toBeVisible();
  await expect(page.locator('#report-workspace')).toBeVisible();
  await page.locator('#load-example').click();
  await page.locator('[data-gas-enable="R32"]').check();
  const gas = page.locator('[data-gas="R32"]');
  await gas.locator('[data-gas-point="start"]').fill('587');
  await gas.locator('[data-gas-point="end"]').fill('550');
  await expect(gas.locator('[data-gas-unit="start"]')).toHaveValue('kg');
  await expect(gas.locator('[data-gas-unit="end"]')).toHaveValue('kg');
  await expect(gas.locator('[data-gas-temperature]')).toHaveCount(0);
  await expect(gas.locator('.gas-total')).toHaveText('Consumption: 37 kg');
  await page.keyboard.press('Control+s');
  expect(await page.evaluate(() => localStorage.getItem('midea_energy_draft_v4'))).toBe(guest);
  await page.reload();
  await expect(page.locator('.meter-input').first()).toHaveValue(
    exampleDraft('JRE').rows[0].start[0],
  );
  const original = await page.locator('#report-preview').inputValue();
  for (const language of ['zh-CN', 'id', 'en']) {
    await page.locator('#language-select').selectOption(language);
    await expect(page.locator('#report-preview')).toHaveValue(original);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  await page.locator('#save-report').click();
  await expect(page.locator('#toast')).toContainText('saved and verified');
  expect(checkpointPosts).toBe(0);
  // Seed an existing legacy checkpoint independently of the Save verification action.
  const recovery = await page.evaluate(
    (id) => JSON.parse(sessionStorage.getItem('midea_energy_draft_v4_' + id)),
    account.id,
  );
  saved = reportSnapshot(recovery.drafts.JRE);
  revision = 1;
  await page.locator('#clear-plant').click();
  await page.locator('#open-history').click();
  await page.locator('#history-list button').click();
  await expect(page.locator('#history-snapshot')).toHaveValue(original);
  await page.screenshot({ path: testInfo.outputPath('historian.png'), fullPage: true });
  page.on('dialog', (dialog) => dialog.accept());
  await page.locator('#use-history').click();
  await expect(page.locator('#report-preview')).toHaveValue(original);
  await expect(gas.locator('[data-gas-point="start"]')).toHaveValue('587');
  await expect(gas.locator('[data-gas-point="end"]')).toHaveValue('550');
  await expect(gas.locator('[data-gas-unit="start"]')).toHaveValue('kg');
  await expect(gas.locator('[data-gas-temperature]')).toHaveCount(0);
  await page.locator('#save-report').click();
  await expect(page.locator('#toast')).toContainText('saved and verified');
  await page.locator('#account-session > summary').click();
  await page.locator('#logout').click();
  await expect(page.locator('#report-workspace')).toBeHidden();
  await expect(page.locator('#open-login')).toBeFocused();
  await expect(page.locator('#login-form')).toBeHidden();
  await expect(page.locator('#welcome-hero')).toBeVisible();
  await expect(page.locator('.meter-input').first()).toHaveValue('');
  expect(
    await page.evaluate((id) => sessionStorage.getItem('midea_energy_draft_v4_' + id), account.id),
  ).toBe(null);
  await expect(page.locator('[data-gas-enable="R32"]')).not.toBeChecked();
  await expect(page.locator('[data-gas-temperature]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('an account change in another tab discards stale report responses and clears readings', async ({
  page,
}) => {
  let user = {
    id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
    username: 'first-user',
    role: 'operator',
    mustChangePassword: false,
  };
  await page.route('**/api/auth', (route) => route.fulfill({ json: { available: true, user } }));
  await page.goto('/');
  await expect(page.locator('#account-name')).toHaveText('first-user');
  await page.locator('#load-example').click();
  await page.keyboard.press('Control+s');
  await page.locator('#open-raw-export').click();
  await expect(page.locator('#raw-export-preview')).not.toHaveValue('');
  user = { ...user, id: 'eb90c39b-1801-4aa4-98f7-bcb591e68c68', username: 'second-user' };
  await page.evaluate(() =>
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'midea_account_changed', newValue: 'changed' }),
    ),
  );
  await expect(page.locator('#account-name')).toHaveText('second-user');
  await expect(page.locator('#raw-export-dialog')).not.toBeVisible();
  await expect(page.locator('#raw-export-preview')).toHaveValue('');
  await expect(page.locator('.meter-input').first()).toHaveValue('');
  expect(
    await page.evaluate(() =>
      Object.keys(sessionStorage).filter((k) => k.startsWith('midea_energy_draft_v4_')),
    ),
  ).toEqual([]);
});

test('admin account creation waits for loading and clears temporary passwords on close', async ({
  page,
}) => {
  const user = {
    id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
    username: 'test-admin',
    role: 'admin',
    mustChangePassword: false,
  };
  let finishList;
  let listed = false;
  let creates = 0;
  await page.route('**/api/auth', (route) => route.fulfill({ json: { available: true, user } }));
  await page.route('**/api/users', async (route) => {
    if (route.request().method() === 'GET') {
      if (!listed) {
        listed = true;
        await new Promise((resolve) => {
          finishList = resolve;
        });
      }
      await route.fulfill({ json: { users: [] } });
    } else {
      creates++;
      await route.fulfill({
        json: { id: 'created', temporaryPassword: 'Test-only temporary password 123' },
      });
    }
  });
  await page.goto('/');
  await page.locator('#account-session > summary').click();
  await expect(page.locator('#open-users')).toBeVisible();
  await page.locator('#open-users').click();
  await expect(page.locator('#create-user-form button')).toBeDisabled();
  await expect.poll(() => typeof finishList).toBe('function');
  finishList();
  await page.locator('#new-username').fill('new-operator');
  await page.locator('#create-user-form button').click();
  await expect(page.locator('#temporary-password')).toHaveValue('Test-only temporary password 123');
  expect(creates).toBe(1);
  await page.locator('[data-close-dialog="users-dialog"]').click();
  await expect(page.locator('#temporary-password')).toHaveValue('');
});

test('session loading and service failure never reveal the table, retry restores sign-in', async ({
  page,
}) => {
  let finishCheck;
  await page.route('**/api/auth', async (route) => {
    await new Promise((resolve) => {
      finishCheck = resolve;
    });
    await route.fulfill({ json: { available: false, user: null } });
  });
  await page.goto('/');
  await openSignIn(page);
  await expect(page.locator('#account-status')).toHaveText('Checking your session...');
  await expect(page.locator('#report-workspace')).toBeHidden();
  await expect(page.locator('#login-submit')).toBeDisabled();
  await expect.poll(() => typeof finishCheck).toBe('function');
  finishCheck();
  await expect(page.locator('#retry-account')).toBeVisible();
  await expect(page.locator('#report-workspace')).toBeHidden();
  await page.unroute('**/api/auth');
  await page.route('**/api/auth', (route) =>
    route.fulfill({ json: { available: true, user: null } }),
  );
  await page.locator('#retry-account').click();
  await expect(page.locator('#login-submit')).toBeEnabled();
  await expect(page.locator('#report-workspace')).toBeHidden();
  await expect(page.locator('#retry-account')).toBeHidden();
});

test('an expired session closes the historian and returns to the login screen', async ({
  page,
}) => {
  let user = {
    id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
    username: 'test-operator',
    role: 'operator',
    mustChangePassword: false,
  };
  await page.route('**/api/auth', (route) => route.fulfill({ json: { available: true, user } }));
  await page.route('**/api/reports**', (route) => {
    user = null;
    return route.fulfill({ status: 401, json: { error: 'LOGIN_REQUIRED' } });
  });
  await page.goto('/');
  await page.locator('#load-example').click();
  await page.keyboard.press('Control+s');
  await page.locator('#open-history').click();
  await expect(page.locator('#welcome-hero')).toBeVisible();
  await expect(page.locator('#login-form')).toBeHidden();
  await expect(page.locator('#report-workspace')).toBeHidden();
  await expect(page.locator('#history-dialog')).not.toBeVisible();
  await expect(page.locator('.meter-input').first()).toHaveValue('');
  expect(
    await page.evaluate(() =>
      Object.keys(sessionStorage).filter((key) => key.startsWith('midea_energy_draft_v4_')),
    ),
  ).toEqual([]);
});

test('stored hostile text stays inert in draft inputs, reports, historian and exported graph SVG', async ({
  page,
}, info) => {
  const payload = '<img src=xss-probe onerror=window.__probe=1>';
  const draft = exampleDraft('JRE');
  draft.utilities[0] = { value: '0', note: payload };
  const snapshot = reportSnapshot(draft);
  const workspace = { version: 4, drafts: { JRE: draft, UNILAND: exampleDraft('UNILAND') } };
  const user = {
    id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
    username: 'security-test',
    role: 'operator',
    mustChangePassword: false,
  };
  const requests = [];
  page.on('request', (request) => {
    if (request.url().includes('xss-probe')) requests.push(request.url());
  });
  await page.route('**/api/time', (r) =>
    r.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
  );
  await page.route('**/api/auth', (r) => r.fulfill({ json: { available: true, user } }));
  await page.route('**/api/drafts', (r) => r.fulfill({ json: { workspace, version: 1 } }));
  await page.route('**/api/reports?**', (r) =>
    r.fulfill({
      json: new URL(r.request().url()).searchParams.has('id')
        ? { id: user.id, revision: 1, latestRevision: 1, snapshot }
        : {
            reports: [
              {
                id: user.id,
                plant: 'JRE',
                start_date: draft.startDate,
                end_date: draft.endDate,
                revision: 1,
              },
            ],
            hasMore: false,
          },
    }),
  );
  await page.route('**/api/graphs?**', (r) =>
    r.fulfill({
      json: {
        plant: 'JRE',
        start: '2026-09-01',
        end: '2026-09-30',
        records: graphRecords(
          [
            {
              id: user.id,
              revision: 1,
              start_date: draft.startDate,
              end_date: draft.endDate,
              snapshot,
            },
          ],
          'JRE',
        ),
      },
    }),
  );
  await page.goto('/');
  await expect(page.locator('#report-preview')).toHaveValue(snapshot.output.reportText);
  await page.locator('#open-history').click();
  await page.locator('#history-list button').click();
  await expect(page.locator('#history-snapshot')).toHaveValue(snapshot.output.reportText);
  await page.locator('[data-close-dialog="history-dialog"]').click();
  await page.locator('#open-graphs').click();
  const card = page.locator('.graph-card').first();
  await card.locator('.graph-settings > summary').click();
  await card.locator('[data-graph-title="titleEn"]').fill(payload);
  await expect(card.locator('svg')).toContainText(payload);
  await card.locator('.graph-settings > summary').click();
  const pending = page.waitForEvent('download');
  await card.locator('.graph-download summary').click();
  await card.locator('[data-graph-export="svg"]').click();
  const download = await pending;
  const file = info.outputPath('hostile-title.svg');
  await download.saveAs(file);
  const xml = await readFile(file, 'utf8');
  expect(xml).toContain('&lt;img');
  const parsed = await page.evaluate((source) => {
    const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
    return {
      errors: doc.querySelectorAll('parsererror').length,
      active: doc.querySelectorAll('script,img,foreignObject,[onload],[onerror]').length,
    };
  }, xml);
  expect(parsed).toEqual({ errors: 0, active: 0 });
  await expect(page.locator('[src="xss-probe"],[onerror],[onload]')).toHaveCount(0);
  expect(await page.evaluate(() => window.__probe)).toBeUndefined();
  expect(requests).toEqual([]);
  await expect(page).toHaveURL(/\/app\/monitoring$/);
  await page.reload();
  await expect(page.locator('#graphs-dialog')).toBeVisible();
  await expect(page.locator('.graph-card').first().locator('svg')).toContainText(payload);
  expect(await page.evaluate(() => window.__probe)).toBeUndefined();
});

test('static allowlist rejects sensitive and encoded traversal paths', async ({ request }) => {
  for (const path of [
    '/.env.local',
    '/server/auth.js',
    '/package.json',
    '/.git/config',
    '/docs/accounts.md',
    '/README.md',
    '/LICENSE',
    '/docs/architecture.md',
    '/docs/assets/reading-flow.svg',
    '/%2e%2e%2f.env.local',
    '/asset/%2e%2e%2fserver%2fauth.js',
  ]) {
    const result = await request.get(path);
    expect(result.status()).toBe(404);
  }
});

const origin = 'https://analytics.example.test';
const paths = { scriptSrc: '/test-intake/script.js', viewEndpoint: '/test-intake/view' };
const user = {
  id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
  username: 'PRIVATE_OPERATOR',
  role: 'operator',
  mustChangePassword: false,
};
// Exercise Vercel's documented queue/beforeSend contract without sending test visits.
const tracker =
  'const queue = window.vaq || []; let filter = e => e;' +
  'window.va = (kind, value) => {' +
  'if (kind === "beforeSend") { filter = value; return; }' +
  'const event = filter({ type: kind, url: location.href, payload: value });' +
  'if (event) fetch(document.querySelector("script[data-app-analytics]").dataset.viewEndpoint,' +
  '{ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(event) }); };' +
  'queue.forEach(args => window.va(...args)); window.va("pageview");';

async function serveApp(page, { enabled = true, blocked = false, off = false } = {}) {
  let signedIn = false;
  const errors = [];
  const views = [];
  const scripts = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const config = JSON.parse(await readFile('vercel.json', 'utf8'));
  const headers = Object.fromEntries(
    config.headers.find((h) => h.source === '/(.*)').headers.map((h) => [h.key, h.value]),
  );
  let html = await readFile('dist/index.html', 'utf8');
  if (enabled) html = html.replace('</head>', analyticsMarkup(paths) + '</head>');
  if (off) html = html.replace('<html lang="en">', '<html lang="en" data-analytics="off">');
  await page.route(origin + '/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === paths.scriptSrc) {
      scripts.push(request.url());
      return blocked
        ? route.abort('blockedbyclient')
        : route.fulfill({ contentType: 'text/javascript', body: tracker });
    }
    if (path === paths.viewEndpoint) {
      views.push(request.postDataJSON());
      return route.fulfill({ status: 204 });
    }
    if (path === '/api/time')
      return route.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } });
    if (path === '/api/auth') {
      if (request.method() === 'POST') signedIn = true;
      return route.fulfill({ json: { available: true, user: signedIn ? user : null } });
    }
    if (path === '/api/drafts') return route.fulfill({ json: { workspace: null, version: 0 } });
    if (path === '/') return route.fulfill({ contentType: 'text/html', headers, body: html });
    const file = path.slice(1);
    if (!PUBLIC_FILES.includes(file) && file !== 'build-info.json')
      return route.fulfill({ status: 404 });
    const type = file.endsWith('.js')
      ? 'text/javascript'
      : file.endsWith('.css')
        ? 'text/css'
        : file.endsWith('.json')
          ? 'application/json'
          : file.endsWith('.png')
            ? 'image/png'
            : 'image/webp';
    return route.fulfill({ contentType: type, headers, body: await readFile('dist/' + file) });
  });
  return { views, scripts, errors };
}

async function signInAndFill(page) {
  await openSignIn(page);
  await page.locator('#login-username').fill('PRIVATE_OPERATOR');
  await page.locator('#login-password').fill('Synthetic test password 123');
  await page.locator('#login-submit').click();
  await expect(page.locator('#meter-table')).toBeVisible();
  await page.locator('#load-example').click();
  await expect(page.locator('#report-preview')).not.toHaveValue('');
  return page.locator('#report-preview').inputValue();
}

test('production tracker receives one sanitized pageview, never login, readings or custom events', async ({
  page,
}) => {
  const state = await serveApp(page);
  await page.goto(origin + '/?username=PRIVATE_QUERY&reading=12345#PRIVATE_HASH');
  await expect.poll(() => state.views.length).toBe(1);
  expect(state.scripts).toHaveLength(1);
  expect(state.views).toEqual([{ type: 'pageview', url: origin + '/' }]);
  const report = await signInAndFill(page);
  await page.locator('#language-select').selectOption('zh-CN');
  await expect(page.locator('#report-preview')).toHaveValue(report);
  await page.locator('#language-select').selectOption('id');
  await expect(page.locator('#report-preview')).toHaveValue(report);
  await page.evaluate(() => {
    window.va('event', { name: 'PRIVATE_READING', data: { reading: '12345' } });
    window.va('pageview', { account: 'PRIVATE_ACCOUNT' });
  });
  expect(state.views).toHaveLength(1);
  expect(JSON.stringify(state.views)).not.toMatch(/PRIVATE|12345|password|reading|account/);
  expect(state.errors).toEqual([]);
});

test('blocked analytics does not prevent login, calculations, language switching or raw export', async ({
  page,
}) => {
  const state = await serveApp(page, { blocked: true });
  await page.goto(origin + '/');
  const report = await signInAndFill(page);
  await page.locator('#language-select').selectOption('id');
  await expect(page.locator('#report-preview')).toHaveValue(report);
  await page.locator('#language-select').selectOption('en');
  await page.locator('#open-raw-export').click();
  await expect(page.locator('#raw-export-preview')).not.toHaveValue('');
  expect(state.scripts).toHaveLength(1);
  expect(state.views).toEqual([]);
  expect(state.errors).toEqual([]);
});

test('preview and HTML opt-out never download or initialize a tracker', async ({ page }) => {
  for (const options of [{ enabled: false }, { off: true }]) {
    await page.unrouteAll();
    const state = await serveApp(page, options);
    await page.goto(origin + '/');
    await expect(page.locator('#welcome-hero')).toBeVisible();
    await expect(page.locator('#login-form')).toBeHidden();
    await openSignIn(page);
    expect(state.scripts).toEqual([]);
    expect(state.views).toEqual([]);
    expect(await page.evaluate(() => typeof window.va)).toBe('undefined');
    expect(state.errors).toEqual([]);
  }
});

const firstUser = {
  id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
  username: 'reliability-one',
  role: 'operator',
  mustChangePassword: false,
};
const secondUser = {
  ...firstUser,
  id: '70d8ec46-f172-44c6-b274-603c3c3eb3c8',
  username: 'reliability-two',
};
const cell = (page) => page.locator('.meter-input').first();

async function setup(page, saved = false) {
  const workspace = {
    version: 4,
    drafts: {
      JRE: createDraft('JRE', '2026-10-16', '2026-10-17'),
      UNILAND: createDraft('UNILAND', '2026-10-16', '2026-10-17'),
    },
    reportLinks: {},
  };
  workspace.drafts.JRE.rows[0].start[0] = '111';
  const state = {
    user: firstUser,
    workspace: saved ? modernWorkspace(workspace) : null,
    version: saved ? 7 : 0,
    writes: [],
  };
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.clock.install();
  await page.route('**/api/time', (route) =>
    route.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
  );
  await page.route('**/api/auth', (route) =>
    route.fulfill({ json: { available: true, user: state.user } }),
  );
  await page.route('**/api/drafts', (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      state.writes.push(body);
      state.workspace = body.workspace;
      state.version++;
    }
    return route.fulfill({
      json: {
        workspace: state.reorder
          ? JSON.parse(JSON.stringify(state.workspace), (_, value) =>
              value && typeof value === 'object' && !Array.isArray(value)
                ? Object.fromEntries(Object.entries(value).reverse())
                : value,
            )
          : state.workspace,
        version: state.version,
        updated_at: '2026-10-17T01:00:00Z',
      },
    });
  });
  await page.goto('/');
  await expect(page.locator('#report-workspace')).toBeVisible();
  await expect(page.locator('#save-status')).toHaveText(
    saved ? 'All changes saved to your account.' : 'Autosave is ready.',
  );
  return { state, errors };
}

for (const change of ['edit', 'account']) {
  test(`a delayed clipboard failure cannot replace the current report after ${change}`, async ({
    page,
  }) => {
    const { state, errors } = await setup(page);
    await page.locator('#load-example').click();
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: () =>
            new Promise((resolve, reject) => {
              window.rejectOldCopy = reject;
            }),
        },
      });
    });
    await page.locator('#copy-report').click();
    await expect.poll(() => page.evaluate(() => typeof window.rejectOldCopy)).toBe('function');
    if (change === 'account') {
      state.user = secondUser;
      await page.evaluate(() =>
        window.dispatchEvent(
          new StorageEvent('storage', { key: 'midea_account_changed', newValue: 'changed' }),
        ),
      );
      await expect(page.locator('#account-name')).toHaveText(secondUser.username);
      await page.locator('#load-example').click();
    }
    await cell(page).fill('10000');
    const currentReport = await page.locator('#report-preview').inputValue();
    await page.evaluate(() => window.rejectOldCopy(new Error('Synthetic clipboard denial')));
    await expect(page.locator('#report-preview')).toHaveValue(currentReport);
    expect(errors).toEqual([]);
  });
}

test('a partially failed tab-storage update cannot discard newer unsynced readings on reload', async ({
  page,
}) => {
  const { state, errors } = await setup(page, true);
  await expect(cell(page)).toHaveValue('111');
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    let writes = 0;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('midea_energy_draft_v4_') && ++writes >= 2)
        throw new DOMException('Synthetic storage quota', 'QuotaExceededError');
      return original.call(this, key, value);
    };
  });
  await cell(page).fill('222');
  expect(state.writes).toHaveLength(0);
  await page.reload();
  await expect(cell(page)).toHaveValue('222');
  expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('111');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('222');
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0].workspace.tabRecovery).toBeUndefined();
  expect(errors).toEqual([]);
});

for (const concurrent of [false, true]) {
  test(`legacy tab recovery keeps unsynced input${concurrent ? ' and detects a newer server copy' : ''}`, async ({
    page,
  }) => {
    const { state, errors } = await setup(page, true);
    const local = structuredClone(state.workspace);
    local.drafts.JRE.rows[0].start[0] = '222';
    await page.evaluate(
      ({ id, local }) => {
        const key = 'midea_energy_draft_v4_' + id;
        sessionStorage.setItem(key, JSON.stringify(local));
        // Old split writes could leave this flag unchanged after a partial failure.
        sessionStorage.setItem(key + '_sync', JSON.stringify({ version: 7, pending: false }));
      },
      { id: firstUser.id, local },
    );
    if (concurrent) {
      state.workspace.drafts.JRE.rows[0].start[0] = '333';
      state.version = 8;
    }
    await page.reload();
    await expect(cell(page)).toHaveValue('222');
    expect(state.writes).toHaveLength(0);
    if (concurrent) {
      await expect(page.locator('#save-status')).toContainText('Another tab or device');
      expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('333');
      page.once('dialog', (dialog) => dialog.accept());
      await page.locator('#sync-menu > summary').click();
      await page.locator('#draft-keep-local').click();
    } else await page.keyboard.press('Control+s');
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
    expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('222');
    expect(state.writes).toHaveLength(1);
    expect(errors).toEqual([]);
  });
}

for (const reorder of [false, true]) {
  test(`a lost save response recovers an identical server copy${reorder ? ' with reordered JSON keys' : ''}`, async ({
    page,
  }) => {
    const { state, errors } = await setup(page, true);
    const local = await page.evaluate(
      (id) => JSON.parse(sessionStorage.getItem('midea_energy_draft_v4_' + id)),
      firstUser.id,
    );
    state.workspace = restoreWorkspace(JSON.stringify(local));
    state.version = 8;
    state.reorder = reorder;
    local.tabRecovery.pending = true;
    // The account saved version 8, but the response never reached this tab.
    await page.evaluate(
      ({ id, local }) =>
        sessionStorage.setItem('midea_energy_draft_v4_' + id, JSON.stringify(local)),
      { id: firstUser.id, local },
    );
    await page.reload();
    await expect(cell(page)).toHaveValue('111');
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
    expect(state.writes).toHaveLength(0);
    await cell(page).fill('444');
    await page.keyboard.press('Control+s');
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
    expect(state.writes).toHaveLength(1);
    expect(state.writes[0].baseVersion).toBe(8);
    expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('444');
    expect(errors).toEqual([]);
  });
}
