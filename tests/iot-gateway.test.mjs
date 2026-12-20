import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  deviceFingerprint,
  gatewayReady,
  listGateways,
  loraCredentialContext,
} from '../server/iot-gateway-data.js';
import { validateGatewayAction } from '../server/iot-gateway-validation.js';
import { iotGatewayHandler, iotGatewaysHandler } from '../server/iot-gateway.js';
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

test('Gateway schema requires both diagnostics columns introduced in 019', async () => {
  const existing = new Set();
  const database = {
    query(sql) {
      assert.match(sql, /to_regclass\('meter_app\.iot_gateway_bindings'\)/);
      assert.match(sql, /to_regclass\('meter_app\.iot_source_identifiers'\)/);
      assert.match(
        sql,
        /count\(\*\) = 2 FROM pg_catalog\.pg_attribute[\s\S]*attname IN \('diagnostics','node_diagnostics'\)/,
      );
      return { rows: [{ ready: existing.size === 2 }] };
    },
  };
  assert.equal(await gatewayReady(database, env), false);
  existing.add('diagnostics');
  assert.equal(await gatewayReady(database, env), false);
  existing.add('node_diagnostics');
  assert.equal(await gatewayReady(database, env), true);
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

test('Gateway creation requires an explicit LAN IoT origin and preserves the port in its credential', async (t) => {
  t.mock.method(console, 'error', () => {});
  const origin = 'https://192.0.2.10:8443';
  const admin = { id: 'owner_test', role: 'admin', active: true, auth_version: 1 };
  const gateway = { gateway_id: 'gateway_test' };
  const calls = [];
  const db = {
    async query(sql) {
      calls.push(sql);
      if (
        sql.includes('FROM meter_app.sessions') ||
        sql.startsWith('SELECT * FROM meter_app.users')
      )
        return { rows: [admin] };
      if (sql.includes('to_regclass')) return { rows: [{ ready: true }] };
      if (sql.includes('RETURNING hits')) return { rows: [{ hits: 1 }] };
      if (sql.startsWith('SELECT count(*)::int')) return { rows: [{ count: 0 }] };
      if (sql.startsWith('INSERT INTO meter_app.iot_gateways')) return { rows: [gateway] };
      return { rows: [] };
    },
    async connect() {
      return this;
    },
    release() {},
  };
  const req = {
    method: 'POST',
    headers: {
      origin,
      'content-type': 'application/json',
      'x-meter-user': admin.id,
      cookie: '__Host-meter_session=' + bearer,
    },
    body: { action: 'create', gateway_id: gateway.gateway_id },
  };
  async function create(IOT_PUBLIC_ORIGIN) {
    const res = {
      setHeader() {},
      end(value) {
        this.body = JSON.parse(value);
      },
    };
    await iotGatewaysHandler(() => db, { ...env, APP_ORIGIN: origin, IOT_PUBLIC_ORIGIN })(req, res);
    return res;
  }
  const disabled = await create(undefined);
  assert.equal(disabled.statusCode, 503);
  assert.equal(disabled.body.error, 'IOT_CLOUD_NOT_CONFIGURED');
  assert.equal(calls.includes('BEGIN'), false);
  const created = await create(origin);
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.gateway_credentials.endpoint, origin + '/api/iot-gateway');
});

const time = '2026-12-16T01:00:02Z';
const writeTime = '2026-12-16T01:00:09Z';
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
      else if (sql.includes('RETURNING last_received_at')) {
        rows = [{ last_received_at: sql.includes('last_received_at=now()') ? time : writeTime }];
      } else if (sql.startsWith('SELECT payload_hash')) {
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
    const { database, calls } = ingestDatabase();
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
    const [heartbeatUpdate] = calls.findLast(([sql]) => sql.includes('RETURNING last_received_at'));
    // origin/main uses the transaction clock even if the row lock delays the write.
    assert.match(heartbeatUpdate, /SET last_received_at=now\(\)/);
    if (IOT_GATEWAY_ENABLED === '1')
      assert.match(heartbeatUpdate, /last_transport='wifi',last_wifi_at=statement_timestamp\(\)/);
    else assert.doesNotMatch(heartbeatUpdate, /last_wifi_at/);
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
      assert.match(sql, /ORDER BY d\.device_id LIMIT \$2/);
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

const diagnostics = {
  rejected_records: 0,
  last_rejected_event_id: '界'.repeat(64),
  last_rejected_code: null,
  quarantined_records: 0xffffffff,
  lost_records: 1,
  candidates_unavailable: false,
};
const nodeCounters = { quota_not_admitted: 0xffffffff, quarantined_records: 0 };

test('sync diagnostics accept complete, partial, empty and missing reports', () => {
  for (const body of [
    sync,
    { ...sync, diagnostics: {} },
    { ...sync, diagnostics: { last_rejected_event_id: null, last_rejected_code: 'X'.repeat(32) } },
    { ...sync, nodes: [{ ...reported, quota_not_admitted: 1 }] },
    { ...sync, diagnostics, nodes: [{ ...reported, ...nodeCounters }] },
  ]) {
    assert.equal(validateGatewayAction(body), body);
  }
});

test('sync diagnostics reject unknown keys and invalid lengths, types and ranges', () => {
  for (const bad of [
    null,
    [],
    0,
    { extra: 1 },
    { rejected_records: -1 },
    { rejected_records: 1.5 },
    { quarantined_records: 0x100000000 },
    { lost_records: '1' },
    { last_rejected_event_id: '界'.repeat(65) },
    { last_rejected_event_id: 42 },
    { last_rejected_code: 'X'.repeat(33) },
    { candidates_unavailable: 0 },
  ]) {
    invalid({ ...sync, diagnostics: bad });
  }
  for (const bad of [
    { extra: 0 },
    { quota_not_admitted: -1 },
    { quota_not_admitted: '2' },
    { quarantined_records: null },
    { quarantined_records: 0x100000000 },
  ]) {
    invalid({ ...sync, nodes: [{ ...reported, ...bad }] });
  }
  invalid({ ...sync, extra: 1 });
  invalid({ ...pair, diagnostics });
});

test('sync merges partial node counters, including explicit zeros and omitted fields', async () => {
  const { database } = ingestDatabase();
  const query = database.query.bind(database);
  let saved = [];
  let lastDiagnostics;
  database.query = async (sql, params) => {
    if (sql.startsWith('SELECT node_diagnostics')) return { rows: [{ node_diagnostics: saved }] };
    if (sql.includes('RETURNING last_seen_at')) {
      assert.match(sql, /node_diagnostics=COALESCE\(\$7::json,node_diagnostics\)/);
      lastDiagnostics = params[5] && JSON.parse(params[5]);
      if (params[6] !== null) saved = JSON.parse(params[6]);
      return { rows: [{ last_seen_at: time }] };
    }
    return query(sql, params);
  };
  const gateway = iotGatewayHandler(() => database, env);
  const nodes = Array.from({ length: 127 }, (_, i) => ({
    ...reported,
    lora_node_id: 2 + i,
    seen_age_s: 0xffffffff,
    rssi: -123.12345,
    snr: -4.2,
    status_flags: 255,
    device_fingerprint: '7c98d70e',
    ...nodeCounters,
  }));
  const fullSync = { ...sync, diagnostics, nodes };
  assert.ok(Buffer.byteLength(JSON.stringify(fullSync)) > 16384);
  assert.equal((await request(gateway, fullSync)).status, 200);
  const initial = nodes.map(({ lora_node_id }) => ({ lora_node_id, ...nodeCounters }));
  assert.deepEqual(lastDiagnostics, diagnostics);
  assert.deepEqual(saved, initial);
  const partial = [
    { ...reported, quota_not_admitted: 0 },
    { ...reported, lora_node_id: 3 },
  ];
  assert.equal((await request(gateway, { ...sync, nodes: partial })).status, 200);
  assert.equal((await request(gateway, sync)).status, 200);
  assert.equal(lastDiagnostics, null);
  assert.deepEqual(saved, [{ ...initial[0], quota_not_admitted: 0 }, ...initial.slice(1)]);
  const oversizedIngest = relay({ ...power, extra: 'x'.repeat(16400) });
  assert.equal((await request(gateway, oversizedIngest)).status, 413);
  assert.equal((await request(gateway, { ...sync, firmware: 'x'.repeat(16400) })).status, 413);
});

test('Gateway card projections include sync diagnostics for admins only', async () => {
  const node_diagnostics = [{ lora_node_id: 2, ...nodeCounters }];
  for (const role of ['admin', 'operator']) {
    const database = {
      async query(sql) {
        if (!sql.includes('FROM meter_app.iot_gateways')) return { rows: [] };
        assert.equal(sql.includes('diagnostics,node_diagnostics'), role === 'admin');
        return {
          rows: [
            {
              gateway_id: 'gateway_test',
              ...(role === 'admin' ? { diagnostics, node_diagnostics } : {}),
            },
          ],
        };
      },
    };
    const [card] = await listGateways(database, { role, id: 'user_test' }, false);
    assert.deepEqual(card.diagnostics, role === 'admin' ? diagnostics : undefined);
    assert.deepEqual(card.node_diagnostics, role === 'admin' ? node_diagnostics : undefined);
  }
});
