import {
  test,
  expect,
  testUser,
  mockUser,
  mockTime,
  pageErrors,
  openSignIn,
  announceAccountChange,
  hideTab,
  mockMeters,
  powerMeter,
  submitSignIn,
} from './fixtures.js';
import { readFile } from 'node:fs/promises';
import { draftMessages } from '../../i18n/accounts.js';

const operator = testUser('r-operator');
const downloadText = async (download) => readFile(await download.path(), 'utf8');

test('Smart Meter Reading supports a protected direct URL and a clear disabled state without device credentials', async ({
  page,
}) => {
  const state = await setup(page);
  let reads = 0;
  await mockMeters(page, () => {
    reads++;
    return { enabled: false };
  });
  await page.goto('/iot-power-meter-reading');
  await expect(page.locator('#iot-dialog')).toBeVisible();
  await expect(page.locator('#iot-status')).toContainText('not enabled');
  await expect(page.locator('#iot-auto')).not.toBeChecked();
  await expect(page.locator('#iot-schedule')).toContainText('08:00');
  await expect(page.locator('#iot-data')).toHaveText('');
  await page.locator('[data-close-dialog="iot-dialog"]').click();
  await expect(page).toHaveURL(/\/app$/);
  expect(reads).toBe(1);
  expect(state.errors).toEqual([]);
});

test('manual meter read has compact pending feedback and cannot be spammed from UI', async ({
  page,
}) => {
  await setup(page, { role: 'admin' });
  let requests = 0;
  let pending = false;
  let requestedAt = null;
  await mockMeters(page, () => ({
    server_time: new Date().toISOString(),
    connection: { manual_refresh_enabled: true, telemetry_interval_seconds: 600 },
    devices: [
      powerMeter('sample-source', {
        last_received_at: new Date().toISOString(),
        latest_reading: null,
        refresh_pending: pending,
        refresh_requested_at: requestedAt,
        refresh_completed_at: null,
      }),
    ],
  }));
  await page.route('**/api/iot-refresh', (route) => {
    requests++;
    pending = true;
    requestedAt = new Date().toISOString();
    return route.fulfill({ status: 202, json: { queued: true, requested_at: requestedAt } });
  });
  await page.goto('/iot-power-meter-reading');
  const read = page.locator('.iot-read-now');
  await expect(read).toBeEnabled();
  await expect(read).toContainText('Read now');
  await read.click();
  await expect(read).toHaveAttribute('data-state', 'pending');
  await expect(read).toBeDisabled();
  await read.evaluate((button) => button.click());
  expect(requests).toBe(1);
  await page.locator('[data-close-dialog="iot-dialog"]').click();
  await expect(page.locator('#iot-data')).toHaveText('');
});

test('an open meter panel repaints the last accepted transport on status refresh', async ({
  page,
}) => {
  await setup(page);
  const time = '2026-12-16T01:00:02Z';
  await page.clock.install({ time: new Date(time) });
  let statusPolls = 0;
  await mockMeters(page, (query) => {
    const statusOnly = query.has('status_only');
    if (statusOnly) statusPolls++;
    return {
      server_time: time,
      connection: { gateway_ready: true },
      devices: [
        powerMeter('transport-card', {
          last_received_at: time,
          last_transport: statusOnly && statusPolls === 1 ? 'lora' : 'wifi',
          last_gateway_id: statusOnly ? 'gateway_test' : null,
          lora_gateway_id: 'gateway_test',
          lora_node_id: 2,
          gateway_display_name: 'Test Gateway',
        }),
      ],
    };
  });
  await page.goto('/iot-power-meter-reading');
  const dialog = page.locator('#iot-dialog');
  await expect(dialog.getByText('Last accepted transport · Wi-Fi')).toBeVisible();
  await page.locator('#iot-auto').check();
  await page.clock.fastForward(61000);
  await expect(
    dialog.getByText('Last accepted transport · LoRa via Test Gateway, node 2'),
  ).toBeVisible();
  await page.clock.fastForward(61000);
  await expect(dialog.getByText('Last accepted transport · Wi-Fi')).toBeVisible();
  expect(statusPolls).toBe(2);
});

test('a card that only its Gateway hears says so, without a newer reading', async ({ page }) => {
  await setup(page, { role: 'admin' });
  const time = '2026-12-16T01:00:02Z';
  const old = '2026-12-16T00:20:00Z';
  await page.clock.install({ time: new Date(time) });
  let heard = '2026-12-16T00:59:52Z';
  await mockMeters(page, () => ({
    server_time: time,
    connection: {
      gateway_ready: true,
      manual_refresh_enabled: true,
      telemetry_interval_seconds: 600,
    },
    devices: [
      powerMeter('gateway-card', {
        last_received_at: old,
        last_transport: 'lora',
        last_gateway_id: 'gateway_test',
        lora_gateway_id: 'gateway_test',
        lora_node_id: 2,
        gateway_display_name: 'Test Gateway',
        gateway_contact_at: heard,
        latest_reading: {
          captured_at: old,
          received_at: old,
          readings: { active_energy_kwh: '12' },
        },
      }),
    ],
  }));
  await page.goto('/iot-power-meter-reading');
  const card = page.locator('[data-iot-device="gateway-card"]');
  const badge = card.locator('.iot-card-heading .iot-presence').first();
  await expect(badge).toHaveText('Connected through Gateway');
  await expect(badge).toHaveAttribute('data-state', 'gateway');
  await expect(card.locator('.iot-sample .iot-presence')).toHaveText('Stale');
  await expect(card.locator('.iot-sample time')).toHaveText('40 min. ago');
  await expect(card.locator('.iot-read-now')).toBeDisabled();
  await expect(card.locator('.iot-read-now')).toHaveAttribute('title', /direct Wi-Fi/);
  await card.getByText('Device details', { exact: true }).click();
  await expect(card.getByText(/^Last heard by the Gateway · /)).toBeVisible();
  // The page keeps ageing the contact between two checks.
  await page.clock.fastForward(175000);
  await expect(badge).toHaveText('Offline');
  heard = null;
  await page.locator('#iot-refresh').click();
  await expect(card).toContainText('Offline');
  await expect(card.getByText(/^Last heard by the Gateway/)).toHaveCount(0);
});

test('an admin Gateway card shows reported diagnostics, including zero and unbound nodes', async ({
  page,
}) => {
  await setup(page, { role: 'admin' });
  await mockMeters(page, () => ({
    server_time: '2026-12-16T01:00:02Z',
    connection: { gateway_ready: true },
    gateways: [
      {
        gateway_id: 'gateway_test',
        active: true,
        nodes: [],
        diagnostics: {
          rejected_records: 0,
          last_rejected_code: null,
          last_rejected_event_id: 'test_event',
          lost_records: 3,
          candidates_unavailable: true,
        },
        node_diagnostics: [{ lora_node_id: 2, quota_not_admitted: 4, quarantined_records: 1 }],
      },
    ],
  }));
  await page.goto('/iot-power-meter-reading');
  const card = page.locator('[data-iot-gateway="gateway_test"]');
  await expect(card.getByRole('heading', { name: 'Sync diagnostics' })).toBeVisible();
  await expect(card.getByText('Rejected · 0')).toBeVisible();
  await expect(card.getByText('Last rejected event ID · test_event')).toBeVisible();
  await expect(card.getByText('Last rejection code')).toHaveCount(0);
  await expect(card.getByText('Lost · 3')).toBeVisible();
  await expect(card.getByText('Card candidates unavailable')).toBeVisible();
  const node = card.getByRole('listitem').filter({ hasText: 'Node 2' });
  await expect(node).toContainText('Quota refusals · 4');
  await expect(node).toContainText('Quarantined · 1');
});

test('Smart Meter Reading never fetches private telemetry before login', async ({ page }) => {
  await setup(page, { signedIn: false });
  let reads = 0;
  await mockMeters(page, () => {
    reads++;
    return {};
  });
  await page.goto('/iot-power-meter-reading');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('#iot-dialog')).not.toBeVisible();
  expect(reads).toBe(0);
});

for (const outcome of ['sync-on', 'sync-off', 'expired']) {
  const stopAuto = outcome !== 'sync-on';
  test(
    'ten-minute reading sync resolves a pending request: ' + outcome,
    async ({ page }, testInfo) => {
      await setup(page, { role: 'admin' });
      await page.clock.install({ time: new Date('2026-11-06T01:00:00Z') });
      let now = Date.parse('2026-11-06T01:00:00Z');
      let full = 0,
        status = 0,
        posts = 0,
        answered = 0,
        pending = false,
        completed = false,
        requested = null;
      page.on('requestfinished', (request) => {
        if (request.url().includes('status_only')) answered++;
      });
      const device = () =>
        powerMeter('timed-node', {
          meter_id: 'warehouse',
          last_received_at: new Date(now).toISOString(),
          refresh_pending: pending,
          refresh_requested_at: requested,
          refresh_completed_at: completed ? new Date(now).toISOString() : null,
        });
      await mockMeters(page, (query) => {
        const light = query.has('status_only');
        if (light) status++;
        else full++;
        const d = device();
        if (!light)
          d.latest_reading = {
            captured_at: new Date(now).toISOString(),
            readings: {
              active_energy_kwh: completed ? '456.789999' : '123.456789',
              current_a: '1.234567',
            },
          };
        return {
          status_only: light,
          server_time: new Date(now).toISOString(),
          connection: { manual_refresh_enabled: true },
          devices: [d],
        };
      });
      await page.route('**/api/iot-refresh', (route) => {
        posts++;
        pending = true;
        requested = new Date(now).toISOString();
        return route.fulfill({ status: 202, json: { queued: true, requested_at: requested } });
      });
      await page.goto('/iot-power-meter-reading');
      await expect(page.locator('.iot-reading')).toHaveText('123.457 kWh');
      await expect(page.locator('.iot-device-card')).toContainText('1.235 A');
      await page.locator('#iot-auto').check();
      await expect.poll(() => full).toBe(2);
      // The clock moves only after the page has the answer; its request ends after 20 s.
      await expect(page.locator('#iot-refresh')).toBeEnabled();
      now += 61000;
      await page.clock.fastForward(61000);
      await expect.poll(() => status).toBeGreaterThan(0);
      expect(full).toBe(2);
      await page.locator('.iot-read-now').click();
      await expect(page.locator('.iot-read-now')).toBeDisabled();
      await expect(page.locator('.iot-read-rim')).toHaveCount(1);
      await page.locator('.iot-read-now').evaluate((b) => {
        for (let i = 0; i < 8; i++) b.click();
      });
      expect(posts).toBe(1);
      await page.screenshot({
        path: testInfo.outputPath('iot-readnow.png'),
      });
      if (stopAuto) {
        await expect.poll(() => answered).toBeGreaterThan(1);
        await page.clock.runFor(100);
        await page.locator('#iot-auto').uncheck();
      }
      pending = false;
      completed = outcome !== 'expired';
      const elapsed = completed ? 11000 : 121000;
      now += elapsed;
      await page.clock.fastForward(elapsed);
      await expect(page.locator('.iot-reading')).toHaveText(
        completed ? '456.79 kWh' : '123.457 kWh',
      );
      if (!completed)
        await expect(page.locator('#iot-status')).toHaveText(
          'No new reading received. Check the meter connection.',
        );
      await expect(page.locator('.iot-read-now')).toBeEnabled();
      expect(posts).toBe(1);
      expect(full).toBe(completed ? 3 : 2);
      if (stopAuto) {
        const settled = full + status;
        now += 700000;
        await page.clock.fastForward(700000);
        expect(full + status).toBe(settled);
      }
      await page.locator('[data-close-dialog="iot-dialog"]').click();
      const requests = full + status;
      await page.clock.fastForward(700000);
      expect(full + status).toBe(requests);
    },
  );
}

test('unconfirmed read requests retain a local cooldown and do not claim a received measurement', async ({
  page,
}) => {
  await setup(page, { role: 'admin' });
  await page.clock.install({ time: new Date('2026-11-06T01:00:00Z') });
  let posts = 0;
  await mockMeters(page, () => ({
    server_time: new Date().toISOString(),
    connection: { manual_refresh_enabled: true },
    devices: [
      powerMeter('uncertain', {
        meter_id: 'test',
        last_received_at: new Date().toISOString(),
        refresh_pending: false,
      }),
    ],
  }));
  await page.route('**/api/iot-refresh', (route) => {
    posts++;
    return route.abort('failed');
  });
  await page.goto('/iot-power-meter-reading');
  const button = page.locator('.iot-read-now');
  await button.click();
  await expect(page.locator('#iot-status')).toContainText('not confirmed');
  await expect(button).toBeDisabled();
  await expect(button).toContainText('10s');
  await expect(page.locator('.iot-reading')).toHaveCount(0);
  await button.evaluate((b) => b.click());
  expect(posts).toBe(1);
  await page.clock.fastForward(11000);
  await expect(button).toBeEnabled();
});

test('Smart Meter Reading renders exact received values as text and filters event kinds', async ({
  page,
}) => {
  const state = await setup(page);
  const requests = [];
  await mockMeters(page, (query) => {
    requests.push(query.get('event_type'));
    return {
      devices: [powerMeter('test-source', { last_received_at: '2026-11-01T01:00:03Z' })],
      readings: [
        {
          device_id: 'test-source',
          event_id: 'sample-1',
          captured_at: '2026-11-01T01:00:00Z',
          received_at: '2026-11-01T01:00:03Z',
          event_type: 'checkpoint',
          payload: { readings: { active_energy_kwh: '123.000001' } },
        },
      ],
    };
  });
  await page.goto('/iot-power-meter-reading');
  await expect(page.locator('#iot-data')).toContainText('123 kWh');
  await page.locator('#iot-kind').selectOption('checkpoint');
  await expect.poll(() => requests.at(-1)).toBe('checkpoint');
  expect(await page.locator('#iot-data input[type="password"]').count()).toBe(0);
  expect(state.errors).toEqual([]);
});
test('diagnostic meter cards show latest kWh and phase currents while operator controls stay hidden', async ({
  page,
}, testInfo) => {
  const state = await setup(page);
  await mockMeters(page, () => ({
    connection: { manual_refresh_enabled: true, card_management_ready: true },
    devices: [
      {
        device_id: 'synthetic-source',
        plant: 'UNILAND',
        meter_id: 'custom-meter',
        meter_profile: 'custom',
        active: true,
        last_received_at: '2026-11-01T01:00:03Z',
        latest_reading: {
          captured_at: '2026-11-01T01:00:00Z',
          readings: {
            active_energy_kwh: '123.000001',
            current_l1_a: '12.01',
            current_l2_a: '11.9',
            current_l3_a: '0',
          },
        },
      },
    ],
  }));
  await page.goto('/iot-power-meter-reading');
  await expect(page.locator('.iot-device-card')).toContainText('123 kWh');
  await expect(page.locator('.iot-device-card')).toContainText('L1 12.01 A · L2 11.9 A · L3 0 A');
  await expect(page.locator('#iot-management')).not.toBeVisible();
  await expect(page.locator('#iot-archived-control')).not.toBeVisible();
  await expect(page.locator('#iot-device-form')).not.toBeVisible();
  await expect(page.locator('.iot-device-card button')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('iot-current.png') });
  expect(state.errors).toEqual([]);
});

test('device presence is independent of readings, expires without refreshing and fails to unverified on API errors', async ({
  page,
}, testInfo) => {
  const state = await setup(page);
  await page.clock.install({ time: new Date('2026-11-05T02:00:00Z') });
  let fail = false,
    reads = 0;
  await page.route('**/api/iot-readings?**', (route) => {
    reads++;
    if (fail) return route.fulfill({ status: 503, json: { error: 'NOT_CONFIGURED' } });
    return route.fulfill({
      json: {
        enabled: true,
        server_time: '2026-11-05T02:00:00Z',
        readings: [],
        devices: [
          powerMeter('connected-node', {
            meter_id: 'warehouse',
            last_received_at: '2026-11-05T02:00:00Z',
            latest_reading: null,
          }),
          powerMeter('unseen-node', {
            plant: 'UNILAND',
            meter_id: 'other',
            last_received_at: null,
            latest_reading: null,
          }),
          powerMeter('disabled-node', {
            meter_id: 'old',
            active: false,
            last_received_at: '2026-11-05T02:00:00Z',
            latest_reading: null,
          }),
        ],
      },
    });
  });
  await page.goto('/iot-power-meter-reading');
  // The presence badge carries data-state. The Gateway transport chip shares its style and
  // stays hidden while Gateway support is off.
  const presence = '.iot-presence[data-state]';
  const connected = page.locator('.iot-device-card').filter({ hasText: 'connected-node' });
  await expect(connected.locator(presence)).toHaveText('Connected');
  await expect(connected.locator('.iot-presence:not([data-state])')).toBeHidden();
  await expect(connected).toContainText('No readings received yet.');
  await expect(connected.locator('.iot-reading')).toHaveCount(0);
  await page.clock.setSystemTime(new Date('2001-01-01T00:00:00Z'));
  await expect(connected.locator(presence)).toHaveText('Connected');
  await expect(
    page.locator('.iot-device-card').filter({ hasText: 'unseen-node' }).locator(presence),
  ).toHaveText('Unverified');
  await expect(
    page.locator('.iot-device-card').filter({ hasText: 'disabled-node' }).locator(presence),
  ).toHaveText('Disabled');
  await page.screenshot({ path: testInfo.outputPath('iot-presence.png') });
  await page.clock.fastForward(181000);
  await expect(connected.locator(presence)).toHaveText('Offline');
  expect(reads).toBe(1);
  await page.locator('#iot-refresh').click();
  await expect(connected.locator(presence)).toHaveText('Connected');
  fail = true;
  await page.clock.fastForward(10010);
  await page.locator('#iot-refresh').click();
  await expect(page.locator('#iot-status')).toContainText('could not be loaded');
  await expect(connected.locator(presence)).toHaveText('Unverified');
  await page.locator('[data-close-dialog="iot-dialog"]').click();
  await page.clock.fastForward(300000);
  await expect(page.locator('#iot-data')).toBeEmpty();
  expect(state.errors).toEqual([]);
});

test('admin manages card names, repeatable connection JSON and reversible removal without report writes', async ({
  page,
}, testInfo) => {
  const state = await setup(page, { role: 'admin' });
  const requests = [];
  let device;
  let reportWrites = 0;
  const key = 'k'.repeat(43);
  await page.route('**/api/reports', (route) => {
    if (route.request().method() === 'POST') reportWrites++;
    return route.fulfill({ json: { reports: [] } });
  });
  await mockMeters(page, (query) => ({
    devices: device && (!device.archived_at || query.has('include_archived')) ? [device] : [],
    connection: {
      schema_version: 1,
      endpoint: 'https://iot.example.com/api/iot-ingest',
      card_management_ready: true,
    },
  }));
  await page.route('**/api/iot-devices', (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    if (body.action === 'create') device = { ...body, active: true, last_received_at: null };
    if (body.action === 'update') device.display_name = body.display_name;
    if (body.action === 'delete') {
      device.archived_at = '2026-11-07T01:00:00Z';
      device.active = false;
    }
    if (body.action === 'restore') device.archived_at = null;
    if (body.action === 'rotate') device.active = true;
    return route.fulfill({
      status: body.action === 'create' ? 201 : 200,
      json: {
        device,
        ...(['create', 'rotate'].includes(body.action) ? { credential: key } : {}),
        connection: { schema_version: 1, endpoint: 'https://iot.example.com/api/iot-ingest' },
      },
    });
  });
  await page.goto('/iot-power-meter-reading');
  await page.locator('#iot-add').click();
  const profileOptions = page.locator('#iot-node-profiles');
  await expect(profileOptions.locator('option[value="schneider-pm5100-dr"]')).toHaveCount(1);
  await expect(profileOptions.locator('option[value="schneider-pm5100"]')).toHaveCount(0);
  await page.locator('#iot-plant').selectOption('UNILAND');
  await page.locator('#iot-source-id').fill('custom-lora-source');
  await page.locator('#iot-meter-id').fill('custom-warehouse');
  await page.locator('#iot-profile').fill('fort');
  await page.locator('#iot-device-form button[type="submit"]').click();
  await expect(page.locator('#iot-credential')).toBeVisible();
  await expect(page.locator('#iot-key')).toHaveValue(key);
  await expect(page.locator('#iot-endpoint')).toHaveValue('https://iot.example.com/api/iot-ingest');
  await expect(page.locator('.iot-device-card')).toContainText('custom-warehouse / fort');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#iot-config-download').click(),
  ]);
  expect(download.suggestedFilename()).toBe('iot_credentials.local.h');
  const config = await downloadText(download);
  expect(config).toContain('#define IOT_DEV_ENDPOINT "https://iot.example.com/api/iot-ingest"');
  expect(config).toContain('#define IOT_DEV_BEARER "' + key + '"');
  expect(requests).toEqual([
    {
      action: 'create',
      plant: 'UNILAND',
      device_id: 'custom-lora-source',
      meter_id: 'custom-warehouse',
      meter_profile: 'fort',
    },
  ]);
  expect(
    await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })),
  ).not.toContain(key);
  await page.locator('#iot-key-dismiss').click();
  await expect(page.locator('#iot-key')).toHaveValue('');
  await expect(page.locator('#iot-config-download')).toBeDisabled();
  const card = page.locator('.iot-device-card');
  await expect(card.locator('[data-iot-action="config"]')).toBeEnabled();
  const [jsonDownload] = await Promise.all([
    page.waitForEvent('download'),
    card.locator('[data-iot-action="config"]').click(),
  ]);
  const details = await downloadText(jsonDownload);
  expect(JSON.parse(details).device_id).toBe('custom-lora-source');
  expect(details).not.toContain(key);
  await card.locator('[data-iot-action="edit"]').click();
  await expect(page.locator('#iot-source-id')).toHaveAttribute('readonly', '');
  await page.locator('#iot-display-name').fill('仓库 <img src=x>');
  await page.locator('#iot-submit').click();
  await expect(card).toContainText('仓库 <img src=x>');
  await expect(card.locator('img')).toHaveCount(0);
  expect(requests.at(-1)).toEqual({
    action: 'update',
    device_id: 'custom-lora-source',
    display_name: '仓库 <img src=x>',
  });
  page.once('dialog', (d) => d.accept());
  await card.locator('[data-iot-action="delete"]').click();
  await expect(card).toHaveCount(0);
  await page.locator('#iot-show-archived').check();
  await expect(card).toContainText('仓库 <img src=x>');
  page.once('dialog', (d) => d.accept());
  await card.locator('[data-iot-action="restore"]').click();
  await expect(card.locator('[data-iot-action="revoke"]')).toBeDisabled();
  await expect(card.locator('[data-iot-action="rotate"]')).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('iot-management.png') });
  await page.locator('[data-close-dialog="iot-dialog"]').click();
  await page.locator('#open-iot').click();
  await expect(page.locator('#iot-key')).toHaveValue('');
  expect(reportWrites).toBe(0);
  expect(state.errors).toEqual([]);
});

test('removed cards delete permanently only after the typed id and password, and an archived id explains itself', async ({
  page,
}, testInfo) => {
  const state = await setup(page, { role: 'admin' });
  const requests = [];
  let devices = [
    {
      device_id: 'flow-02',
      plant: 'JRE',
      meter_id: 'meterflow-02',
      meter_profile: 'custom_profile',
      display_name: 'Building B LPG FLow',
      active: false,
      archived_at: '2026-12-03T09:14:40Z',
      last_received_at: null,
    },
  ];
  let reportWrites = 0;
  await page.route('**/api/reports', (route) => {
    if (route.request().method() === 'POST') reportWrites++;
    return route.fulfill({ json: { reports: [] } });
  });
  await mockMeters(page, (query) => ({
    devices: devices.filter((d) => !d.archived_at || query.has('include_archived')),
    connection: {
      schema_version: 1,
      endpoint: 'https://iot.example.com/api/iot-ingest',
      card_management_ready: true,
      purge_ready: true,
    },
  }));
  let wrongPassword = true;
  await page.route('**/api/iot-devices', (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    if (body.action === 'create' && devices.some((d) => d.device_id === body.device_id))
      return route.fulfill({ status: 409, json: { error: 'DEVICE_ID_ARCHIVED' } });
    if (body.action === 'purge' && wrongPassword) {
      wrongPassword = false;
      return route.fulfill({ status: 401, json: { error: 'IOT_PURGE_PASSWORD_FAILED' } });
    }
    if (body.action === 'purge') {
      devices = devices.filter((d) => d.device_id !== body.device_id);
      return route.fulfill({ json: { purged: { device_id: body.device_id, readings: 0 } } });
    }
    return route.fulfill({ status: 500, json: { error: 'UNEXPECTED' } });
  });
  await page.goto('/iot-power-meter-reading');
  // Re-using the id of a removed card explains where it is.
  await page.locator('#iot-add').click();
  await page.locator('#iot-plant').selectOption('UNILAND');
  await page.locator('#iot-source-id').fill('flow-02');
  await page.locator('#iot-meter-id').fill('meterflow-02');
  await page.locator('#iot-profile').fill('custom_profile');
  await page.locator('#iot-device-form button[type="submit"]').click();
  await expect(page.locator('#iot-manage-status')).toContainText('Show removed cards');
  const card = page.locator('.iot-device-card');
  await expect(card).toHaveCount(0);
  await page.locator('#iot-show-archived').check();
  await expect(card).toContainText('Building B LPG FLow');
  // Active-only actions are absent; Delete permanently appears beside Restore.
  await expect(card.locator('[data-iot-action="delete"]')).toHaveCount(0);
  await card.locator('[data-iot-action="purge"]').click();
  const confirm = page.locator('#meter-config-confirm');
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('Delete flow-02 permanently');
  await expect(confirm).toContainText('cannot be undone');
  const submit = confirm.locator('button[type="submit"]');
  const typed = confirm.locator('input[type="text"]');
  const secret = confirm.locator('input[type="password"]');
  await expect(typed).toBeFocused();
  await secret.fill('typed only in this test');
  await expect(submit).toBeDisabled();
  await typed.fill('FLOW-02');
  await expect(submit).toBeDisabled();
  await typed.fill('flow-02');
  await expect(submit).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('iot-purge.png') });
  // Cancel sends nothing.
  await confirm.locator('button[type="button"]').click();
  await expect(confirm).toHaveCount(0);
  expect(requests.filter((r) => r.action === 'purge')).toEqual([]);
  // A wrong password reports the reason and keeps the card.
  await card.locator('[data-iot-action="purge"]').click();
  await confirm.locator('input[type="text"]').fill('flow-02');
  await confirm.locator('input[type="password"]').fill('wrong password');
  await confirm.locator('button[type="submit"]').click();
  await expect(page.locator('#iot-manage-status')).toHaveText('Incorrect password.');
  await expect(card).toHaveCount(1);
  await card.locator('[data-iot-action="purge"]').click();
  await confirm.locator('input[type="text"]').fill('flow-02');
  await confirm.locator('input[type="password"]').fill('typed only in this test');
  await confirm.locator('button[type="submit"]').click();
  await expect(page.locator('#iot-manage-status')).toContainText('flow-02 was deleted permanently');
  await expect(card).toHaveCount(0);
  expect(requests.filter((r) => r.action === 'purge')).toEqual([
    {
      action: 'purge',
      device_id: 'flow-02',
      confirm_device_id: 'flow-02',
      password: 'wrong password',
    },
    {
      action: 'purge',
      device_id: 'flow-02',
      confirm_device_id: 'flow-02',
      password: 'typed only in this test',
    },
  ]);
  expect(
    await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })),
  ).not.toContain('typed only in this test');
  expect(reportWrites).toBe(0);
  expect(state.errors).toEqual([]);
});

test('a card downloads the same private firmware header again without showing the key', async ({
  page,
}, testInfo) => {
  const state = await setup(page, { role: 'admin' });
  const key = 'Q'.repeat(43);
  const requests = [];
  const device = (id, stored) => ({
    device_id: id,
    plant: 'UNILAND',
    meter_id: 'meter' + id,
    meter_profile: 'custom_profile',
    display_name: id === 'flow-01' ? 'Building A LPG Flow' : 'Old power meter',
    active: true,
    archived_at: null,
    last_received_at: null,
    credential_stored: stored,
  });
  await mockMeters(page, () => ({
    devices: [device('flow-01', true), device('pm-old', false)],
    connection: {
      schema_version: 1,
      endpoint: 'https://iot.example.com/api/iot-ingest',
      card_management_ready: true,
      credential_download_ready: true,
    },
  }));
  await page.route('**/api/iot-devices', (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    return route.fulfill({
      json: {
        device: device(body.device_id, true),
        credential: key,
        connection: { schema_version: 1, endpoint: 'https://iot.example.com/api/iot-ingest' },
      },
    });
  });
  await page.goto('/iot-power-meter-reading');
  const stored = page.locator('.iot-device-card').filter({ hasText: 'Building A LPG Flow' });
  const missing = page.locator('.iot-device-card').filter({ hasText: 'Old power meter' });
  await expect(missing.locator('[data-iot-action="header"]')).toBeDisabled();
  await expect(missing).toContainText('no stored key yet');
  const button = stored.locator('[data-iot-action="header"]');
  await expect(button).toBeEnabled();
  await expect(stored.locator('[data-iot-action="config"]')).toBeEnabled();
  const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(file.suggestedFilename()).toBe('iot_credentials.local.h');
  const header = await downloadText(file);
  expect(header).toContain('#define IOT_DEV_DEVICE_ID "flow-01"');
  expect(header).toContain('#define IOT_DEV_METER_ID "meterflow-01"');
  expect(header).toContain('#define IOT_DEV_ENDPOINT "https://iot.example.com/api/iot-ingest"');
  expect(header).toContain('#define IOT_DEV_BEARER "' + key + '"');
  expect(requests).toEqual([{ action: 'credential', device_id: 'flow-01' }]);
  await expect(page.locator('#iot-manage-status')).toContainText('flow-01');
  // The key never appears on screen or in browser storage.
  await expect(page.locator('#iot-credential')).toBeHidden();
  await expect(page.locator('#iot-key')).toHaveValue('');
  expect(await page.locator('body').innerText()).not.toContain(key);
  expect(
    await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })),
  ).not.toContain(key);
  await page.screenshot({ path: testInfo.outputPath('iot-header.png') });
  expect(state.errors).toEqual([]);
});

test('an open admin editor follows database readiness and keeps real typed name input and firmware IDs', async ({
  page,
}) => {
  const state = await setup(page, { role: 'admin' });
  let ready = false,
    writes = 0;
  await mockMeters(page, () => ({
    connection: {
      endpoint: 'https://iot.example.com/api/iot-ingest',
      card_management_ready: ready,
    },
  }));
  await page.route('**/api/iot-devices', (route) => {
    writes++;
    return route.fulfill({ status: 503, json: { error: 'IOT_MANAGEMENT_NOT_READY' } });
  });
  await page.goto('/iot-power-meter-reading');
  await page.locator('#iot-add').click();
  const name = page.locator('#iot-display-name');
  await expect(name).toBeDisabled();
  await page.locator('#iot-source-id').fill('keyboard-source');
  await page.locator('#iot-meter-id').fill('meter-1');
  await page.locator('#iot-profile').fill('schneider-pm5100-dr');
  ready = true;
  await page.locator('#iot-kind').selectOption('telemetry');
  await expect(name).toBeEnabled();
  await name.click();
  await name.pressSequentially('Warehouse Meter 7');
  await expect(name).toHaveValue('Warehouse Meter 7');
  await expect(name).toBeFocused();
  await expect(page.locator('#iot-device-form')).toBeVisible();
  await expect(page.locator('#iot-source-id')).toHaveValue('keyboard-source');
  await expect(page.locator('#iot-plant')).toHaveValue('JRE');
  ready = false;
  await page.locator('#iot-kind').selectOption('checkpoint');
  await expect(name).toBeDisabled();
  await expect(name).toHaveValue('Warehouse Meter 7');
  ready = true;
  await page.locator('#iot-kind').selectOption('');
  await expect(name).toBeEnabled();
  await expect(name).toHaveValue('Warehouse Meter 7');
  await expect(page.locator('#iot-meter-id')).toHaveValue('meter-1');
  await expect(page.locator('#iot-profile')).toHaveValue('schneider-pm5100-dr');
  await page.locator('#iot-cancel').click();
  expect(writes).toBe(0);
  expect(state.errors).toEqual([]);
});

test('closing diagnostics while a key request is pending discards late private responses', async ({
  page,
}) => {
  const state = await setup(page, { role: 'admin' });
  let release,
    started = false;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  await mockMeters(page, () => ({
    connection: { schema_version: 1, endpoint: 'https://iot.example.com/api/iot-ingest' },
  }));
  await page.route('**/api/iot-devices', async (route) => {
    started = true;
    await pending;
    await route
      .fulfill({
        status: 201,
        json: {
          device: { device_id: 'late-source', meter_id: 'meter', meter_profile: 'profile' },
          credential: 's'.repeat(43),
        },
      })
      .catch(() => {});
  });
  await page.goto('/iot-power-meter-reading');
  await page.locator('#iot-add').click();
  await page.locator('#iot-source-id').fill('late-source');
  await page.locator('#iot-meter-id').fill('meter');
  await page.locator('#iot-profile').fill('profile');
  await page.locator('#iot-device-form button[type="submit"]').click();
  await expect.poll(() => started).toBe(true);
  await expect(page.locator('#iot-device-form button[type="submit"]')).toBeDisabled();
  await page.locator('[data-close-dialog="iot-dialog"]').click();
  release();
  await page.locator('#open-iot').click();
  await expect(page.locator('#iot-status')).toContainText('No devices');
  await expect(page.locator('#iot-credential')).not.toBeVisible();
  await expect(page.locator('#iot-key')).toHaveValue('');
  expect(state.errors).toEqual([]);
});

// A paused clock must not move on before the page has handled the answers it is waiting for:
// the page would start its next timer from the later time.
function watchSettled(page) {
  let open = 0;
  const count = (step) => (request) => {
    if (new URL(request.url()).pathname === '/api/iot-watch') open += step;
  };
  page.on('request', count(1));
  page.on('requestfinished', count(-1));
  page.on('requestfailed', count(-1));
  return async () => {
    await expect.poll(() => open).toBe(0);
    await page.evaluate(
      () =>
        new Promise((done) => {
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = done;
          port2.postMessage(null);
        }),
    );
  };
}

async function setup(
  page,
  { signedIn = true, role = 'operator', passwordRequired = false, delayHistory = false } = {},
) {
  let user = signedIn ? { ...operator, role, mustChangePassword: passwordRequired } : null;
  let release,
    started = false,
    usersRequests = 0,
    graphRequests = 0;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const errors = pageErrors(page);
  await mockTime(page, Date.UTC(2026, 9, 23, 1));
  await mockUser(page, (body) => {
    if (body?.action === 'logout') user = null;
    if (body?.action === 'login')
      user = { ...operator, role, mustChangePassword: passwordRequired };
    if (body?.action === 'changePassword') user = { ...user, mustChangePassword: false };
    return user;
  });
  await page.route('**/api/graphs?**', (route) => {
    graphRequests++;
    return route.fulfill({
      json: { ...Object.fromEntries(new URL(route.request().url()).searchParams), records: [] },
    });
  });
  await page.route('**/api/users', (route) => {
    usersRequests++;
    return route.fulfill({ json: { users: [] } });
  });
  await page.route('**/api/reports?**', async (route) => {
    if (delayHistory && !started) {
      started = true;
      await pending;
    }
    await route.fulfill({ json: { reports: [], hasMore: false } });
  });
  return {
    errors,
    release: () => release(),
    started: () => started,
    usersRequests: () => usersRequests,
    graphRequests: () => graphRequests,
    expire() {
      user = null;
    },
    switchAccount() {
      user = { ...operator, id: 'eb90c39b-1801-4aa4-98f7-bcb591e68c68' };
      return user.id;
    },
  };
}

for (const identityChange of ['session expiry', 'account switch']) {
  test(
    'gas card shows watched samples, stale age, alarms and hourly gaps through ' + identityChange,
    async ({ page }) => {
      const state = await setup(page);
      const settled = watchSettled(page);
      const captured = '2026-12-01T05:00:00Z';
      let now = Date.parse(captured);
      let pressure;
      let contact = null;
      let hasSample = false;
      let expectedUserId = operator.id;
      await page.clock.install({ time: now });
      await page.clock.pauseAt(now + 1000);
      now += 1000;
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const calls = { posts: 0, samples: 0, chart: [], trend: [] };
      await mockMeters(page, () => ({
        connection: { gas_ready: true, manual_refresh_enabled: false },
        server_time: new Date(now).toISOString(),
        devices: [
          {
            device_id: 'gas_source',
            meter_id: 'gas_meter',
            meter_profile: 'gas-turbine',
            active: true,
            display_name: 'Gas meter',
            last_received_at: captured,
            latest_reading: { captured_at: captured, readings: { standard_volume_nm3: '40' } },
          },
        ],
      }));
      await page.route(
        (url) => url.pathname === '/api/iot-watch',
        (route) => {
          const req = route.request();
          const query = new URL(req.url()).searchParams;
          expect(req.headers()['x-meter-user']).toBe(expectedUserId);
          if (req.method() === 'POST') {
            calls.posts++;
            expect(req.postDataJSON()).toEqual({ device_id: 'gas_source' });
            return route.fulfill({
              json: { live_until_utc: now / 1000 + 45, live_interval_seconds: 2 },
            });
          }
          expect(query.get('device_id')).toBe('gas_source');
          if (query.has('trend')) {
            calls.trend.push(+query.get('trend'));
            return route.fulfill({ json: { ready: false, interval_seconds: 300, points: [] } });
          }
          if (query.has('hours')) {
            const hours = +query.get('hours');
            const start = Date.parse(captured) - hours * 3600000;
            calls.chart.push(hours);
            const first = calls.chart.length > 3 ? '4.000002' : '4.000001';
            return route.fulfill({
              json: {
                start: new Date(start).toISOString(),
                hours,
                consumption_nm3: [first, '0', null, '4', ...Array(hours - 4).fill(null)],
                checkpoints: ['0', first, first, '99999998', '2'].map((value, index) => ({
                  hour: new Date(start + index * 3600000).toISOString(),
                  standard_volume_nm3: value,
                })),
              },
            });
          }
          calls.samples++;
          return route.fulfill({
            json: {
              latest: hasSample
                ? {
                    captured_at: captured,
                    received_at: captured,
                    readings: {
                      standard_volume_nm3: '41',
                      standard_flow_nm3h: '1.234567',
                      actual_flow_m3h: '0',
                      temperature_c: '-1.234567',
                      ...(pressure ? { pressure_kpa: pressure } : {}),
                    },
                    alarms: ['pressure_low', 'link_lost'],
                  }
                : null,
              live_interval_seconds: 2,
              contact_at: contact,
              server_time: new Date(now).toISOString(),
            },
          });
        },
      );
      await page.goto('/iot-power-meter-reading');
      const card = page.locator('.iot-device-card');
      await expect(card.getByRole('button', { name: 'Gas readings' })).toHaveCount(0);
      const live = card.locator('.iot-gas-live');
      const gauge = card.locator('.iot-gauge');
      const gaugeValue = gauge.locator('.iot-gauge-value');
      const needle = gauge.locator('.iot-gauge-needle');
      await expect.poll(() => calls.samples).toBe(1);
      await expect(gaugeValue).toHaveText('--');
      await settled();
      hasSample = true;
      now += 2000;
      await page.clock.fastForward(2000);
      await expect(gaugeValue).toHaveText('1.235');
      const measuredAngle = await needle.evaluate((element) => element.style.transform);
      await expect(live.locator('.iot-gas-metrics > div')).toHaveCount(4);
      await expect(live).toContainText('0 m³/h');
      await expect(live).toContainText('-1.235 °C');
      await expect(live).toContainText('Not sent');
      await expect(live).toContainText('41 Nm³');
      await expect(live).toContainText('Low pressure');
      await expect(live).toContainText('Meter link lost');
      await expect(card).not.toContainText('kWh');
      const chart = card.getByRole('img', { name: /Hourly consumption/ });
      await expect(chart.locator('[data-nm3="4.000001"] rect.iot-gas-bar')).toHaveCount(1);
      await expect(chart.locator('[data-nm3="0"] rect.iot-gas-bar')).toHaveCount(1);
      await expect(chart.locator('[data-nm3="gap"] rect.iot-gas-bar')).toHaveCount(0);
      await expect(
        card.locator('.iot-gas-section').first().locator('.chart-stat-row td'),
      ).toHaveText(['4', '0', '4.000001', '2.667']);
      await expect(chart.locator('[data-nm3="gap"]')).toHaveCount(21);
      await chart.focus();
      await chart.press('Home');
      await expect(card.locator('.iot-gas-tooltip')).toContainText('4.000001 Nm³');
      await chart.press('ArrowRight');
      await expect(card.locator('.iot-gas-tooltip')).toContainText('0 Nm³');
      await chart.press('ArrowRight');
      await expect(card.locator('.iot-gas-tooltip')).toContainText('Gap');
      const rows = card.getByRole('region', { name: 'Hourly records' }).locator('tbody tr');
      await expect(rows).toHaveCount(24);
      await expect(rows.last()).toContainText('4.000001');
      await expect(rows.nth(20).locator('td').last()).toHaveText('Rollover');
      await expect(rows.nth(21).locator('td').last()).toHaveText('Gap');
      await expect(card.getByText('5-minute history is not set up yet')).toBeVisible();
      await expect(card.getByRole('group', { name: 'Flow rate' })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
      expect(calls.chart).toEqual([24]);
      expect(calls.trend).toEqual([6]);
      const hours = card.getByRole('group', { name: 'Hourly consumption' });
      await hours.getByRole('button', { name: '7 d' }).click();
      await expect(rows).toHaveCount(168);
      await hours.getByRole('button', { name: '14 d' }).click();
      await expect(rows).toHaveCount(336);
      expect(calls.chart).toEqual([24, 168, 336]);
      pressure = '202.75';
      now += 12000;
      await page.clock.fastForward(12000);
      await expect(live).toContainText('Stale');
      await expect(live).toContainText('202.75 kPa');
      await expect(live).toHaveAttribute('data-held', '');
      await expect(live).toContainText('Last reading');
      await expect(gaugeValue).toHaveText('1.235');
      expect(await needle.evaluate((element) => element.style.transform)).toBe(measuredAngle);
      // Heartbeats still arrive while samples stop: the node is online, the meter is silent.
      contact = new Date(now).toISOString();
      now += 2000;
      await page.clock.fastForward(2000);
      await expect(live.locator('.iot-presence[data-state="silent"]')).toHaveText('Meter silent');
      await expect(live).toContainText('Node online. Check the meter and RS485 link.');
      await expect(gaugeValue).toHaveText('1.235');
      await expect(live).toContainText('0 m³/h');
      await expect(live).toContainText('-1.235 °C');
      await expect(live).toContainText('41 Nm³');
      contact = null;
      now += 2000;
      await page.clock.fastForward(2000);
      await expect(live).toContainText('Stale');
      expect(calls.samples).toBeGreaterThan(1);
      expect(calls.posts).toBe(1);
      now += 9000;
      await page.clock.fastForward(9000);
      await expect.poll(() => calls.posts).toBe(2);
      await settled();

      await expect(page.locator('#iot-dialog')).toBeVisible();
      const count = () => [calls.posts, calls.samples, calls.chart.length, calls.trend.length];
      const beforeRefresh = count();
      await chart.focus();
      now += 39000;
      await page.clock.fastForward(39000);
      await expect.poll(() => calls.chart).toEqual([24, 168, 336, 336]);
      await expect(chart.locator('[data-nm3="4.000002"]')).toHaveCount(1);
      await expect(chart).toBeFocused();
      await expect.poll(() => calls.trend).toEqual([6, 6]);
      await expect.poll(() => calls.posts).toBeGreaterThan(beforeRefresh[0]);
      const visible = count();
      await hideTab(page);
      await expect(gaugeValue).toHaveText('1.235');
      await page.clock.fastForward(45000);
      expect(count()).toEqual(visible);
      hasSample = false;
      await page.evaluate(() => {
        delete document.hidden;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await expect(live).toContainText('41 Nm³');
      await expect(gaugeValue).toHaveText('1.235');
      await expect.poll(() => calls.posts).toBe(visible[0] + 1);
      await expect(rows).toHaveCount(336);
      let switchedUserId;
      if (identityChange === 'session expiry') {
        state.expire();
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      } else {
        switchedUserId = state.switchAccount();
        await announceAccountChange(page);
      }
      await expect(page.locator('#iot-dialog')).not.toBeVisible();
      await expect(page.locator('#iot-data')).toBeEmpty();
      const signedOut = count();
      await page.clock.fastForward(45000);
      expect(count()).toEqual(signedOut);
      if (switchedUserId) {
        expectedUserId = switchedUserId;
        await page.locator('#open-iot').click();
        await expect.poll(() => calls.samples).toBeGreaterThan(signedOut[1]);
        await expect(gaugeValue).toHaveText('--');
        await expect(live).not.toContainText('41 Nm³');
      }
      expect(state.errors).toEqual([]);
    },
  );
}

test('gas watch backs off after HTTP errors, ages the last sample and resumes normal polling', async ({
  page,
}) => {
  await setup(page);
  const settled = watchSettled(page);
  let now = Date.parse('2026-12-01T05:00:00Z');
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 1000);
  now += 1000;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let gets = 0;
  let posts = 0;
  let active = true;
  let history = 0;
  await mockMeters(page, () => ({
    connection: { gas_ready: true },
    server_time: new Date(now).toISOString(),
    devices: [
      {
        device_id: 'gas_source',
        meter_id: 'gas_meter',
        meter_profile: 'gas-turbine',
        active,
      },
      {
        device_id: 'archived_source',
        meter_id: 'archived_meter',
        meter_profile: 'gas-turbine',
        active: false,
        archived_at: new Date(now).toISOString(),
      },
    ],
  }));
  await page.route(
    (url) => url.pathname === '/api/iot-watch',
    (route) => {
      const request = route.request();
      const rateLimited = () => route.fulfill({ status: 429, json: { error: 'RATE_LIMITED' } });
      if (request.method() === 'POST') {
        expect(request.postDataJSON()).toEqual({ device_id: 'gas_source' });
        if (++posts === 1) return rateLimited();
        return route.fulfill({
          json: { live_until_utc: now / 1000 + 45, live_interval_seconds: 2 },
        });
      }
      const query = new URL(request.url()).searchParams;
      expect(query.get('device_id')).toBe('gas_source');
      if (query.has('trend') || query.has('hours')) history++;
      if (query.has('trend'))
        return route.fulfill({ json: { ready: false, interval_seconds: 300, points: [] } });
      if (query.has('hours'))
        return route.fulfill({
          json: {
            hours: 24,
            start: new Date(now).toISOString(),
            consumption_nm3: Array(24).fill(null),
            checkpoints: [],
          },
        });
      if (++gets === 2) return rateLimited();
      if (gets === 3) return route.fulfill({ status: 503, json: { error: 'SERVICE_UNAVAILABLE' } });
      const time = new Date(now).toISOString();
      return route.fulfill({
        json: {
          latest: {
            captured_at: time,
            readings: { standard_volume_nm3: gets === 1 ? '40' : '41' },
          },
          live_interval_seconds: 2,
          server_time: time,
        },
      });
    },
  );
  const advance = async (seconds) => {
    await settled();
    now += seconds * 1000;
    await page.clock.fastForward(seconds * 1000);
  };
  await page.goto('/iot-power-meter-reading');
  const card = page.locator('[data-iot-device="gas_source"]');
  const live = card.locator('.iot-gas-live');
  await expect(live).toContainText('40 Nm³');
  expect(posts).toBe(1);
  await advance(3);
  await expect.poll(() => gets).toBe(2);
  await advance(12);
  await expect(live).toContainText('Stale');
  await expect(live).toContainText('40 Nm³');
  expect(gets).toBe(2);
  await advance(7);
  await expect.poll(() => gets).toBe(3);
  expect(posts).toBe(1);
  await advance(23);
  await expect.poll(() => posts).toBe(2);
  expect(gets).toBe(3);
  await advance(10);
  await expect(live).toContainText('41 Nm³');
  await expect(live).not.toContainText('Stale');
  expect(gets).toBe(4);
  await advance(3);
  await expect.poll(() => gets).toBe(5);
  active = false;
  await page.locator('#iot-refresh').click();
  await expect(card.locator('.iot-gauge-note')).toHaveText('Uploads are disabled.');
  await expect(live).toBeEmpty();
  await expect(card.getByText('No hourly records yet')).toBeVisible();
  await expect(card.getByRole('img', { name: /Hourly consumption/ })).toHaveCount(0);
  await expect(card.getByRole('heading', { name: 'Hourly records' })).toBeHidden();
  const inactive = [gets, posts];
  await advance(50);
  expect([gets, posts]).toEqual(inactive);
  await page.locator('[data-close-dialog="iot-dialog"]').click();
  await expect(page.locator('#iot-dialog')).toBeHidden();
  const closed = history;
  await advance(65);
  expect(history).toBe(closed);
});

test('readings keep ageing while the server cannot be reached and the page recovers by itself', async ({
  page,
}) => {
  await setup(page);
  let now = Date.parse('2026-12-01T05:00:00Z');
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now);
  let fail = false;
  let energy = '123';
  await page.route('**/api/iot-readings?**', (route) => {
    if (fail) return route.abort();
    const time = new Date(now).toISOString();
    return route.fulfill({
      json: {
        enabled: true,
        server_time: time,
        connection: { telemetry_interval_seconds: 600 },
        readings: [],
        devices: [
          powerMeter('power_source', {
            meter_id: 'warehouse',
            last_received_at: time,
            latest_reading: {
              captured_at: time,
              received_at: time,
              readings: { active_energy_kwh: energy },
            },
          }),
        ],
      },
    });
  });
  const advance = async (seconds) => {
    now += seconds * 1000;
    await page.clock.runFor(seconds * 1000);
  };
  await page.goto('/iot-power-meter-reading');
  const card = page.locator('.iot-device-card');
  const sample = card.locator('.iot-sample .iot-presence');
  await expect(sample).toHaveText('Live');
  for (const auto of [false, true]) {
    if (auto) {
      await page.locator('#iot-auto').check();
      await expect(sample).toHaveText('Live');
    }
    fail = true;
    if (auto) await advance(61);
    else {
      await page.locator('#iot-refresh').click();
    }
    await expect(page.locator('#iot-status')).toContainText('could not be loaded');
    await expect(card.locator('.iot-presence').first()).toHaveText('Unverified');
    await advance(500);
    await advance(300);
    await expect(sample).toHaveText('Stale');
    await expect(card.locator('.iot-presence').first()).toHaveText('Unverified');
    fail = false;
    energy = auto ? '125' : '124';
    if (!auto) await page.locator('#iot-refresh').click();
    // Without a click the next status check notices the server again, within a minute.
    await expect(async () => {
      if (auto) await advance(31);
      await expect(card.locator('.iot-reading')).toHaveText(energy + ' kWh', { timeout: 1000 });
    }).toPass();
    await expect(page.locator('#iot-status')).toHaveText('');
    await expect(sample).toHaveText('Live');
    await advance(11);
  }
});

test('live gas resumes when the reload after a hidden tab fails, also with a device clock that went back', async ({
  page,
}) => {
  await setup(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    let hidden = false;
    Object.defineProperty(document, 'hidden', { get: () => hidden });
    window.setHidden = (value) => {
      hidden = value;
      document.dispatchEvent(new Event('visibilitychange'));
    };
  });
  let now = Date.parse('2026-12-01T05:00:00Z');
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now);
  let fail = false;
  let polls = 0;
  let deviceClock = 0;
  let flow = '40';
  await page.route('**/api/iot-readings?**', (route) =>
    fail
      ? route.abort()
      : route.fulfill({
          json: {
            enabled: true,
            server_time: new Date(now).toISOString(),
            connection: { gas_ready: true },
            readings: [],
            devices: [
              {
                device_id: 'gas_source',
                meter_id: 'gas_meter',
                meter_profile: 'gas-turbine',
                active: true,
              },
            ],
          },
        }),
  );
  await page.route(
    (url) => url.pathname === '/api/iot-watch',
    (route) => {
      const url = new URL(route.request().url());
      if (route.request().method() === 'POST')
        return route.fulfill({ json: { live_until_utc: now / 1000 + 45 } });
      if (url.searchParams.size > 1) return route.fulfill({ status: 503, json: { error: 'X' } });
      polls++;
      return route.fulfill({
        json: {
          latest: {
            captured_at: new Date(now + deviceClock).toISOString(),
            received_at: new Date(now).toISOString(),
            readings: { standard_volume_nm3: '1', standard_flow_nm3h: flow },
          },
          live_interval_seconds: 2,
          server_time: new Date(now).toISOString(),
        },
      });
    },
  );
  await page.goto('/iot-power-meter-reading');
  const card = page.locator('[data-iot-device="gas_source"]');
  await expect(card.locator('.iot-gauge-value')).toHaveText('40');
  await page.evaluate(() => window.setHidden(true));
  const before = polls;
  now += 60000;
  await page.clock.runFor(60000);
  expect(polls).toBe(before);
  fail = true;
  deviceClock = -3600000;
  flow = '400';
  await page.evaluate(() => window.setHidden(false));
  await expect(page.locator('#iot-status')).toContainText('could not be loaded');
  await expect(card.locator('.iot-gauge-value')).toHaveText('400');
  for (let i = 0; i < 5; i++) {
    const last = polls;
    now += 2100;
    await page.clock.runFor(2100);
    await expect.poll(() => polls).toBe(last + 1);
  }
  await expect(card.locator('.iot-gauge-range')).toContainText('500');
});

test('gas setup notice and provisioning choice follow the server capability', async ({ page }) => {
  await setup(page, { role: 'admin' });
  let ready = false;
  await mockMeters(page, () => ({
    server_time: '2026-12-01T05:00:00Z',
    connection: {
      gas_ready: ready,
      card_management_ready: true,
      endpoint: 'https://iot.example.com/api/iot-ingest',
    },
  }));
  await page.goto('/iot-power-meter-reading');
  await expect(page.getByText('Gas flow meters require database setup.')).toBeVisible();
  const option = page.locator('#iot-node-profiles option[value="gas-turbine"]');
  await expect(option).toHaveCount(0);
  ready = true;
  await page.locator('#iot-refresh').click();
  await expect(option).toHaveAttribute('label', 'Gas turbine flow meter');
  await expect(page.getByText('Gas flow meters require database setup.')).toHaveCount(0);
});

async function path(page, value) {
  await expect.poll(() => new URL(page.url()).pathname).toBe(value);
}

test('menus, Back/Forward and refresh preserve the reading workspace without document reloads', async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto('/');
  await path(page, '/app');
  await page.locator('#load-example').click();
  const raw = await page.locator('.meter-input').first().inputValue();
  const report = await page.locator('#report-preview').inputValue();
  await page.evaluate(() => {
    window.routingSentinel = 'same-document';
  });
  await page.locator('#open-graphs').click();
  await path(page, '/app/monitoring');
  await expect(page).toHaveTitle('Energy monitoring | Midea');
  await page.goBack();
  await path(page, '/app');
  await expect(page.locator('#graphs-dialog')).not.toBeVisible();
  await page.goForward();
  await expect(page.locator('#graphs-dialog')).toBeVisible();
  await page.locator('#graph-expand').click();
  await page.keyboard.press('Escape');
  await path(page, '/app/monitoring');
  await expect(page.locator('#graphs-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await path(page, '/app');
  for (const [language, title] of [
    ['zh-CN', '报表历史 | Midea'],
    ['id', 'Histori laporan | Midea'],
    ['en', 'Report history | Midea'],
  ]) {
    await page.selectOption('#language-select', language);
    await page.locator('#open-history').click();
    await path(page, '/app/history');
    await expect(page).toHaveTitle(title);
    await page.locator('[data-close-dialog="history-dialog"]').click();
    await path(page, '/app');
  }
  expect(await page.evaluate(() => window.routingSentinel)).toBe('same-document');
  await expect(page.locator('.meter-input').first()).toHaveValue(raw);
  await expect(page.locator('#report-preview')).toHaveValue(report);
  await page.locator('#open-history').click();
  await path(page, '/app/history');
  await page.reload();
  await expect(page.locator('#history-dialog')).toBeVisible();
  await page.locator('[data-close-dialog="history-dialog"]').click();
  await path(page, '/app');
  await expect(page.locator('.meter-input').first()).toHaveValue(raw);
  await expect(page.locator('#report-preview')).toHaveValue(report);
  // Background session refresh must not close a small non-route dialog.
  await page.locator('#open-import').click();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.locator('#import-dialog')).toBeVisible();
  expect(state.errors).toEqual([]);
});

test('protected initial links wait for sign-in and required password change; logout history cannot expose views', async ({
  page,
}) => {
  const state = await setup(page, { signedIn: false, passwordRequired: true });
  await page.goto('/app/monitoring');
  await path(page, '/');
  await expect(page.locator('#report-workspace')).toBeHidden();
  expect(state.graphRequests()).toBe(0);
  await openSignIn(page);
  await submitSignIn(page, operator.username);
  await expect(page.locator('#password-required')).toBeVisible();
  await path(page, '/');
  expect(state.graphRequests()).toBe(0);
  await page.fill('#current-password', 'Synthetic old password 123');
  await page.fill('#new-password', 'Synthetic new password 456');
  await page.fill('#confirm-password', 'Synthetic new password 456');
  await page.click('#password-submit');
  await path(page, '/app/monitoring');
  await expect(page.locator('#graphs-dialog')).toBeVisible();
  await page.locator('[data-close-dialog="graphs-dialog"]').click();
  await path(page, '/app');
  await page.locator('#open-history').click();
  await path(page, '/app/history');
  await page.locator('[data-close-dialog="history-dialog"]').click();
  await path(page, '/app');
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#account-session > summary').click();
  await page.click('#logout');
  await path(page, '/');
  await page.goForward();
  await path(page, '/');
  await expect(page.locator('#history-dialog')).not.toBeVisible();
  await expect(page.locator('#report-workspace')).toBeHidden();
  expect(state.errors).toEqual([]);
});

for (const role of ['operator', 'admin'])
  test(role + ' direct account route follows role permissions', async ({ page }) => {
    const state = await setup(page, { role });
    await page.goto('/app/accounts/');
    await path(page, role === 'admin' ? '/app/accounts' : '/app');
    if (role === 'admin') {
      await expect(page.locator('#users-dialog')).toBeVisible();
      await expect.poll(state.usersRequests).toBe(1);
      await page.reload();
      await expect(page.locator('#users-dialog')).toBeVisible();
      state.switchAccount();
      await announceAccountChange(page);
      await path(page, '/app');
      await expect(page.locator('#users-dialog')).not.toBeVisible();
      await expect(page.locator('#temporary-password')).toHaveValue('');
    } else {
      await expect(page.locator('#users-dialog')).not.toBeVisible();
      expect(state.usersRequests()).toBe(0);
    }
    expect(state.errors).toEqual([]);
  });

test('Back/Forward during a pending history request eventually opens only the requested view', async ({
  page,
}) => {
  const state = await setup(page, { delayHistory: true });
  await page.goto('/app');
  await page.click('#open-history');
  await expect.poll(state.started).toBe(true);
  await path(page, '/app/history');
  await page.goBack();
  await path(page, '/app');
  await expect(page.locator('#history-dialog')).not.toBeVisible();
  await page.goForward();
  await path(page, '/app/history');
  state.release();
  await expect(page.locator('#history-dialog')).toBeVisible();
  await expect(page.locator('#history-empty')).toBeVisible();
  await page.goBack();
  await path(page, '/app');
  await expect(page.locator('#history-dialog')).not.toBeVisible();
  expect(state.errors).toEqual([]);
});

test('direct HTTP routes serve the app while unknown paths, private files and unknown APIs stay unavailable', async ({
  request,
}) => {
  for (const route of ['/app', '/app/monitoring', '/app/history/', '/app/accounts']) {
    const response = await request.get(route);
    expect(response.status()).toBe(200);
    expect(await response.text()).toContain('src="/app.js"');
    const head = await request.head(route);
    expect(head.status()).toBe(200);
    expect(await head.text()).toBe('');
    expect((await request.post(route)).status()).toBe(405);
  }
  for (const route of [
    '/app/unknown',
    '/app/history/unknown',
    '/server/auth.js',
    '/docs/interface.md',
    '/.env.local',
    '/api/unknown',
  ])
    expect((await request.get(route)).status()).toBe(404);
  const auth = await request.get('/api/auth');
  expect(auth.status()).toBe(200);
  expect(await auth.json()).toEqual({ available: false, user: null });
});

test('direct monitoring refresh and partial draft recovery stay private after session expiry', async ({
  page,
}) => {
  const state = await setup(page);
  await page.goto('/app/monitoring');
  await expect(page.locator('#graphs-dialog')).toBeVisible();
  await page.reload();
  await expect(page.locator('#graphs-dialog')).toBeVisible();
  await page.locator('[data-close-dialog="graphs-dialog"]').click();
  await path(page, '/app');
  await page.locator('.meter-input').first().fill('12.5');
  await expect(page.locator('.meter-input').nth(1)).toHaveValue('');
  await page.locator('#open-history').click();
  await path(page, '/app/history');
  expect(JSON.stringify(await page.evaluate(() => history.state))).not.toMatch(
    /12\.5|route-operator|b89c2b90/,
  );
  await page.locator('[data-close-dialog="history-dialog"]').click();
  await path(page, '/app');
  await expect(page.locator('.meter-input').first()).toHaveValue('12.5');
  await page.reload();
  await expect(page.locator('.meter-input').first()).toHaveValue('12.5');
  await expect(page.locator('.meter-input').nth(1)).toHaveValue('');
  await page.locator('#open-graphs').click();
  await path(page, '/app/monitoring');
  state.expire();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await path(page, '/');
  await expect(page.locator('#graphs-dialog')).not.toBeVisible();
  await expect(page.locator('#report-workspace')).toBeHidden();
  await page.goBack();
  await path(page, '/');
  await expect(page.locator('#report-workspace')).toBeHidden();
  expect(state.errors).toEqual([]);
});

for (const next of ['iot', 'graphs'])
  test(`opening ${next} while a closed page still steps back keeps it open`, async ({ page }) => {
    const state = await setup(page);
    await mockMeters(page, () => ({}));
    await page.goto('/app');
    await page.locator('#open-iot').click();
    await expect(page).toHaveURL(/\/iot-power-meter-reading$/);
    // The step back arrives after the close event; a busy computer makes this gap longer.
    await page.evaluate((id) => {
      const dialog = document.getElementById('iot-dialog');
      dialog.addEventListener('close', () => document.getElementById(id).click(), { once: true });
      const arrived = new Promise((done) => addEventListener('popstate', done, { once: true }));
      dialog.close();
      return arrived;
    }, 'open-' + next);
    await expect(page).toHaveURL(
      next === 'iot' ? /\/iot-power-meter-reading$/ : /\/app\/monitoring$/,
    );
    await expect(page.locator(`#${next}-dialog`)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/app$/);
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    expect(state.errors).toEqual([]);
  });

test('menus open as full pages: tabs stay usable, slides follow the tab order, Escape returns to the report', async ({
  page,
  isMobile,
}) => {
  const state = await setup(page, { role: 'admin' });
  await mockMeters(page, () => ({ connection: {} }));
  // Record each page slide: which element and where it starts.
  await page.addInitScript(() => {
    const animate = Element.prototype.animate;
    window.slides = [];
    Element.prototype.animate = function (keyframes, options) {
      if (this.matches?.('dialog.page-view, main.workspace'))
        window.slides.push({ id: this.id || 'main', from: keyframes?.[0]?.transform ?? null });
      return animate.call(this, keyframes, options);
    };
  });
  await page.goto('/app');
  await expect(page.locator('#report-workspace')).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const main = page.locator('main.workspace');
  const slideFrom = async (id) => {
    const slide = (await page.evaluate(() => window.slides)).findLast(
      (item) => '#' + item.id === id,
    );
    return slide ? slide.from : null;
  };
  // Remember the report position before leaving it.
  await page.evaluate(() => scrollTo(0, 420));
  const reportScroll = await page.evaluate(() => scrollY);
  await page.locator('#open-iot').click();
  const iot = page.locator('#iot-dialog');
  await expect(iot).toHaveAttribute('open', '');
  await expect(page).toHaveURL(/\/iot-power-meter-reading$/);
  expect(await iot.evaluate((el) => el.matches(':modal'))).toBe(false);
  await expect(main).toBeHidden();
  expect(await main.evaluate((el) => el.inert)).toBe(true);
  expect(await slideFrom('#iot-dialog')).toBe('translateX(56px)');
  // The tab bar stays usable: switch pages directly, no closing step.
  await page.locator('#open-history').click();
  await expect(page.locator('#history-dialog')).toHaveAttribute('open', '');
  await expect(iot).not.toHaveAttribute('open', '');
  await expect(page).toHaveURL(/\/app\/history$/);
  await expect(page.locator('#open-history')).toHaveAttribute('aria-current', 'page');
  expect(await slideFrom('#history-dialog')).toBe('translateX(56px)');
  await page.locator('#open-graphs').click();
  await expect(page.locator('#graphs-dialog')).toHaveAttribute('open', '');
  await expect(page.locator('#history-dialog')).not.toHaveAttribute('open', '');
  await expect(page).toHaveURL(/\/app\/monitoring$/);
  // Graphs is left of Historian, so it slides in from the left.
  expect(await slideFrom('#graphs-dialog')).toBe('translateX(-56px)');
  expect(await page.evaluate(() => document.querySelectorAll('dialog[open]').length)).toBe(1);
  // Escape leaves the page and restores the report where it was.
  await page.locator('#graph-filters > summary').focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('#graphs-dialog')).not.toHaveAttribute('open', '');
  await expect(page).toHaveURL(/\/app$/);
  await expect(main).toBeVisible();
  expect(await main.evaluate((el) => el.inert)).toBe(false);
  // The tab bar is sticky on wide screens, so a tab is clicked without scrolling the report.
  // Phones scroll back to the tabs first.
  if (!isMobile) await expect.poll(() => page.evaluate(() => scrollY)).toBe(reportScroll);
  await expect(page.locator('#open-daily')).toHaveAttribute('aria-current', 'page');
  expect(await slideFrom('#main')).toBe('translateX(-56px)');
  // Browser Back returns to the previous page.
  await page.locator('#open-iot').click();
  await expect(iot).toHaveAttribute('open', '');
  await page.goBack();
  await expect(iot).not.toHaveAttribute('open', '');
  await expect(main).toBeVisible();
  // Reduced motion: pages switch without animation.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const slidesBefore = await page.evaluate(() => window.slides.length);
  await page.locator('#open-graphs').click();
  await expect(page.locator('#graphs-dialog')).toHaveAttribute('open', '');
  expect(await page.evaluate(() => window.slides.length)).toBe(slidesBefore);
  await page.locator('#open-daily').click();
  await expect(main).toBeVisible();
  expect(state.errors).toEqual([]);
});

for (const role of ['admin', 'operator']) {
  test('Gateway and transport cards respect ' + role + ' access', async ({ page }) => {
    await setup(page, { role });
    const now = '2026-12-16T04:00:00Z';
    const meter = {
      device_id: 'paired-source',
      meter_id: 'main',
      meter_profile: 'acrel-pz72',
      plant: 'JRE',
      active: true,
      display_name: 'Pump meter',
      location: 'Pump room',
      last_transport: 'lora',
      last_gateway_id: 'test-gw',
      lora_gateway_id: 'test-gw',
      gateway_display_name: 'Utility Gateway',
      lora_node_id: 2,
      last_lora_at: now,
      last_wifi_at: now,
    };
    const gateway = {
      gateway_id: 'test-gw',
      display_name: 'Utility Gateway',
      location: 'Electrical room',
      active: true,
      last_seen_at: now,
      nodes: [
        {
          ...meter,
          rssi: -95,
          snr: 5.25,
          device_fingerprint: '12345678',
          reported_fingerprint: '87654321',
          seen_at: now,
        },
      ],
    };
    const writes = [];
    await mockMeters(page, () => ({
      server_time: now,
      devices: [meter],
      gateways: [gateway],
      connection: {
        gateway_ready: true,
        card_management_ready: true,
        endpoint: 'https://example.com/api/iot-ingest',
      },
    }));
    await page.route('**/api/iot-gateways', (route) => {
      writes.push(route.request().postDataJSON());
      gateway.location = 'Panel room';
      return route.fulfill({ json: { gateway } });
    });
    await page.route('**/api/iot-devices', (route) => {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { lora_credential: 'synthetic radio file' } });
    });

    await page.goto('/iot-power-meter-reading');
    const source = page.locator('[data-iot-device="paired-source"]');
    await expect(source).toContainText('Pump room');
    await expect(source).toContainText('LoRa via Utility Gateway, node 2');
    await source.getByText('Device details', { exact: true }).click();
    await expect(source.getByText(/Last Wi-Fi/)).toBeVisible();
    await expect(source.getByText(/Last LoRa/)).toBeVisible();
    const card = page.locator('[data-iot-gateway="test-gw"]');
    await expect(card).toContainText('Electrical room');
    await expect(card).toContainText('Node 2 · Pump meter');
    await expect(card).toContainText('RSSI -95 dBm · SNR 5.25 dB');
    await expect(card).toContainText('Fingerprint mismatch');

    if (role === 'admin') {
      await card.getByRole('button', { name: 'Edit', exact: false }).click();
      await page.locator('#iot-gateway-location').fill('Panel room');
      await page.getByRole('button', { name: 'Save Gateway', exact: true }).click();
      await expect(card).toContainText('Panel room');
      const download = page.waitForEvent('download');
      await source.getByRole('button', { name: 'Download LoRa file' }).click();
      expect((await download).suggestedFilename()).toBe('client-lora.csv');
      expect(writes).toEqual([
        {
          action: 'update',
          gateway_id: 'test-gw',
          display_name: 'Utility Gateway',
          location: 'Panel room',
        },
        { action: 'lora_credential', device_id: 'paired-source' },
      ]);
    } else {
      await expect(page.getByRole('button', { name: 'Add Gateway' })).toBeHidden();
      await expect(card.getByRole('button')).toHaveCount(0);
      await expect(source.getByRole('button', { name: 'Download LoRa file' })).toHaveCount(0);
      expect(writes).toEqual([]);
    }
  });
}

test('a failed autosave says Offline, windows have names, and Manage accounts returns the focus', async ({
  page,
}) => {
  await setup(page, { role: 'admin' });
  await page.goto('/app');
  await expect(page.locator('#save-status')).toHaveText(/ready|saved/i);
  for (const id of ['history-dialog', 'import-dialog', 'users-dialog']) {
    const title = await page.locator('#' + id).getAttribute('aria-labelledby');
    await expect(page.locator(`#${id} h2#${title}`)).toHaveCount(1);
  }
  const summary = page.locator('#account-session > summary');
  await summary.click();
  await page.locator('#open-users').click();
  await expect(page.locator('#users-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#users-dialog')).toBeHidden();
  await expect(summary).toBeFocused();
  await page.route('**/api/drafts', (route) =>
    route.fulfill({ status: 503, json: { error: 'SERVICE_UNAVAILABLE' } }),
  );
  await page.locator('.meter-input').first().fill('10');
  await page.locator('#save-report').click();
  await expect(page.locator('#sync-pill-text')).toHaveText('Offline');
});

test('every meter row is printed, and the shift button stays inside a narrow page', async ({
  page,
}) => {
  await setup(page);
  await page.goto('/app');
  await expect(page.locator('#meter-table')).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  expect(
    await page
      .locator('.table-scroll')
      .first()
      .evaluate((el) => el.scrollHeight - el.clientHeight),
  ).toBeLessThanOrEqual(1);
  await page.emulateMedia({ media: null });
  await page.setViewportSize({ width: 360, height: 740 });
  await page.locator('#language-select').selectOption('id');
  await page.locator('#reading-mode').selectOption('workingHours');
  const box = await page.locator('#work-copy-morning').boundingBox();
  expect(box.x + box.width).toBeLessThanOrEqual(360);
});

test('no save status is cut on a narrow phone in any language', async ({ page }) => {
  await setup(page);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/app');
  const pill = page.locator('#sync-pill-text');
  await expect(pill).toBeVisible();
  const cut = [];
  for (const [column, language] of ['en', 'zh-CN', 'id'].entries()) {
    await page.locator('#language-select').selectOption(language);
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    const texts = Object.entries(draftMessages)
      .filter(([key]) => key.startsWith('sync'))
      .map(([, text]) => text[column].replace('{time}', '20:15').replace('{count}', '2'));
    cut.push(
      ...(await pill.evaluate(
        (el, values) =>
          values.filter((value) => {
            el.textContent = value;
            return el.scrollWidth > el.clientWidth;
          }),
        texts,
      )),
    );
  }
  expect(cut).toEqual([]);
});
