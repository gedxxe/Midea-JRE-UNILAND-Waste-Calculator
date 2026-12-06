import { test, expect } from './fixtures.js';
import { getMeterConfig } from '../../meter-config.js';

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
        ? { ...index, factory, versions: [getMeterConfig(factory, 0)], nextAfter: null }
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
        ? { ...index, factory, versions: [getMeterConfig(factory, 0)], nextAfter: null }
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
