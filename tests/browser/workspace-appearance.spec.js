import { join } from 'node:path';
import { test, expect, modernWorkspace } from './fixtures.js';
import { excelWorkspace } from '../fixtures/excel-periods.mjs';

test('signed-in workspace stays light under a dark system preference', async ({ page }, info) => {
  // This visual scenario includes both dialog views and six gas card screenshots.
  test.setTimeout(60000);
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
  let liveReady = false;
  let trendReady = true;
  await page.route('**/api/iot-watch**', (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (route.request().method() === 'POST')
      return route.fulfill({
        json: { live_until_utc: Date.parse(timestamp) / 1000 + 45, live_interval_seconds: 2 },
      });
    if (query.has('hours')) {
      const hours = Number(query.get('hours'));
      const hour = 3600000;
      const start = Date.parse(timestamp) - hours * hour;
      let volume = 720;
      const checkpoints = [{ hour: new Date(start).toISOString(), standard_volume_nm3: '720' }];
      const consumption = Array.from({ length: hours }, (_, index) => {
        const amount = +(
          11 +
          6 * Math.sin(index / 3) +
          2 * Math.cos(index * 2) +
          (index % 3)
        ).toFixed(3);
        volume += amount;
        const missing = index % 29 === 8 || index === hours - 4;
        if (!missing) {
          checkpoints.push({
            hour: new Date(start + (index + 1) * hour).toISOString(),
            standard_volume_nm3: volume.toFixed(3),
          });
        }
        return [8, 9].includes(index % 29) || [hours - 4, hours - 3].includes(index)
          ? null
          : String(amount);
      });
      return route.fulfill({
        json: {
          hours,
          start: new Date(start).toISOString(),
          consumption_nm3: consumption,
          checkpoints,
        },
      });
    }
    if (query.has('trend')) {
      const hours = Number(query.get('trend'));
      const start = Date.parse(timestamp) - hours * 3600000;
      const interval = 300000;
      const points = Array.from({ length: hours * 12 }, (_, index) => ({
        at: new Date(start + index * interval).toISOString(),
        standard_flow_nm3h: (13 + 4 * Math.sin(index / 20) + 1.6 * Math.cos(index / 7)).toFixed(3),
      })).filter((_, index) => index % 47 < 42);
      return route.fulfill({
        json: trendReady
          ? {
              ready: true,
              interval_seconds: 300,
              start: new Date(start - 65000).toISOString(),
              end: new Date(Date.parse(timestamp) - 65000).toISOString(),
              points,
            }
          : { ready: false, interval_seconds: 300, points: [] },
      });
    }
    return route.fulfill({
      json: {
        latest: liveReady
          ? {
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
            }
          : null,
        live_interval_seconds: 2,
        contact_at: timestamp,
        server_time: timestamp,
      },
    });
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
    // Brand bar above a tab bar; brand, tabs and page title share the left edge and the
    // utilities and Save share the right edge.
    const [header, brand, logo, tabs, tools, save, title] = await Promise.all(
      [
        '.site-header',
        '.site-header .brand',
        '.site-header .brand img',
        '.shell-tabs',
        '.header-tools',
        '#save-report',
        '.page-heading h1',
      ].map(box),
    );
    expect(Math.abs(brand.y + brand.height / 2 - (header.y + header.height / 2))).toBeLessThan(4);
    expect(logo.height).toBeGreaterThanOrEqual(38);
    expect(Math.abs(tabs.y - (header.y + header.height))).toBeLessThan(2);
    expect(Math.abs(tools.x + tools.width - (save.x + save.width))).toBeLessThan(2);
    expect(Math.abs(brand.x - title.x)).toBeLessThan(6);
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
  // Smart Meter Reading is a page of the workspace, not a floating window: it sits in the
  // document flow under the tab bar and its heading holds the whole title.
  const [dialogBox, headerBox, titleBox, tabsBox] = await Promise.all(
    ['#iot-dialog', '#iot-dialog > header', '#iot-title', '.shell-tabs'].map(box),
  );
  expect(await page.locator('#iot-dialog').evaluate((el) => getComputedStyle(el).position)).toBe(
    'static',
  );
  expect(dialogBox.y).toBeGreaterThanOrEqual(tabsBox.y + tabsBox.height - 1);
  expect(titleBox.y).toBeGreaterThanOrEqual(headerBox.y);
  expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(headerBox.y + headerBox.height);
  const card = page.locator('.iot-group-flow .iot-device-card');
  const gauge = card.locator('.iot-gauge');
  await expect(card.getByRole('button', { name: 'Gas readings' })).toHaveCount(0);
  await expect(gauge).toHaveAttribute('data-state', 'unknown');
  await expect(gauge.locator('.iot-gauge-value')).toHaveText('--');
  await expect(gauge.locator('.iot-gauge-range')).toHaveText('Scale 0–50 Nm³/h');
  for (const selector of ['.iot-gauge-fill', '.iot-gauge-glow']) {
    const gap = await gauge
      .locator(selector)
      .evaluate((path) => parseFloat(getComputedStyle(path).strokeDasharray.split(',')[1]));
    expect(gap).toBeGreaterThan(100);
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
  const sweepFrames = gauge.evaluate((dial) => {
    const fill = dial.querySelector('.iot-gauge-fill');
    const offsets = new Set();
    const deadline = performance.now() + 7000;
    return new Promise((resolve) => {
      function frame(now) {
        if (dial.classList.contains('sweeping'))
          offsets.add(getComputedStyle(fill).strokeDashoffset);
        else if (offsets.size || now >= deadline) return resolve([...offsets]);
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    });
  });
  liveReady = true;
  await expect(gauge).toHaveAttribute('data-state', 'live');
  await expect(gauge.locator('.iot-gauge-value')).toHaveText('14.625');
  expect((await sweepFrames).length).toBeGreaterThan(2);
  const sheet = async (target, name) => {
    await target.evaluate((element) => {
      const dialog = element.closest('dialog');
      const height = dialog.querySelector('header').getBoundingClientRect().height;
      dialog.scrollTop +=
        element.getBoundingClientRect().top - dialog.getBoundingClientRect().top - height - 12;
    });
    const prefix = info.project.name + '-' + page.viewportSize().width + '-';
    const file = prefix + name + '.png';
    const dir = process.env.IOT_GAS_SCREENSHOT_DIR;
    await page.screenshot({ path: dir ? join(dir, file) : info.outputPath(file), scale: 'css' });
  };
  const hours = card.getByRole('group', { name: 'Hourly consumption' });
  const trend = card.getByRole('group', { name: 'Flow rate' });
  const chart = card.getByRole('img', { name: /Hourly consumption/ });
  const rate = card.getByRole('img', { name: /Flow rate/ });
  const records = card.getByRole('region', { name: 'Hourly records' });
  const assertMetricLayout = async () => {
    expect(
      await gauge.locator('.iot-gauge-value').evaluate((value) => {
        const text = document.createRange();
        text.selectNodeContents(value);
        return text.getClientRects().length;
      }),
    ).toBe(1);
    const metric = card.locator('.iot-gas-metrics');
    await expect(metric.locator('dt')).toHaveText([
      'Actual flow',
      'Pressure',
      'Temperature',
      'Standard total',
    ]);
    expect(
      await metric.evaluate((strip) =>
        [...strip.querySelectorAll('dd')].every(
          ({ firstElementChild: value, lastElementChild: unit }) => {
            const name = value.getBoundingClientRect();
            const suffix = unit.getBoundingClientRect();
            return (
              value.scrollWidth <= value.clientWidth + 1 &&
              name.right <= suffix.left &&
              Math.abs(name.bottom - suffix.bottom) < 6
            );
          },
        ),
      ),
    ).toBe(true);
  };
  await assertMetricLayout();
  for (const ranges of [hours, trend]) {
    for (const button of await ranges.getByRole('button').all()) {
      expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(
        info.project.name === 'mobile' ? 44 : 36,
      );
    }
  }
  await sheet(card, 'live');
  await expect(chart).toHaveAttribute('aria-label', /24 h.*Measured total/);
  await sheet(hours.locator('..'), 'hourly-24h');
  await hours.getByRole('button', { name: '7 d' }).click();
  await expect(chart).toHaveAttribute('aria-label', /7 d.*Measured total/);
  await expect(records.locator('tbody tr')).toHaveCount(168);
  await expect(card.getByText('168 hours · newest first')).toBeVisible();
  await sheet(hours.locator('..'), 'hourly-7d');
  await hours.getByRole('button', { name: '14 d' }).click();
  await expect(records.locator('tbody tr')).toHaveCount(336);
  await expect(card.getByText('336 hours · newest first')).toBeVisible();
  expect(
    await records.evaluate((wrap) => {
      const head = wrap.querySelector('th');
      const before = head.getBoundingClientRect();
      wrap.scrollTop = 80;
      wrap.scrollLeft = 80;
      const after = head.getBoundingClientRect();
      const result = {
        height: wrap.clientHeight,
        x: after.x - before.x,
        y: after.y - before.y,
        verticalScroll: wrap.scrollTop,
        horizontalScroll: wrap.scrollLeft,
      };
      wrap.scrollTop = wrap.scrollLeft = 0;
      return result;
    }),
  ).toEqual({
    height: 360,
    x: 0,
    y: 0,
    verticalScroll: 80,
    horizontalScroll: info.project.name === 'mobile' ? 80 : 0,
  });
  await expect(chart).toHaveAttribute('aria-label', /14 d.*Measured total/);
  expect(
    await chart.evaluate(
      (svg) => svg.parentElement.scrollWidth <= svg.parentElement.clientWidth + 1,
    ),
  ).toBe(true);
  await hours.getByRole('button', { name: '24 h' }).click();
  await expect(records.locator('tbody tr')).toHaveCount(24);
  await trend.getByRole('button', { name: '24 h' }).click();
  await expect(rate).toHaveAttribute('aria-label', /24 h.*Peak/);
  const data = await rate.locator('path.iot-gas-trend-line').getAttribute('d');
  expect(data.match(/M/g).length).toBeGreaterThan(1);
  await sheet(trend.locator('..'), 'trend-24h');
  if (info.project.name === 'mobile') {
    const hit = rate.locator('rect[fill="transparent"]');
    await hit.tap({ position: { x: 18, y: 30 } });
    await expect(rate.locator('..').locator('.iot-gas-tooltip')).toContainText(/WIB.*Nm³\/h/);
  }
  trendReady = false;
  await trend.getByRole('button', { name: '7 d' }).click();
  await expect(card.getByText('5-minute history is not set up yet')).toBeVisible();
  await expect(trend).toHaveAttribute('aria-disabled', 'true');
  await expect(trend.getByRole('button', { name: '24 h' })).toBeDisabled();
  await expect(rate).toHaveCount(0);
  await sheet(trend.locator('..'), 'trend-not-ready');
  await sheet(records.locator('..').locator('..'), 'records');
  expect(
    await page.evaluate(() => {
      const fits = (element) => element.scrollWidth <= element.clientWidth + 1;
      return [
        document.documentElement,
        ...document.querySelectorAll(
          '#iot-dialog, .iot-group-flow .iot-device-card, .iot-gas-chart',
        ),
      ].every(fits);
    }),
  ).toBe(true);
  if (info.project.name === 'desktop') {
    await page.setViewportSize({ width: 1024, height: 768 });
    await assertMetricLayout();
    await sheet(card, 'live');
    await hours.getByRole('button', { name: '7 d' }).click();
    await expect(records.locator('tbody tr')).toHaveCount(168);
    await sheet(records.locator('..').locator('..'), 'records');
    await page.setViewportSize({ width: 1440, height: 900 });
  }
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
  // The page is transparent over the light workspace canvas.
  expect(
    await page.locator('#iot-dialog').evaluate((el) => getComputedStyle(el).backgroundColor),
  ).toBe('rgba(0, 0, 0, 0)');
  expect(await lightness('body', 'backgroundColor')).toBeGreaterThan(200);
  expect(await lightness('.iot-reading', 'color')).toBeLessThan(160);
  await screenshot('meter-fleet-zh-dark-preference');
  await page.locator('[data-close-dialog="iot-dialog"]').click();
  await page.locator('#open-graphs').click();
  await expect(page.locator('#graphs-dialog')).toBeVisible();
  // Graphs is a page over the light canvas; its chart cards stay white.
  expect(
    await page.locator('#graphs-dialog').evaluate((el) => getComputedStyle(el).backgroundColor),
  ).toBe('rgba(0, 0, 0, 0)');
  expect(await lightness('.graph-filter-bar', 'backgroundColor')).toBeGreaterThan(200);
  await screenshot('graphs-zh-dark-preference');
  expect(errors).toEqual([]);
});
