import { createDraft, createWorkingHoursDraft, createNightShiftDraft } from '../../engine.js';
import { restoreWorkspace } from '../../storage.js';
import { reportLinkKey } from '../../reading-period.js';
import { test as base, expect } from '@playwright/test';
export { expect };
const states = new WeakMap();

export const testUser = (username, changes = {}) => ({
  id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
  username,
  role: 'operator',
  mustChangePassword: false,
  ...changes,
});
// `target` is a page or a context. `user` is an account, null, or a function that receives the body
// of a POST (undefined for a GET) and returns the account that is signed in after it.
export const mockUser = (target, user) =>
  target.route('**/api/auth', (route) => {
    const request = route.request();
    const body = request.method() === 'POST' ? request.postDataJSON() : undefined;
    return route.fulfill({
      json: { available: true, user: typeof user === 'function' ? user(body) : user },
    });
  });
export const mockTime = (target, unixMs) =>
  target.route('**/api/time', (route) =>
    route.fulfill({
      json: {
        unixMs,
        source: 'time.cloudflare.com',
        protocol: 'NTP',
        sampleAgeMs: 0,
        uncertaintyMs: 5,
        stratum: 3,
      },
    }),
  );
export const mockNoTime = (target) =>
  target.route('**/api/time', (route) =>
    route.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
  );
// `state` is the account copy, { workspace, version }. Every POST replaces the workspace and adds one
// to the version. `view` changes the workspace in the reply; other options are added to the reply.
export const mockDrafts = (page, state, { onSave, view = (w) => w, ...reply } = {}) =>
  page.route('**/api/drafts', (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      state.workspace = body.workspace;
      state.version++;
      onSave?.(body);
    }
    return route.fulfill({
      json: { workspace: view(state.workspace), version: state.version, ...reply },
    });
  });
// The returned list grows with every uncaught page error, and with console errors on request.
export function pageErrors(page, { console = false } = {}) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  if (console)
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
  return errors;
}

export const cell = (page, row = 0, side = 'start', meter = 0) =>
  page.locator(`.meter-input[data-row="${row}"][data-side="${side}"][data-meter="${meter}"]`);
export function modernWorkspace(workspace) {
  if (!workspace) return null;
  const restored = restoreWorkspace(JSON.stringify(workspace));
  return {
    ...restored,
    autosaveLayout: 1,
    workingHours:
      restored.workingHours ||
      Object.fromEntries(['JRE', 'UNILAND'].map((p) => [p, createWorkingHoursDraft(p)])),
    nightShifts:
      restored.nightShifts ||
      Object.fromEntries(['JRE', 'UNILAND'].map((p) => [p, createNightShiftDraft(p)])),
  };
}
// A current workspace with one daily draft for each factory.
export const dailyWorkspace = (JRE = createDraft('JRE'), UNILAND = createDraft('UNILAND')) =>
  modernWorkspace({ version: 4, drafts: { JRE, UNILAND } });
// Each argument is [daily, after production, night], as reportPeriods returns it.
export const periodWorkspace = (JRE, UNILAND) => ({
  version: 4,
  drafts: { JRE: JRE[0], UNILAND: UNILAND[0] },
  workingHours: { JRE: JRE[1], UNILAND: UNILAND[1] },
  nightShifts: { JRE: JRE[2], UNILAND: UNILAND[2] },
});
export function checkpointReply(page, route, response, state) {
  const body = route.request().postDataJSON();
  state ??= states.get(page).get(route.request().headers()['x-meter-user']);
  if (!response.unchanged) {
    state.workspace.reportLinks ??= {};
    state.workspace.reportLinks[reportLinkKey(body.draft)] = {
      id: response.id,
      revision: response.revision,
      startDate: body.draft.startDate,
      endDate: body.draft.endDate,
    };
    state.version++;
  }
  return route.fulfill({
    json: {
      ...response,
      workspace: state.workspace,
      workspaceVersion: state.version,
      updated_at: '2026-10-24T01:00:00Z',
      records: [],
    },
  });
}
export const test = base.extend({
  page: async ({ page }, use) => {
    const drafts = new Map();
    states.set(page, drafts);
    await page.route('**/api/drafts', async (route) => {
      const id = route.request().headers()['x-meter-user'];
      const old = drafts.get(id) || { workspace: null, version: 0 };
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON();
        if (body.baseVersion !== old.version)
          return route.fulfill({ status: 409, json: { error: 'DRAFT_CONFLICT' } });
        drafts.set(id, { workspace: body.workspace, version: old.version + 1 });
      }
      await route.fulfill({ json: drafts.get(id) || old });
    });
    await page.route('**/api/drafts?**', (route) => {
      const key = new URL(route.request().url()).searchParams.get('period');
      return route.fulfill({ json: { key, draft: null, version: 0 } });
    });
    await use(page);
  },
});

export async function openSignIn(page) {
  await page.locator('#open-login').click();
  await expect(page.locator('#login-username')).toBeVisible();
  await expect(page.locator('#application-surface')).not.toHaveAttribute('inert', '');
}
export const clipboardText = (page) =>
  page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n'));
// What another tab of the same browser sends after a sign-in or sign-out.
export const announceAccountChange = (page) =>
  page.evaluate(() =>
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'midea_account_changed', newValue: 'changed' }),
    ),
  );
export const hideTab = (page) =>
  page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
export const expectNoSidewaysScroll = async (page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
// The recovery copy that this tab keeps for the test user.
export const tabCopy = (page) =>
  page.evaluate(
    (id) => JSON.parse(sessionStorage.getItem('midea_energy_draft_v4_' + id)),
    testUser('').id,
  );
// `reply` runs for each read of the device page, gets its query parameters and returns the answer.
export const mockMeters = (page, reply) =>
  page.route('**/api/iot-readings?**', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        devices: [],
        readings: [],
        ...reply(new URL(route.request().url()).searchParams),
      },
    }),
  );
export const powerMeter = (device_id, changes = {}) => ({
  device_id,
  plant: 'JRE',
  meter_id: 'meter-1',
  meter_profile: 'fort',
  active: true,
  ...changes,
});
// `versions` lists the meter configurations of each factory, oldest first. `before` runs for every
// request and may wait; `headers` are added to the replies.
export const mockCatalog = (page, catalog, versions, { before, headers } = {}) =>
  page.route('**/api/users?**', async (route) => {
    await before?.(route.request());
    const factory = new URL(route.request().url()).searchParams.get('factory');
    const heads = { JRE: versions.JRE.length - 1, UNILAND: versions.UNILAND.length - 1 };
    const index = { enabled: true, catalog, heads };
    return route.fulfill({
      json: factory ? { ...index, factory, versions: versions[factory], nextAfter: null } : index,
      headers,
    });
  });
export async function submitSignIn(page, username, password = 'Synthetic test password') {
  await page.locator('#login-username').fill(username);
  await page.locator('#login-password').fill(password);
  await page.locator('#login-submit').click();
}
export async function importText(page, text, side = 'end') {
  await page.locator('#open-import').click();
  await page.locator('#import-side').selectOption(side);
  await page.locator('#import-text').fill(text);
  await page.locator('#apply-import').click();
}
