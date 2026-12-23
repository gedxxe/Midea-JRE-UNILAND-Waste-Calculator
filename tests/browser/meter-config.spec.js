import { test, expect } from './fixtures.js';
import { createDraft } from '../../engine.js';
import { restoreWorkspace } from '../../storage.js';
import { positiveMeterConfig } from '../fixtures/meter-config-positive.mjs';
import { createMeterConfigResolver } from '../../meter-config.js';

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
