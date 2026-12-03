import { test, expect, modernWorkspace } from './fixtures.js';
import { excelWorkspace } from '../fixtures/excel-periods.mjs';

test('signed-in workspace stays light under a dark system preference', async ({ page }, info) => {
  const baseline = false;
  await page.setViewportSize(
    info.project.name === 'desktop' ? { width: 1440, height: 900 } : { width: 390, height: 844 },
  );
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const timestamp = '2026-11-01T05:00:00Z';
  const workspace = modernWorkspace(excelWorkspace());
  const user = {
    id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
    username: 'sample-operator',
    role: 'admin',
    mustChangePassword: false,
  };
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/auth', (route) => route.fulfill({ json: { available: true, user } }));
  await page.route('**/api/drafts', (route) =>
    route.fulfill({ json: { workspace, version: 1, updated_at: timestamp } }),
  );
  await page.route('**/api/time', (route) =>
    route.fulfill({
      json: {
        unixMs: Date.parse(timestamp),
        source: 'time.cloudflare.com',
        protocol: 'NTP',
        sampleAgeMs: 0,
        uncertaintyMs: 5,
        stratum: 2,
      },
    }),
  );
  await page.route('**/api/graphs?**', (route) =>
    route.fulfill({
      json: { ...Object.fromEntries(new URL(route.request().url()).searchParams), records: [] },
    }),
  );
  await page.route('**/api/iot-readings?**', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        connection: {
          gas_ready: true,
          card_management_ready: true,
          manual_refresh_enabled: true,
          telemetry_interval_seconds: 600,
          endpoint: 'https://iot.example.com/api/iot-ingest',
        },
        devices: [
          {
            device_id: 'power',
            display_name: 'Main switchboard',
            plant: 'JRE',
            meter_id: 'electricity',
            meter_profile: 'fort',
            active: true,
            last_received_at: timestamp,
            latest_reading: {
              captured_at: timestamp,
              readings: { active_energy_kwh: '10892.5', current_a_l1: '12.01' },
            },
          },
          {
            device_id: 'flow',
            display_name: 'Boiler gas supply',
            plant: 'UNILAND',
            meter_id: 'gas',
            meter_profile: 'gas-turbine',
            active: true,
            last_received_at: timestamp,
            latest_reading: {
              captured_at: timestamp,
              readings: { standard_volume_nm3: '740' },
            },
          },
        ],
        server_time: timestamp,
        readings: [],
      },
    }),
  );
  await page.route('**/api/iot-watch**', (route) => {
    const query = new URL(route.request().url()).searchParams;
    const json =
      route.request().method() === 'POST'
        ? { live_until_utc: Date.parse(timestamp) / 1000 + 45, live_interval_seconds: 2 }
        : query.has('day') || query.has('previous')
          ? {
              start: '2026-10-30T17:00:00Z',
              consumption_nm3: [
                null,
                8,
                9,
                5,
                6,
                3,
                10,
                null,
                12,
                14,
                9,
                12,
                ...Array(12).fill(null),
              ],
            }
          : {
              latest: {
                captured_at: timestamp,
                received_at: timestamp,
                readings: {
                  standard_volume_nm3: '741.051',
                  standard_flow_nm3h: '14.625',
                  actual_flow_m3h: '13.02',
                  pressure_kpa: '201.5',
                  temperature_c: '28.2',
                },
                alarms: [],
              },
              live_interval_seconds: 2,
              contact_at: timestamp,
              server_time: timestamp,
            };
    return route.fulfill({ json });
  });
  await page.goto('/app');
  await expect(page.locator('#report-workspace')).toBeVisible();
  await page.locator('#dismiss-guide').click();
  if (!baseline)
    expect(
      await page.evaluate(async () => {
        const [font] = await document.fonts.load('400 16px Inter', '1234 Nm³/h');
        return font.status;
      }),
    ).toBe('loaded');
  await page.evaluate(() => scrollTo(0, 0));
  const screenshot = (name) => page.screenshot({ path: info.outputPath(name + '.png') });
  await screenshot('daily');
  const box = (selector) => page.locator(selector).first().boundingBox();
  if (info.project.name === 'desktop') {
    // Brand is centred across both header rows; navigation and tools share a right edge.
    const [header, brand, nav, tools] = await Promise.all(
      ['.site-header', '.site-header .brand', '#cloud-actions', '.header-tools'].map(box),
    );
    expect(Math.abs(brand.y + brand.height / 2 - (header.y + header.height / 2))).toBeLessThan(4);
    expect(Math.abs(nav.x + nav.width - (tools.x + tools.width))).toBeLessThan(2);
    expect(nav.y + nav.height).toBeLessThanOrEqual(tools.y + 1);
  }
  if (!baseline) {
    await page.locator('#sync-menu > summary').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#save-status')).toBeVisible();
    await screenshot('sync-details');
    await page.keyboard.press('Escape');
    await expect(page.locator('#sync-menu > summary')).toBeFocused();
    await expect(page.locator('#save-status')).toBeHidden();
  }
  await page.locator('#open-iot').click();
  await expect(page.locator('.iot-device-card')).toHaveCount(2);
  if (!baseline) {
    await expect(page.getByRole('heading', { name: 'Smart Meter Reading' })).toBeVisible();
    await expect(page.getByRole('region', { name: /Power meters/ })).toHaveCount(1);
    await expect(page.getByRole('region', { name: /Flow meters/ })).toHaveCount(1);
    await expect(page.locator('#open-iot')).toHaveAttribute('aria-current', 'page');
  }
  await screenshot('meter-fleet');
  // The sticky header spans the dialog edge to edge and holds the whole title.
  const [dialogBox, headerBox, titleBox] = await Promise.all(
    ['#iot-dialog', '#iot-dialog > header', '#iot-title'].map(box),
  );
  expect(headerBox.x - dialogBox.x).toBeLessThan(3);
  expect(titleBox.y).toBeGreaterThanOrEqual(headerBox.y);
  expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(headerBox.y + headerBox.height);
  // A flow card shows its gauge before live data, with an empty reading.
  const gauge = page.locator('.iot-gauge');
  await expect(gauge).toHaveCount(1);
  await expect(gauge).toHaveAttribute('data-state', 'idle');
  await expect(gauge.locator('.iot-gauge-value')).toHaveText('--');
  await expect(gauge.locator('.iot-gauge-range')).toHaveText('Scale 0–50 Nm³/h');
  // A gap longer than the arc keeps the next round cap from drawing a stray end dot.
  for (const selector of ['.iot-gauge-fill', '.iot-gauge-glow']) {
    const gap = await gauge
      .locator(selector)
      .evaluate((path) => parseFloat(getComputedStyle(path).strokeDasharray.split(',')[1]));
    expect(gap).toBeGreaterThanOrEqual(100);
  }
  await page.getByRole('button', { name: 'Gas readings' }).click();
  await expect(gauge).toHaveAttribute('data-state', 'live');
  await expect(gauge.locator('.iot-gauge-value')).toHaveText('14.625');
  await expect(gauge.locator('.iot-gauge-range')).toHaveText('Scale 0–50 Nm³/h');
  await gauge.scrollIntoViewIfNeeded();
  await screenshot('flow-gauge');
  const chart = page.getByRole('img', { name: /Hourly gas consumption/ });
  await expect(chart).toBeVisible();
  await chart.scrollIntoViewIfNeeded();
  await screenshot('hourly-flow');
  await page.locator('#iot-add').click();
  await expect(page.locator('#iot-device-form')).toBeVisible();
  await screenshot('add-meter');
  await page.locator('[data-close-dialog="iot-dialog"]').click();
  await page.locator('#open-graphs').click();
  await expect(page.locator('#graphs-dialog')).toBeVisible();
  await screenshot('graphs');
  await page.locator('[data-close-dialog="graphs-dialog"]').click();
  await page.locator('#language-select').selectOption('zh-CN');
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.evaluate(() => scrollTo(0, 0));
  // The workspace is light only; a dark system preference must not darken it.
  const lightness = (selector, property) =>
    page
      .locator(selector)
      .first()
      .evaluate((element, name) => {
        const [r, g, b] = getComputedStyle(element)[name].match(/\d+/g).map(Number);
        return (r + g + b) / 3;
      }, property);
  expect(await lightness('body', 'backgroundColor')).toBeGreaterThan(200);
  expect(await lightness('#page-title', 'color')).toBeLessThan(90);
  await screenshot('daily-zh-dark-preference');
  await page.locator('#open-iot').click();
  if (!baseline) await expect(page.getByRole('heading', { name: '智能仪表读数' })).toBeVisible();
  await expect(page.locator('.iot-device-card')).toHaveCount(2);
  expect(await lightness('#iot-dialog', 'backgroundColor')).toBeGreaterThan(200);
  expect(await lightness('.iot-reading', 'color')).toBeLessThan(160);
  await screenshot('meter-fleet-zh-dark-preference');
  await page.locator('[data-close-dialog="iot-dialog"]').click();
  await page.locator('#open-graphs').click();
  await expect(page.locator('#graphs-dialog')).toBeVisible();
  expect(await lightness('#graphs-dialog', 'backgroundColor')).toBeGreaterThan(200);
  await screenshot('graphs-zh-dark-preference');
  expect(errors).toEqual([]);
});
