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
