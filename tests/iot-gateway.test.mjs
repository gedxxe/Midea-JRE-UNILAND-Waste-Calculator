import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  deviceFingerprint,
  gatewayReady,
  loraCredentialContext,
} from '../server/iot-gateway-data.js';
import { validateGatewayAction } from '../server/iot-gateway-validation.js';
import { iotGatewayHandler } from '../server/iot-gateway.js';
import { iotIngestHandler } from '../server/iot.js';
import { tokenHash } from '../server/password.js';
import { gasCheckpoint } from './fixtures/iot-gas.mjs';
import { openIotCredential, sealIotCredential } from '../server/iot-credential.js';

test('gateway fingerprint matches CRC-32 contract and retains leading zeroes', () => {
  assert.equal(deviceFingerprint('dev_source'), '7c98d70e');
  assert.equal(deviceFingerprint('device20'), '0d72dc71');
});

test('gateway flag off avoids gateway schema queries', async () => {
  const oldDatabase = { query: () => assert.fail('Old schema must remain usable') };
  assert.equal(await gatewayReady(oldDatabase, {}), false);
});

const pair = { action: 'bind', device_id: 'dev_source', lora_node_id: 128, lora_credential: 'x' };
const sync = {
  action: 'sync',
  firmware: '0.2.0',
  network_id: 65535,
  region: 'AS923',
  frequency_khz: 923000,
  nodes: [],
};
const reported = {
  lora_node_id: 2,
  seen_age_s: 30,
  rssi: -115,
  snr: -4.2,
  status_flags: 0,
  device_fingerprint: null,
};
const invalid = (payload) =>
  assert.throws(() => validateGatewayAction(payload), { code: 'INVALID_INPUT' });

test('gateway binding validates identifier, node and UTF-8 credential sizes', () => {
  const maximum = { ...pair, lora_credential: 'é'.repeat(4096) };
  assert.equal(validateGatewayAction(maximum), maximum);
  for (const value of [1, 129, 3.2, '2']) invalid({ ...pair, lora_node_id: value });
  invalid({ ...pair, device_id: 'bad id' });
  invalid({ ...maximum, lora_credential: maximum.lora_credential + 'x' });
  invalid({ ...pair, lora_credential: ' ' });
  invalid({ ...pair, owner_id: 'extra' });
});

test('gateway sync rejects duplicate nodes, malformed ages, flags and fingerprints', () => {
  assert.equal(validateGatewayAction(sync), sync);
  assert.deepEqual(validateGatewayAction({ ...sync, nodes: [reported] }).nodes, [reported]);
  invalid({ ...sync, nodes: [reported, reported] });
  invalid({ ...sync, nodes: [null] });
  for (const fields of [
    { seen_age_s: -1 },
    { seen_age_s: '30' },
    { rssi: null },
    { snr: 1e100 },
    { status_flags: -1 },
    { device_fingerprint: '7C98D70E' },
    { device_fingerprint: '7c98d70' },
  ])
    invalid({ ...sync, nodes: [{ ...reported, ...fields }] });
  invalid({ ...sync, network_id: 65536 });
});

test('LoRa credential authentication includes gateway, node and meter identity', () => {
  const testSecret = 'Synthetic key used only by this test';
  const clear = 'role,Client\r\nid,2\r\n';
  const binding = loraCredentialContext('gw_one', 2, 'dev_source');
  const sealed = sealIotCredential(testSecret, binding, clear);
  assert.notEqual(sealed, clear);
  assert.equal(openIotCredential(testSecret, binding, sealed), clear);
  for (const ids of [
    ['gw_two', 2, 'dev_source'],
    ['gw_one', 3, 'dev_source'],
    ['gw_one', 2, 'other'],
  ])
    assert.equal(openIotCredential(testSecret, loraCredentialContext(...ids), sealed), null);
});

const bearer = 'x'.repeat(43);
const env = {
  IOT_ENABLED: '1',
  IOT_GATEWAY_ENABLED: '1',
  IOT_GAS_ENABLED: '1',
  AUTH_SECRET: 'Synthetic key used only by this test',
};
const time = '2026-12-16T01:00:02Z';
const device = { device_id: 'dev_source', meter_id: 'meter_1', meter_profile: 'fort' };
const power = {
  schema_version: 1,
  ...device,
  event_id: 'power_test',
  event_type: 'checkpoint',
  scheduled_at: '2026-12-16T01:00:00Z',
  started_at: '2026-12-16T01:00:01Z',
  captured_at: time,
  quality: 'valid',
  readings: { active_energy_kwh: '1' },
};

function ingestDatabase(card = device, { digest = tokenHash(bearer), hits = 1 } = {}) {
  const calls = [];
  const receipts = new Map();
  const database = {
    async query(sql, params) {
      calls.push([sql, params]);
      let rows = [];
      if (sql.includes('to_regclass') || sql.includes('has_table_privilege'))
        rows = [{ ready: true }];
      else if (sql.startsWith('SELECT g.gateway_id')) {
        assert.deepEqual(params, ['gateway_test']);
        assert.doesNotMatch(sql, /g\.token_hash\s*=/);
        if (digest !== null)
          rows = [{ gateway_id: 'gateway_test', owner_id: 'owner_test', token_hash: digest }];
      } else if (sql.startsWith('SELECT d.*')) rows = [card];
      else if (sql.includes('RETURNING hits')) rows = [{ hits }];
      else if (sql.includes('RETURNING last_received_at')) rows = [{ last_received_at: time }];
      else if (sql.startsWith('SELECT payload_hash')) {
        if (receipts.has(params[1])) rows = [{ payload_hash: receipts.get(params[1]) }];
      } else if (sql.startsWith('INSERT INTO meter_app.iot_readings')) {
        receipts.set(params[1], params[5]);
      }
      return { rows };
    },
    async connect() {
      return this;
    },
    release() {},
  };
  return { database, calls };
}

async function request(handler, body, token = bearer) {
  const headers = {};
  const res = {
    setHeader(name, value) {
      headers[name] = value;
    },
    end(bytes) {
      this.bytes = bytes;
    },
  };
  await handler(
    {
      method: 'POST',
      body,
      headers: {
        'content-type': 'application/json',
        'x-gateway-id': 'gateway_test',
        'x-device-id': device.device_id,
        authorization: 'Bearer ' + token,
      },
    },
    res,
  );
  return { status: res.statusCode, bytes: res.bytes, headers };
}

const relay = (event) => ({ action: 'ingest', lora_node_id: 2, event });

test('Gateway holds structurally valid future power and gas events until the five-minute boundary', async (t) => {
  const gas = gasCheckpoint(device.device_id, power.scheduled_at);
  t.mock.method(Date, 'now', () => Date.parse(time) - 300001);
  for (const event of [power, gas]) {
    const { database, calls } = ingestDatabase({ ...device, meter_profile: event.meter_profile });
    const gateway = iotGatewayHandler(() => database, env);
    const premature = await request(gateway, relay(event));
    assert.equal(premature.status, 425);
    assert.equal(premature.bytes, '{"error":"IOT_EVENT_TOO_EARLY"}');
    assert.equal(premature.headers['Retry-After'], '60');
    assert.equal((await request(gateway, relay({ ...event, readings: {} }))).status, 400);
    assert.ok(
      calls.every(
        ([sql]) => !/INSERT INTO meter_app.iot_readings|RETURNING last_received_at/.test(sql),
      ),
    );
  }
  Date.now.mock.mockImplementation(() => Date.parse(time) - 300000);
  for (const event of [power, gas]) {
    const { database } = ingestDatabase({ ...device, meter_profile: event.meter_profile });
    const gateway = iotGatewayHandler(() => database, env);
    for (const [status, duplicate] of [
      [201, false],
      [200, true],
    ]) {
      const receipt = await request(gateway, relay(event));
      assert.equal(receipt.status, status);
      assert.deepEqual(JSON.parse(receipt.bytes), { event_id: event.event_id, duplicate });
      assert.equal(receipt.headers['Retry-After'], undefined);
    }
  }
});

test('legacy Wi-Fi response bytes and statuses are unchanged with Gateway tracking on or off', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse(time) - 300001);
  for (const IOT_GATEWAY_ENABLED of ['0', '1']) {
    for (const event of [power, gasCheckpoint(device.device_id, power.scheduled_at)]) {
      const { database } = ingestDatabase({ ...device, meter_profile: event.meter_profile });
      const wifi = iotIngestHandler(() => database, { ...env, IOT_GATEWAY_ENABLED });
      const response = await request(wifi, event);
      assert.equal(response.status, 400);
      assert.equal(response.bytes, '{"error":"INVALID_IOT_EVENT"}');
      assert.equal(response.headers['Retry-After'], undefined);
    }
  }
  Date.now.mock.mockImplementation(() => Date.parse(time));
  for (const IOT_GATEWAY_ENABLED of ['0', '1']) {
    const { database } = ingestDatabase();
    const wifi = iotIngestHandler(() => database, { ...env, IOT_GATEWAY_ENABLED });
    const cases = [
      [power, 201, '{"event_id":"power_test","duplicate":false}'],
      [power, 200, '{"event_id":"power_test","duplicate":true}'],
      [{ ...power, readings: { active_energy_kwh: '2' } }, 409, '{"error":"EVENT_CONFLICT"}'],
      [
        { schema_version: 1, ...device, event_type: 'heartbeat' },
        200,
        '{"event_type":"heartbeat","device_id":"dev_source","server_time":"2026-12-16T01:00:02Z","heartbeat_interval_seconds":60}',
      ],
    ];
    for (const [body, expectedStatus, expectedBytes] of cases) {
      const { status, bytes } = await request(wifi, body);
      assert.equal(status, expectedStatus);
      assert.equal(bytes, expectedBytes);
    }
    const limited = ingestDatabase(device, { hits: 121 });
    const response = await request(
      iotIngestHandler(() => limited.database, { ...env, IOT_GATEWAY_ENABLED }),
      power,
    );
    assert.equal(response.status, 429);
    assert.equal(response.bytes, '{"error":"RATE_LIMITED"}');
    assert.equal(response.headers['Retry-After'], '60');
  }
});

test('wrong, malformed and missing Gateway digests have the same 401 before any mutation', async () => {
  for (const digest of [tokenHash('other'), 'abc', null]) {
    const { database, calls } = ingestDatabase(device, { digest });
    const response = await request(
      iotGatewayHandler(() => database, env),
      sync,
    );
    assert.equal(response.status, 401);
    const { error, requestId, ...fields } = JSON.parse(response.bytes);
    assert.equal(error, 'GATEWAY_UNAUTHORIZED');
    assert.match(requestId, /^[a-f0-9-]{36}$/);
    assert.deepEqual(fields, {});
    assert.ok(calls.every(([sql]) => !/^(UPDATE|INSERT)/.test(sql)));
  }
});

test('sync limits and orders candidates while bind also checks eligible cards outside the list', async () => {
  const { database } = ingestDatabase();
  const query = database.query.bind(database);
  const cards = Array.from({ length: 16 }, (_, i) => ({
    device_id: 'new_' + i,
    display_name: '界'.repeat(80),
    location: '界'.repeat(80),
  }));
  let truncated = true;
  database.query = async (sql, params) => {
    if (sql.includes('RETURNING last_seen_at')) return { rows: [{ last_seen_at: time }] };
    if (sql.includes('count(*) OVER ()')) {
      assert.match(sql, /ORDER BY d\.created_at DESC,\s*d\.device_id LIMIT \$2/);
      assert.deepEqual(params, ['owner_test', 16]);
      return { rows: cards.map((card) => ({ ...card, truncated })) };
    }
    if (sql.startsWith('SELECT owner_id,active')) {
      assert.deepEqual(params, ['older_card']);
      return { rows: [{ owner_id: 'owner_test', active: true, archived_at: null }] };
    }
    return query(sql, params);
  };
  const gateway = iotGatewayHandler(() => database, env);
  for (truncated of [true, false]) {
    const response = await request(gateway, sync);
    assert.equal(response.status, 200);
    const body = JSON.parse(response.bytes);
    assert.deepEqual(body.candidates, cards);
    assert.equal(body.candidates_truncated, truncated);
  }
  const response = await request(gateway, { ...pair, device_id: 'older_card' });
  assert.equal(response.status, 201);
  assert.equal(JSON.parse(response.bytes).binding.device_id, 'older_card');
});
