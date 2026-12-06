import { test, expect } from './fixtures.js';
import { createDraft } from '../../engine.js';
import { restoreWorkspace } from '../../storage.js';
import { positiveMeterConfig } from '../fixtures/meter-config-positive.mjs';

test('a real reading edit adopts a positive catalog while focus leaves the stored layout untouched', async ({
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
  await page.goto('/');
  const original = page.getByRole('textbox', {
    name: `${fixture.originalName}, meter 1, Start reading`,
  });
  await expect(original).toBeVisible();
  await expect(page.locator('#start-date')).toHaveValue('2026-12-06');
  await original.focus();
  await expect(page.getByText(fixture.name, { exact: true })).toHaveCount(0);
  expect(workspace.drafts.JRE.meterConfigVersion).toBeUndefined();
  const prompts = [];
  page.on('dialog', async (dialog) => {
    prompts.push(dialog.message());
    await dialog.accept();
  });
  await original.fill('123.450');
  await expect(
    page.getByRole('textbox', { name: `${fixture.renamed}, meter 1, Start reading` }),
  ).toHaveValue('123.450');
  await expect(page.getByText(fixture.notes, { exact: true })).toBeVisible();
  const added = page.getByRole('textbox', { name: `${fixture.name}, meter 1, Start reading` });
  await added.fill('11.002');
  await expect(added).toHaveValue('11.002');
  await expect.poll(() => workspace.drafts.JRE.meterConfigVersion).toBe(1);
  expect(workspace.drafts.JRE.rows[0].start[0]).toBe('11.002');
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain('version 1');
  expect(errors).toEqual([]);
});

test('a saved draft that predates a published version shows a notice and applies it on request', async ({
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
  const notice = page.locator('.meter-config-notice');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('version 1 applies to this period');
  await expect(page.getByText(fixture.name, { exact: true })).toHaveCount(0);
  await page.locator('#apply-meter-config').click();
  await expect(notice).toBeHidden();
  await expect(page.getByText(fixture.name, { exact: true }).first()).toBeVisible();
  await expect.poll(() => workspace.drafts.JRE.meterConfigVersion).toBe(1);
  expect(JSON.stringify(workspace.drafts.JRE.rows)).toContain('123.4');
});
