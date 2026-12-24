import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { gasCheckpoint, gasHeartbeat, gasLive, gasTrend } from './fixtures/iot-gas.mjs';
import {
  iotGasDeadline,
  iotWatchHandler,
  recordIotGasTrend,
  saveIotGasLive,
} from '../server/iot-gas.js';
import {
  iotGasHourlyConsumption,
  validateIotGasEvent,
  validateIotEvent as validateEvent,
  iotCloudEndpoint,
  iotNodeConfig,
  IOT_NODE_PROFILES,
  validateIotHeartbeat,
  iotPresence,
  formatIotReading,
  validIotName,
  iotConnectionConfig,
} from '../iot-contract.js';
import {
  iotProvisioningEndpoint,
  iotIngestHandler,
  iotDevicesHandler,
  iotRefreshHandler,
} from '../server/iot.js';
import {
  deviceFingerprint,
  gatewayReady,
  listGateways,
  loraCredentialContext,
  validateGatewayAction,
  iotGatewayHandler,
  iotGatewaysHandler,
} from '../server/iot-gateway.js';
import { tokenHash } from '../server/auth.js';
import { authHandler } from '../server/auth-handlers.js';
import { openIotCredential, sealIotCredential } from '../server/iot-credential.js';

test('card names support ordinary multilingual text and repeatable connection JSON never contains a key', () => {
  for (const name of ['', 'Warehouse 1', '仓库电表', 'Gudang', '<img src=x>'])
    assert.equal(validIotName(name), true);
  for (const name of [null, ' x', 'x\n', 'x\u0000y', '\ud800', 'a'.repeat(81)])
    assert.equal(validIotName(name), false);
  const device = {
    device_id: 'source_1',
    meter_id: 'meter-1',
    meter_profile: 'schneider-pm5100-dr',
    token_hash: 'private',
    credential: 'private',
  };
  const config = iotConnectionConfig(device, 'https://iot.example.com/api/iot-ingest');
  assert.equal(JSON.parse(config).meter_profile, 'schneider-pm5100-dr');
  const legacyConfig = iotConnectionConfig(
    { ...device, meter_profile: 'schneider-pm5100' },
    'https://iot.example.com/api/iot-ingest',
  );
  assert.equal(JSON.parse(legacyConfig).meter_profile, 'schneider-pm5100');
  assert.doesNotMatch(config, /private|credential|token_hash|bearer/);
  assert.equal(iotConnectionConfig(device, 'http://iot.example.com/api/iot-ingest'), null);
  assert.equal(
    iotConnectionConfig(
      { ...device, device_id: 'bad"id' },
      'https://iot.example.com/api/iot-ingest',
    ),
    null,
  );
});
test('monitoring rounds to at most three decimals without changing exact stored input', () => {
  for (const [input, expected] of [
    ['123.000001', '123'],
    ['12.345499', '12.345'],
    ['12.345500', '12.346'],
    ['0.000499', '0'],
    ['0.000500', '0.001'],
    ['999999999999.999999', '1000000000000'],
    ['0', '0'],
    ['', '-'],
    [null, '-'],
  ])
    assert.equal(formatIotReading(input), expected);
  const raw = '123.456789';
  assert.equal(formatIotReading(raw), '123.457');
  assert.equal(raw, '123.456789');
});
const validateIotEvent = (value) => validateEvent(value, Date.parse('2026-11-05T02:00:00Z'));
const event = () => ({
  schema_version: 1,
  event_id: 'sample_1',
  device_id: 'test_device',
  meter_id: 'meter_1',
  meter_profile: 'fort',
  event_type: 'checkpoint',
  captured_at: '2026-11-05T01:00:02Z',
  started_at: '2026-11-05T01:00:01Z',
  scheduled_at: '2026-11-05T01:00:00Z',
  quality: 'valid',
  readings: { active_energy_kwh: '123.000001' },
});
test('heartbeat has no measurement, event identity or device-clock dependency and rejects extra fields', () => {
  const beat = {
    schema_version: 1,
    event_type: 'heartbeat',
    device_id: 'test_device',
    meter_id: 'meter_1',
    meter_profile: 'fort',
  };
  assert.deepEqual(validateIotHeartbeat(beat), beat);
  assert.deepEqual(validateIotHeartbeat(Object.fromEntries(Object.entries(beat).reverse())), beat);
  assert.throws(() => validateIotEvent(beat));
  for (const patch of [
    { readings: {} },
    { readings: { active_energy_kwh: '0' } },
    { event_id: 'not_a_reading' },
    { captured_at: '2026-11-05T01:00:00Z' },
    { schema_version: 2 },
    { event_type: 'telemetry' },
    { device_id: '../bad' },
    { meter_id: null },
    { meter_profile: '' },
    { owner_id: 'forged' },
  ])
    assert.throws(() => validateIotHeartbeat({ ...beat, ...patch }));
  for (const bad of [null, [], 'heartbeat', false]) assert.throws(() => validateIotHeartbeat(bad));
});

test('presence uses server receipt freshness, expires at three minutes and never infers Modbus health', () => {
  const now = Date.parse('2026-11-05T02:00:00Z');
  const device = { active: true, last_received_at: '2026-11-05T01:57:01Z' };
  assert.equal(iotPresence(device, now), 'connected');
  assert.equal(iotPresence(device, now + 1000), 'offline');
  assert.equal(iotPresence({ ...device, last_received_at: null }, now), 'unknown');
  assert.equal(iotPresence({ ...device, last_received_at: 'invalid' }, now), 'unknown');
  assert.equal(
    iotPresence({ ...device, last_received_at: '2026-11-05T02:00:01Z' }, now),
    'unknown',
  );
  assert.equal(iotPresence(device, NaN), 'unknown');
  assert.equal(iotPresence({ ...device, active: false }, now), 'disabled');
});
test('a node that only the Gateway hears has its own state, never the state of a direct contact', () => {
  const now = Date.parse('2026-11-05T02:00:00Z');
  const old = '2026-11-05T01:00:00Z';
  const device = {
    active: true,
    last_received_at: old,
    gateway_contact_at: '2026-11-05T01:57:01Z',
  };
  assert.equal(iotPresence(device, now), 'gateway');
  assert.equal(iotPresence({ ...device, last_received_at: null }, now), 'gateway');
  assert.equal(iotPresence(device, now + 1000), 'offline');
  assert.equal(iotPresence({ ...device, last_received_at: null }, now + 1000), 'unknown');
  assert.equal(
    iotPresence({ ...device, last_received_at: '2026-11-05T01:59:00Z' }, now),
    'connected',
  );
  assert.equal(iotPresence({ ...device, active: false }, now), 'disabled');
  assert.equal(iotPresence(device, NaN), 'unknown');
  for (const gateway_contact_at of [null, undefined, 'invalid', '2026-11-05T02:00:01Z'])
    assert.equal(iotPresence({ ...device, gateway_contact_at }, now), 'offline');
});
test('IoT preserves exact primary kWh and validates firmware capture windows without changing input', () => {
  const e = event(),
    copy = structuredClone(e);
  assert.equal(validateIotEvent(e).readings.active_energy_kwh, '123.000001');
  assert.deepEqual(e, copy);
  const reversed = Object.fromEntries(Object.entries(e).reverse());
  assert.equal(JSON.stringify(validateIotEvent(e)), JSON.stringify(validateIotEvent(reversed)));
  for (const patch of [
    { captured_at: '2026-11-05T01:00:06Z' },
    { started_at: '2026-11-05T00:59:59Z' },
    { scheduled_at: '2026-11-05T01:01:00Z' },
    { quality: 'missed' },
    { quality: 'invalid' },
    { readings: { active_energy_kwh: 123 } },
    { readings: { active_energy_kwh: '' } },
    { readings: { active_energy_kwh: 'NaN' } },
    { device_id: '../evil' },
    { owner_id: 'forged' },
    { captured_at: '2026-02-30T01:00:00Z' },
  ])
    assert.throws(() => validateIotEvent({ ...e, ...patch }));
  const telemetry = { ...e, event_type: 'telemetry' };
  delete telemetry.started_at;
  delete telemetry.scheduled_at;
  assert.equal(validateIotEvent(telemetry).event_type, 'telemetry');
  assert.throws(() => validateIotEvent({ ...telemetry, started_at: e.started_at }));
});
test('device ingestion fails closed before database access when disabled or unauthenticated', async () => {
  for (const [env, req, status] of [
    [{}, { method: 'POST', headers: {} }, 503],
    [{ IOT_ENABLED: '1' }, { method: 'GET', headers: {} }, 405],
    [
      { IOT_ENABLED: '1' },
      { method: 'POST', headers: { cookie: 'synthetic-browser-session' } },
      401,
    ],
  ]) {
    let called = false;
    const res = {
      setHeader() {},
      end(body) {
        this.body = JSON.parse(body);
      },
    };
    await iotIngestHandler(() => {
      called = true;
      throw Error('must not connect');
    }, env)(req, res);
    assert.equal(res.statusCode, status);
    assert.equal(called, false);
  }
});

test('IoT current remains optional and exact, with explicit phases and stable retry serialization', () => {
  const e = event();
  const readings = {
    current_l3_a: '0',
    current_l1_a: '12.000001',
    active_energy_kwh: '123.000001',
    current_l2_a: '11.4',
  };
  const normalized = validateIotEvent({ ...e, readings });
  assert.deepEqual(normalized.readings, {
    active_energy_kwh: '123.000001',
    current_l1_a: '12.000001',
    current_l2_a: '11.4',
    current_l3_a: '0',
  });
  assert.equal(
    JSON.stringify(normalized),
    JSON.stringify(
      validateIotEvent({ ...e, readings: Object.fromEntries(Object.entries(readings).reverse()) }),
    ),
  );
  assert.equal(
    validateIotEvent({ ...e, readings: { active_energy_kwh: '123', current_a: '0.000001' } })
      .readings.current_a,
    '0.000001',
  );
  assert.deepEqual(validateIotEvent(e).readings, e.readings);
  for (const patch of [
    { current_a: 12 },
    { current_a: '' },
    { current_a: '-1' },
    { current_a: null },
    { voltage_v: '220' },
    { current_a: '1', current_l1_a: '1' },
  ])
    assert.throws(() => validateIotEvent({ ...e, readings: { ...e.readings, ...patch } }));
});

test('device management rejects unsupported methods before connecting', async () => {
  const res = {
    setHeader() {},
    end(body) {
      this.body = JSON.parse(body);
    },
  };
  await iotDevicesHandler(() => {
    throw Error('must not connect');
  })({ method: 'GET' }, res);
  assert.equal(res.statusCode, 405);
});

test('node provisioning emits the reviewed firmware macros for stable HTTPS and valid configurable profiles', () => {
  const origin = 'https://iot.example.com';
  const device = { device_id: 'dev_source', meter_id: 'meter_1', meter_profile: 'fort' };
  const key = 'k'.repeat(43);
  const config = iotNodeConfig(device, key, iotCloudEndpoint(origin));
  for (const name of [
    'IOT_DEV_ENABLED',
    'IOT_DEV_ENDPOINT',
    'IOT_DEV_DEVICE_ID',
    'IOT_DEV_METER_ID',
    'IOT_DEV_METER_PROFILE',
    'IOT_DEV_BEARER',
  ])
    assert.ok(config.includes('#define ' + name + ' '));
  assert.ok(config.includes('"https://iot.example.com/api/iot-ingest"'));
  assert.ok(config.includes('"' + key + '"'));
  for (const profile of IOT_NODE_PROFILES)
    assert.ok(iotNodeConfig({ ...device, meter_profile: profile }, key, iotCloudEndpoint(origin)));
  for (const bad of [
    'http://127.0.0.1:3000',
    'https://localhost',
    'https://192.0.2.10',
    'https://test.local',
    'https://test.internal',
    origin + '/',
    origin + '?secret=x',
    'https://user:password@iot.example.com',
  ])
    assert.equal(iotCloudEndpoint(bad), null);
  for (const bad of [
    origin + '/api/iot-ingest?key=x',
    origin + '/elsewhere',
    'http://iot.example.com/api/iot-ingest',
  ])
    assert.equal(iotNodeConfig(device, key, bad), null);
  assert.equal(
    iotNodeConfig({ ...device, device_id: 'id"\n#define OTHER 1' }, key, iotCloudEndpoint(origin)),
    null,
  );
  assert.match(
    iotNodeConfig({ ...device, meter_profile: 'custom-profile' }, key, iotCloudEndpoint(origin)),
    /IOT_DEV_METER_PROFILE "custom-profile"/,
  );
  assert.ok(IOT_NODE_PROFILES.includes('schneider-pm5100-dr'));
  assert.ok(!IOT_NODE_PROFILES.includes('schneider-pm5100'));
  assert.match(
    iotNodeConfig(
      { ...device, meter_profile: 'schneider-pm5100-dr' },
      key,
      iotCloudEndpoint(origin),
    ),
    /#define IOT_DEV_METER_PROFILE "schneider-pm5100-dr"/,
  );
  assert.equal(
    iotNodeConfig({ ...device, meter_profile: 'bad\"profile' }, key, iotCloudEndpoint(origin)),
    null,
  );
  assert.equal(iotNodeConfig(device, 'wrong', iotCloudEndpoint(origin)), null);
});

test('only an explicit IoT origin permits LAN hosts and ports in the connection and firmware files', () => {
  const device = { device_id: 'dev_source', meter_id: 'meter_1', meter_profile: 'fort' };
  for (const origin of [
    'https://192.0.2.10:8443',
    'https://meter:8443',
    'https://meter.local',
    'https://meter.internal',
    'https://server.example:8443',
  ]) {
    assert.equal(iotProvisioningEndpoint({ APP_ORIGIN: origin }), null);
    assert.equal(iotProvisioningEndpoint({ APP_ORIGIN: origin, IOT_PUBLIC_ORIGIN: '' }), null);
    const endpoint = origin + '/api/iot-ingest';
    assert.equal(iotProvisioningEndpoint({ IOT_PUBLIC_ORIGIN: origin }), endpoint);
    assert.equal(JSON.parse(iotConnectionConfig(device, endpoint)).endpoint, endpoint);
    assert.ok(
      iotNodeConfig(device, 'x'.repeat(43), endpoint).includes(`IOT_DEV_ENDPOINT "${endpoint}"`),
    );
  }
  for (const origin of [
    'https://localhost',
    'https://localhost.:8443',
    'http://192.0.2.10:8443',
    'https://[2001:db8::1]:8443',
    'https://192.0.2.10:443',
    'https://192.0.2.10:8443/',
    'https://192.0.2.10:8443/path',
    'https://192.0.2.10:8443?query',
    'https://192.0.2.10:8443#hash',
    'https://-meter.local:8443',
  ]) {
    assert.equal(
      iotProvisioningEndpoint({
        IOT_PUBLIC_ORIGIN: origin,
        APP_ORIGIN: 'https://server.example',
      }),
      null,
    );
  }
  assert.equal(
    iotProvisioningEndpoint({ APP_ORIGIN: 'https://server.example' }),
    'https://server.example/api/iot-ingest',
  );
});

test('reference node wire examples are accepted with exact six-decimal readings and UTC capture windows', () => {
  const checkpoint = {
    schema_version: 1,
    event_id: 'cp_20762_04',
    device_id: 'dev_source',
    meter_id: 'meter_1',
    meter_profile: 'fort',
    event_type: 'checkpoint',
    captured_at: '2026-11-05T01:00:02Z',
    quality: 'valid',
    readings: { active_energy_kwh: '123.000001' },
    scheduled_at: '2026-11-05T01:00:00Z',
    started_at: '2026-11-05T01:00:01Z',
  };
  assert.equal(validateIotEvent(checkpoint).readings.active_energy_kwh, '123.000001');
  const telemetry = {
    schema_version: 1,
    event_id: 'live_12345678_00000001',
    device_id: 'dev_source',
    meter_id: 'meter_1',
    meter_profile: 'acrel-adl400',
    event_type: 'telemetry',
    captured_at: '2026-11-05T01:00:00Z',
    quality: 'valid',
    readings: { active_energy_kwh: '0.000000' },
  };
  assert.equal(validateIotEvent(telemetry).readings.active_energy_kwh, '0.000000');
});

test('manual refresh endpoint fails closed for GET and is unavailable until enabled', async () => {
  let used = false;
  const result = async (req, env = {}) => {
    const res = {
      setHeader() {},
      end(payload) {
        this.payload = JSON.parse(payload);
      },
    };
    await iotRefreshHandler(() => {
      used = true;
      throw Error('database must not be touched');
    }, env)(req, res);
    return res.statusCode;
  };
  assert.equal(await result({ method: 'GET', headers: {} }), 405);
  assert.equal(await result({ method: 'POST', headers: {} }), 503);
  assert.equal(used, false);
});

test('legacy power readings keep their fixed retry bytes and reject all gas metrics', () => {
  const wire =
    '{"schema_version":1,"event_id":"sample_1","device_id":"test_device","meter_id":"meter_1","meter_profile":"fort","event_type":"checkpoint","captured_at":"2026-11-05T01:00:02Z","quality":"valid","readings":{"active_energy_kwh":"123.000001"},"scheduled_at":"2026-11-05T01:00:00Z","started_at":"2026-11-05T01:00:01Z"}';
  const actual = JSON.stringify(validateIotEvent(event()));
  assert.equal(actual, wire);
  assert.equal(
    createHash('sha256').update(actual).digest('hex'),
    createHash('sha256').update(wire).digest('hex'),
  );
  for (const key of Object.keys(gasLive('test_device', '2026-11-05T01:00:00Z').readings))
    assert.throws(
      () =>
        validateIotEvent({
          ...event(),
          readings: { ...event().readings, [key]: '1' },
        }),
      /INVALID_IOT_EVENT/,
    );
});

test('gas checkpoints accept every whole UTC hour and require the matching event ID and capture window', () => {
  const now = Date.parse('2026-12-02T00:00:00Z');
  for (let hour = 0; hour < 24; hour++) {
    const time = '2026-12-01T' + String(hour).padStart(2, '0') + ':00:00Z';
    const checkpoint = gasCheckpoint('gas_source', time);
    assert.deepEqual(validateIotGasEvent(checkpoint, now), checkpoint);
  }
  const good = gasCheckpoint('gas_source', '2026-12-01T05:00:00Z');
  for (const change of [
    gasCheckpoint('gas_source', '2026-12-01T05:30:00Z'),
    { event_id: 'gas_20261201T07Z' },
    { started_at: '2026-12-01T04:59:59Z' },
    { started_at: '2026-12-01T05:00:04Z', captured_at: '2026-12-01T05:00:06Z' },
    { captured_at: '2026-12-01T05:00:03Z' },
    { alarms: ['link_lost'] },
  ])
    assert.throws(() => validateIotGasEvent({ ...good, ...change }, now), /INVALID_IOT_EVENT/);
  assert.throws(() => validateIotGasEvent(event(), now), /INVALID_IOT_EVENT/);
});

test('gas live permits signed temperature and measured zero and rejects hybrid or malformed bodies', () => {
  const now = Date.parse('2026-12-01T05:00:00Z');
  const live = gasLive('gas_source', '2026-12-01T05:00:00Z');
  assert.deepEqual(validateIotGasEvent(live, now), live);
  const reordered = Object.fromEntries(Object.entries(live).reverse());
  reordered.readings = Object.fromEntries(Object.entries(live.readings).reverse());
  assert.equal(
    JSON.stringify(validateIotGasEvent(reordered, now)),
    JSON.stringify(validateIotGasEvent(live, now)),
  );
  const readings = live.readings;
  for (const change of [
    { readings: {} },
    { readings: { ...readings, active_energy_kwh: '1' } },
    { readings: { ...readings, current_a: '1' } },
    { readings: { ...readings, actual_flow_m3h: '-1' } },
    { readings: { ...readings, pressure_kpa: '-0' } },
    { readings: { ...readings, temperature_c: '-1.0000001' } },
    { readings: { ...readings, temperature_c: '1e2' } },
    { readings: { ...readings, standard_volume_nm3: 70 } },
    { readings: { ...readings, standard_volume_nm3: '1,2' } },
    { event_id: 'unused' },
    { scheduled_at: live.captured_at },
    { started_at: live.captured_at },
    { alarms: ['unknown'] },
    { alarms: 'link_lost' },
  ])
    assert.throws(() => validateIotGasEvent({ ...live, ...change }, now), /INVALID_IOT_EVENT/);
  assert.throws(() => validateIotEvent(live), /INVALID_IOT_EVENT/);
});

test('gas hourly consumption keeps measured zero, exact small deltas and gaps at both missing endpoints and counter drops', () => {
  const start = Date.parse('2026-11-30T17:00:00Z');
  const results = iotGasHourlyConsumption(
    ['99999999.999999', '0.000001', '0.000001', '5.000001', '2', null, '3'].flatMap((total, i) =>
      total === null
        ? []
        : [
            {
              hour: new Date(start + i * 3600000).toISOString(),
              standard_volume_nm3: total,
            },
          ],
    ),
    start,
  );
  assert.equal(results.length, 24);
  assert.deepEqual(results.slice(0, 7), [0.000002, 0, 5, null, null, null, null]);
  for (const [before, after, expected] of [
    ['90', '8', null],
    ['91', '10', null],
    ['91', '9', 18],
  ]) {
    const records = [before, after].map((total, i) => ({
      hour: new Date(start + i * 3600000).toISOString(),
      standard_volume_nm3: total,
    }));
    assert.equal(iotGasHourlyConsumption(records, start, '100')[0], expected);
  }
});

test('gas trend normalizes reordered retries and preserves required and optional decimal strings', () => {
  const good = gasTrend('gas_source', '2026-12-04T03:05:00Z');
  const now = Date.parse(good.scheduled_at);
  assert.equal(good.event_id, 'gast_20261204T0305Z');
  assert.deepEqual(validateIotGasEvent(good, now), good);
  const readings = {
    ...good.readings,
    actual_flow_m3h: '0',
    pressure_kpa: '101.000000',
    temperature_c: '-1.123456',
  };
  const sample = { ...good, readings };
  const reordered = Object.fromEntries(Object.entries(sample).reverse());
  reordered.readings = Object.fromEntries(Object.entries(readings).reverse());
  assert.deepEqual(validateIotGasEvent(sample, now), sample);
  assert.equal(
    JSON.stringify(validateIotGasEvent(reordered, now)),
    JSON.stringify(validateIotGasEvent(sample, now)),
  );
  for (const captured_at of [good.scheduled_at, '2026-12-04T03:05:30Z'])
    assert.equal(validateIotGasEvent({ ...good, captured_at }, now).captured_at, captured_at);
  assert.throws(() => validateIotEvent(good), /INVALID_IOT_EVENT/);
});

test('gas trend rejects extra or missing fields, wrong binding format and invalid readings', () => {
  const good = gasTrend('gas_source', '2026-12-04T03:05:00Z');
  const now = Date.parse(good.scheduled_at);
  const reject = (value) =>
    assert.throws(() => validateIotGasEvent(value, now), /INVALID_IOT_EVENT/);
  for (const key of Object.keys(good)) {
    const incomplete = { ...good };
    delete incomplete[key];
    reject(incomplete);
  }
  for (const patch of [
    { schema_version: '1' },
    { quality: 'invalid' },
    { event_type: 'checkpoint' },
    { meter_profile: 'fort' },
    { device_id: '../bad' },
    { meter_id: 'x'.repeat(65) },
    { event_id: 'gas_20261204T03Z' },
    { event_id: 'gast_20261204T0306Z' },
    { alarms: [] },
    { started_at: good.scheduled_at },
    { unknown: 0 },
  ])
    reject({ ...good, ...patch });
  for (const readings of [
    null,
    [],
    {},
    { standard_volume_nm3: '1' },
    { standard_flow_nm3h: '1' },
    { ...good.readings, active_energy_kwh: '0' },
    { ...good.readings, standard_volume_nm3: '-1' },
    { ...good.readings, standard_flow_nm3h: '-0' },
    { ...good.readings, actual_flow_m3h: '-1' },
    { ...good.readings, pressure_kpa: '-1' },
    { ...good.readings, temperature_c: '-1.1234567' },
    { ...good.readings, temperature_c: 1 },
    { ...good.readings, standard_flow_nm3h: '1e2' },
    { ...good.readings, standard_flow_nm3h: '1,25' },
    { ...good.readings, standard_flow_nm3h: '1.1234567' },
  ])
    reject({ ...good, readings });
});

test('gas trend enforces strict UTC dates, slot alignment and both timestamp boundaries', () => {
  const good = gasTrend('gas_source', '2026-12-04T03:05:00Z');
  const start = Date.parse(good.scheduled_at);
  const resumed = { ...good, captured_at: good.scheduled_at };
  assert.deepEqual(validateIotGasEvent(resumed, start - 300000), resumed);
  for (const [value, now] of [
    [resumed, start - 300001],
    [good, start - 300000],
    [gasTrend('gas_source', '2026-12-04T03:06:00Z'), start],
    [gasTrend('gas_source', '2026-12-04T03:05:01Z'), start],
    [gasTrend('gas_source', '2026-11-31T03:05:00Z'), start],
    [{ ...good, captured_at: '2026-12-04T03:04:59Z' }, start],
    [{ ...good, captured_at: '2026-12-04T03:07:01Z' }, start],
    [{ ...good, captured_at: '2026-12-04T03:05:01+00:00' }, start],
    [{ ...good, captured_at: '2026-12-04T03:05:01.000Z' }, start],
    [{ ...good, scheduled_at: '2026-12-04T03:05:00.000Z' }, start],
  ])
    assert.throws(() => validateIotGasEvent(value, now), /INVALID_IOT_EVENT/);
});

test('gas hourly range deltas are exact decimal strings and include the final boundary hour', () => {
  const start = Date.parse('2026-12-01T00:00:00Z');
  const records = [
    [0, '0'],
    [1, '12345678987654321.123456'],
    [2, '12345678987654321.123456'],
    [167, '99999999.999999'],
    [168, '0.000001'],
  ].map(([i, total]) => ({
    hour: new Date(start + i * 3600000).toISOString(),
    standard_volume_nm3: total,
  }));
  const values = iotGasHourlyConsumption(records, start, undefined, { hours: 168, asText: true });
  assert.equal(values.length, 168);
  assert.deepEqual(values.slice(0, 3), ['12345678987654321.123456', '0', null]);
  assert.equal(values[167], '0.000002');
});

test('gas trend storage checks all grants and applies database-time age and retention bounds', async () => {
  const payload = gasTrend('gas_source', '2026-12-04T03:05:00Z');
  const hash = 'same';
  const calls = [];
  let ready = false;
  let expired = true;
  let previous;
  const db = {
    async query(sql, args) {
      calls.push({ sql, args });
      if (sql.includes('has_table_privilege')) return { rows: [{ ready }] };
      if (sql.includes('AS expired')) return { rows: [{ expired }] };
      if (sql.startsWith('SELECT payload_hash')) return { rows: previous ? [previous] : [] };
      return { rows: [] };
    },
  };
  assert.deepEqual(await recordIotGasTrend(db, payload, hash), {
    status: 503,
    error: 'IOT_GAS_TREND_NOT_READY',
  });
  assert.equal(calls.length, 1);
  for (const grant of ['SELECT', 'INSERT', 'DELETE'])
    assert.ok(calls[0].sql.includes(`to_regclass('meter_app.iot_gas_trend'),'${grant}'`));
  calls.length = 0;
  ready = true;
  assert.deepEqual(await recordIotGasTrend(db, payload, hash), {
    status: 409,
    error: 'TREND_EXPIRED',
  });
  assert.equal(calls.length, 2);
  assert.match(calls[1].sql, /\$1::timestamptz < clock_timestamp\(\)/);
  assert.deepEqual(calls[1].args, [payload.captured_at, 14 * 24 * 60 * 60]);
  calls.length = 0;
  expired = false;
  assert.deepEqual(await recordIotGasTrend(db, payload, hash), {
    status: 201,
    event_id: payload.event_id,
    duplicate: false,
  });
  assert.equal(calls.length, 5);
  assert.match(calls[3].sql, /^INSERT INTO meter_app\.iot_gas_trend/);
  assert.match(calls[4].sql, /DELETE FROM meter_app\.iot_gas_trend\s+WHERE device_id=\$1/);
  assert.match(calls[4].sql, /scheduled_at < clock_timestamp\(\)/);
  assert.deepEqual(calls[4].args, [payload.device_id, 14]);
  calls.length = 0;
  previous = { payload_hash: hash };
  assert.deepEqual(await recordIotGasTrend(db, payload, hash), {
    status: 200,
    event_id: payload.event_id,
    duplicate: true,
  });
  assert.deepEqual(await recordIotGasTrend(db, payload, 'different'), {
    status: 409,
    error: 'EVENT_CONFLICT',
  });
  assert.equal(calls.length, 6);
  assert.ok(calls.every(({ sql }) => !/^INSERT|^DELETE/.test(sql)));
});

test('gas live display keeps the newest accepted sample across missing or out-of-order replies', async () => {
  const { retainGasSample } = await import('../iot-gauge.js');
  const first = { captured_at: '2026-12-04T12:00:00Z', readings: { standard_flow_nm3h: '0' } };
  const next = { captured_at: '2026-12-04T12:00:02Z', readings: { standard_flow_nm3h: '32.17' } };
  assert.equal(retainGasSample(undefined, null), undefined);
  assert.equal(retainGasSample(undefined, first), first);
  assert.equal(retainGasSample(first, next), next);
  assert.equal(retainGasSample(next, null), next);
  assert.equal(retainGasSample(next, first), next);
  // A device clock stepped back keeps updating: the later server receipt wins.
  const shown = { ...next, received_at: '2026-12-04T12:00:03Z' };
  const corrected = {
    captured_at: '2026-12-04T11:59:00Z',
    received_at: '2026-12-04T12:00:05Z',
    readings: { standard_flow_nm3h: '30.00' },
  };
  assert.equal(retainGasSample(shown, corrected), corrected);
  assert.equal(
    retainGasSample(corrected, { ...shown, received_at: '2026-12-04T12:00:01Z' }),
    corrected,
  );
});

test('gas watch accepts exactly one supported range with a device ID', async () => {
  const actor = { id: 'viewer', role: 'operator', must_change_password: false };
  const env = {
    APP_ORIGIN: 'https://workspace.example.com',
    AUTH_SECRET: 'q'.repeat(32),
    IOT_ENABLED: '1',
    IOT_GAS_ENABLED: '1',
  };
  const time = new Date('2026-12-04T03:05:59Z');
  let historyCalls = 0;
  const query = async (sql, args) => {
    if (sql.includes('meter_app.sessions')) return { rows: [actor] };
    if (sql.includes('meter_app.rate_limits')) return { rows: [{ hits: 1 }] };
    historyCalls++;
    if (sql.includes('has_table_privilege')) return { rows: [{ ready: true }] };
    if (sql.startsWith('SELECT clock_timestamp')) return { rows: [{ time }] };
    assert.deepEqual(args.slice(0, 4), ['viewer', true, 'gas_source', ['gas-turbine']]);
    if (sql.includes('AS checkpoints')) return { rowCount: 1, rows: [{ checkpoints: [] }] };
    return { rowCount: 1, rows: [{ points: [] }] };
  };
  const watch = iotWatchHandler(() => ({ query }), env);
  const get = async (params) => {
    const res = {
      setHeader() {},
      end(body) {
        this.body = JSON.parse(body);
      },
    };
    await watch(
      {
        method: 'GET',
        url: '/api/iot-watch?' + params,
        headers: { cookie: '__Host-meter_session=' + 'k'.repeat(43), 'x-meter-user': actor.id },
      },
      res,
    );
    return res;
  };
  const id = 'device_id=gas_source';
  for (const params of [
    'trend=6',
    '&trend=6',
    id + '&trend=',
    id + '&hours=6',
    id + '&hours=024',
    id + '&hours=24.0',
    id + '&hours=%2024',
    id + '&trend=12',
    id + '&hours=24&trend=6',
    id + '&hours=24&previous=1',
    id + '&day=2026-12-04&trend=6',
    id + '&trend=6&trend=6',
    id + '&hours=24&device_id=gas_source',
    id + '&trend=6&extra=1',
    'device_id=../bad&trend=6',
  ]) {
    const response = await get(params);
    assert.equal(response.statusCode, 400, params);
    assert.equal(response.body.error, 'INVALID_INPUT', params);
    assert.match(response.body.requestId, /^[a-f0-9-]{36}$/);
  }
  assert.equal(historyCalls, 0);
  for (const hours of [24, 168, 336]) {
    const response = await get('hours=' + hours + '&' + id);
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.hours, hours);
    assert.deepEqual(response.body.consumption_nm3, Array(hours).fill(null));
  }
  for (const hours of [6, 24, 168, 336]) {
    const response = await get(id + '&trend=' + hours);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, {
      ready: true,
      interval_seconds: 300,
      start: new Date(+time - hours * 3600000).toISOString(),
      end: time.toISOString(),
      points: [],
    });
  }
});

test('gas live persistence writes only the latest row and expired watches give a past deadline', async () => {
  const calls = [];
  const db = {
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows: [] };
    },
  };
  const sample = gasLive('gas_source', '2026-12-01T05:00:00Z');
  await saveIotGasLive(db, sample);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /INSERT INTO meter_app\.iot_gas_live/);
  assert.doesNotMatch(calls[0].sql, /iot_readings/);
  // A repost of the same capture second (e.g. a changed alarm set) still replaces the row;
  // only an older capture is ignored.
  assert.match(calls[0].sql, /captured_at<=EXCLUDED\.captured_at/);
  assert.deepEqual(calls[0].values, [
    sample.device_id,
    sample.captured_at,
    sample.readings,
    sample.alarms,
  ]);
  assert.equal(await iotGasDeadline(db, sample.device_id), 0);
  assert.match(calls[1].sql, /live_until>clock_timestamp/);
  assert.equal(
    await iotGasDeadline(
      { query: async () => ({ rows: [{ deadline: '1796097600' }] }) },
      sample.device_id,
    ),
    1796097600,
  );
  const res = { setHeader() {}, end() {} };
  await iotWatchHandler(() => assert.fail('database access when off'), { IOT_ENABLED: '1' })(
    { method: 'GET', headers: {} },
    res,
  );
  assert.equal(res.statusCode, 404);
});

test('gas heartbeat and live ingest require gas to be enabled and carry watch instructions', async () => {
  const env = { IOT_ENABLED: '1' };
  const send = async (profile, body, deadline, hits = 1) => {
    const queries = [];
    const client = {
      async query(sql) {
        queries.push(sql);
        if (sql.startsWith('SELECT d.*'))
          return {
            rows: [{ device_id: body.device_id, meter_profile: profile, meter_id: body.meter_id }],
          };
        if (sql.includes('RETURNING hits')) return { rows: [{ hits }] };
        if (sql.includes('has_table_privilege')) return { rows: [{ ready: true }] };
        if (sql.includes('AS deadline')) return { rows: deadline ? [{ deadline }] : [] };
        if (sql.includes('RETURNING last_received_at'))
          return { rows: [{ last_received_at: '2025-12-01T05:00:00Z' }] };
        return { rows: [] };
      },
      release() {},
    };
    const res = {
      setHeader() {},
      end(data) {
        this.body = JSON.parse(data);
      },
    };
    const handler = iotIngestHandler(() => ({ connect: async () => client }), env);
    await handler(
      {
        method: 'POST',
        body,
        headers: {
          'x-device-id': body.device_id,
          'content-type': 'application/json',
          authorization: 'Bearer ' + 'k'.repeat(43),
        },
      },
      res,
    );
    return { status: res.statusCode, body: res.body, queries };
  };
  const beat = gasHeartbeat('gas_source');
  const live = gasLive(beat.device_id, '2025-12-01T05:00:00Z');
  for (const body of [beat, live]) {
    const disabled = await send('gas-turbine', body);
    assert.equal(disabled.status, 503, body.event_type);
    assert.equal(disabled.body.error, 'IOT_GAS_NOT_READY', body.event_type);
    assert.ok(
      disabled.queries.every((sql) => !/iot_readings|iot_gas_live|last_received_at/.test(sql)),
      body.event_type,
    );
  }
  env.IOT_GAS_ENABLED = '1';
  const power = await send('fort', { ...beat, meter_profile: 'fort' }, '1796097600');
  assert.deepEqual(power.body, {
    event_type: 'heartbeat',
    device_id: beat.device_id,
    server_time: '2025-12-01T05:00:00Z',
    heartbeat_interval_seconds: 60,
  });
  assert.ok(power.queries.every((sql) => !sql.includes('iot_gas')));
  const idle = await send('gas-turbine', beat);
  assert.deepEqual(idle.body, { ...power.body, heartbeat_interval_seconds: 15 });
  const watched = await send('gas-turbine', beat, '1796097600');
  assert.deepEqual(watched.body, {
    ...idle.body,
    live_until_utc: 1796097600,
    live_interval_seconds: 2,
  });
  const accepted = await send('gas-turbine', live);
  assert.equal(accepted.status, 200);
  assert.deepEqual(accepted.body, {
    event_type: 'live',
    device_id: beat.device_id,
    live_until_utc: 0,
    live_interval_seconds: 2,
  });
  assert.ok(accepted.queries.every((sql) => !sql.includes('iot_readings')));
  const limited = await send('gas-turbine', live, '1796097600', 121);
  assert.equal(limited.status, 429);
  assert.ok(limited.queries.every((sql) => !sql.includes('iot_gas')));
});

test('gas gauge scale follows 1-2-5 steps and keeps a boundary value on its scale', async () => {
  const { gaugeStep, gaugeFraction, IOT_GAUGE } = await import('../iot-gauge.js');
  assert.equal(gaugeStep(0), IOT_GAUGE.min);
  assert.equal(gaugeStep(-3), IOT_GAUGE.min);
  assert.equal(gaugeStep(NaN), IOT_GAUGE.min);
  assert.equal(gaugeStep(12), 50);
  assert.equal(gaugeStep(49.9), 50);
  assert.equal(gaugeStep(50), 50);
  assert.equal(gaugeStep(50.01), 100);
  assert.equal(gaugeStep(101), 200);
  assert.equal(gaugeStep(450), 500);
  assert.equal(gaugeStep(1e9), IOT_GAUGE.max);
  assert.equal(gaugeFraction(25, 50), 0.5);
  assert.equal(gaugeFraction(75, 50), 1);
  assert.equal(gaugeFraction(-2, 50), 0);
  assert.equal(gaugeFraction(5, 0), 0);
});

test('gas gauge scale changes only after consecutive samples hold the new range', async () => {
  const { nextGaugeScale } = await import('../iot-gauge.js');
  const feed = (values, start = 0, step = 2000, state = null, options) => {
    const maxima = [];
    values.forEach((value, i) => {
      state = nextGaugeScale(state, { value, at: start + i * step }, options);
      maxima.push(state.max);
    });
    return { state, maxima };
  };
  // The first sample picks its scale directly.
  assert.equal(feed([30]).state.max, 50);
  // Hovering 49-51 around 50 never flips the scale.
  const hover = feed([45, 49, 51, 49, 51, 50, 51, 49, 51, 49, 51, 49]);
  assert.deepEqual([...new Set(hover.maxima)], [50]);
  // Three consecutive samples above 50 over at least 4 s move up to 100.
  const up = feed([45, 60, 62, 61]);
  assert.deepEqual(up.maxima, [50, 50, 50, 100]);
  // A jump during the pending run selects the largest required scale.
  assert.equal(feed([45, 60, 140, 61]).state.max, 200);
  // Downscaling needs 5 samples and 30 s; one higher sample restarts the count.
  const down = feed([60, ...Array(15).fill(40), 40]);
  assert.equal(down.maxima[15], 100);
  assert.equal(down.maxima[16], 50);
  const interrupted = feed([60, ...Array(10).fill(40), 70, ...Array(10).fill(40)]);
  assert.deepEqual([...new Set(interrupted.maxima)], [100]);
  // Down scaling keeps the largest value seen while waiting.
  assert.equal(feed([450, 15, 30, ...Array(15).fill(15)]).state.max, 50);
  // Slow sampling still needs the sample count, not only elapsed time.
  const slow = feed([60, 40, 40, 40, 40], 0, 10000);
  assert.deepEqual(slow.maxima, [100, 100, 100, 100, 100]);
  assert.equal(nextGaugeScale(slow.state, { value: 40, at: 50000 }).max, 50);
});

test('gas gauge scale ignores repeated captures, invalid values and broken sequences', async () => {
  const { nextGaugeScale } = await import('../iot-gauge.js');
  let state = nextGaugeScale(null, { value: 45, at: 0 });
  const repeated = nextGaugeScale(state, { value: 80, at: 0 });
  assert.equal(repeated, state);
  assert.equal(nextGaugeScale(state, { value: NaN, at: 5 }), state);
  assert.equal(nextGaugeScale(state, { value: 80, at: NaN }), state);
  state = nextGaugeScale(state, { value: 80, at: 2000 });
  state = nextGaugeScale(state, { value: 80, at: 4000 });
  // A gap longer than the stale limit restarts the consecutive count.
  state = nextGaugeScale(state, { value: 80, at: 60000 }, { gapMs: 11000 });
  assert.equal(state.max, 50);
  assert.equal(state.pending.count, 1);
  const input = { max: 50, pending: null, last: 0 };
  const frozen = JSON.stringify(input);
  nextGaugeScale(input, { value: 80, at: 1000 });
  assert.equal(JSON.stringify(input), frozen);
});

test('telemetry follows the device clock within five minutes, reset clocks are rejected', () => {
  const now = Date.parse('2026-11-05T02:00:00Z');
  const telemetry = { ...event(), event_type: 'telemetry' };
  delete telemetry.started_at;
  delete telemetry.scheduled_at;
  const at = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
  // Device clock behind or ahead of the server by a few seconds up to almost five minutes.
  for (const offset of [-120000, -2000, 0, 2000, 240000])
    assert.equal(
      validateEvent({ ...telemetry, captured_at: at(now + offset) }, now).captured_at,
      at(now + offset),
    );
  assert.throws(() => validateEvent({ ...telemetry, captured_at: at(now + 301000) }, now));
  for (const stamp of ['2000-01-01T00:00:05Z', '2023-12-31T23:59:59Z'])
    assert.throws(() => validateEvent({ ...telemetry, captured_at: stamp }, now));
  // A checkpoint keeps the slot the device scheduled, independent of the server clock.
  const checkpoint = event();
  assert.equal(validateEvent(checkpoint, now + 240000).scheduled_at, checkpoint.scheduled_at);
});

test('trend points inside the first two minutes of a slot belong to it', () => {
  const now = Date.parse('2026-12-04T03:10:00Z');
  const slot = gasTrend('gas_source', '2026-12-04T03:05:00Z');
  for (const captured_at of [
    '2026-12-04T03:05:00Z',
    '2026-12-04T03:06:59Z',
    '2026-12-04T03:07:00Z',
  ])
    assert.equal(validateIotGasEvent({ ...slot, captured_at }, now).captured_at, captured_at);
  assert.throws(
    () => validateIotGasEvent({ ...slot, captured_at: '2026-12-04T03:07:01Z' }, now),
    /INVALID_IOT_EVENT/,
  );
});

test('device keys are sealed per device and server secret and match the stored shape', async () => {
  const { sealIotCredential, openIotCredential } = await import('../server/iot-credential.js');
  const secret = 's'.repeat(48);
  const key = 'Ab3_-'.repeat(8) + 'xyz';
  assert.equal(key.length, 43);
  const sealed = sealIotCredential(secret, 'flow-02', key);
  // Same pattern as the migration 017 CHECK constraint.
  assert.match(sealed, /^v1\.[A-Za-z0-9_-]{80,200}$/);
  assert.equal(openIotCredential(secret, 'flow-02', sealed), key);
  assert.notEqual(sealIotCredential(secret, 'flow-02', key), sealed); // random IV
  assert.equal(openIotCredential(secret, 'flow-03', sealed), null);
  assert.equal(openIotCredential('t'.repeat(48), 'flow-02', sealed), null);
  const raw = Buffer.from(sealed.slice(3), 'base64url');
  raw[raw.length - 1] ^= 1;
  assert.equal(openIotCredential(secret, 'flow-02', 'v1.' + raw.toString('base64url')), null);
  for (const bad of [null, undefined, '', 'v1.', 'v2.' + sealed.slice(3), 'v1.!!!', 42])
    assert.equal(openIotCredential(secret, 'flow-02', bad), null);
});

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

test('stalled device and Gateway uploads hold no database connection', async () => {
  // Same size as the pool in server/db.js; a full pool makes the next request wait.
  let free = 3;
  const waiting = [];
  const { database } = ingestDatabase();
  const pool = {
    async connect() {
      if (!free) await new Promise((resolve) => waiting.push(resolve));
      else free--;
      return {
        query: database.query,
        release() {
          if (waiting.length) waiting.shift()();
          else free++;
        },
      };
    },
    async query(...args) {
      const client = await this.connect();
      try {
        return await client.query(...args);
      } finally {
        client.release();
      }
    },
  };
  const origin = 'http://127.0.0.1';
  const settings = { ...env, DATABASE_URL: 'synthetic', APP_ORIGIN: origin };
  const routes = {
    '/api/iot-ingest': iotIngestHandler(() => pool, settings),
    '/api/iot-gateway': iotGatewayHandler(() => pool, settings),
    '/api/auth': authHandler(() => pool, settings),
  };
  let arrived = 0;
  const server = createServer((req, res) => {
    arrived++;
    void routes[req.url](req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const uploads = [];
  try {
    for (const path of ['/api/iot-ingest', '/api/iot-gateway']) {
      const before = arrived;
      for (let i = 0; i < 3; i++) {
        const socket = connect(port, '127.0.0.1');
        socket.on('error', () => {});
        socket.write(
          `POST ${path} HTTP/1.1\r\nHost: meter\r\nX-Device-ID: ${device.device_id}\r\n` +
            `X-Gateway-ID: gateway_test\r\nAuthorization: Bearer ${bearer}\r\n` +
            'Content-Type: application/json\r\nContent-Length: 300\r\n\r\n{',
        );
        uploads.push(socket);
      }
      while (arrived < before + 3) await new Promise((resolve) => setTimeout(resolve, 5));
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(free, 3, path);
      const response = await fetch(`${origin}:${port}/api/auth`, {
        headers: { Cookie: 'meter_session=' + bearer },
        signal: AbortSignal.timeout(2000),
      });
      assert.equal(response.status, 200, path);
    }
  } finally {
    uploads.forEach((socket) => socket.destroy());
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('a wrong key and a used budget are answered before a bad body, which still uses the budget', async () => {
  const oversized = 'x'.repeat(40000);
  for (const [name, handler] of [
    ['device', iotIngestHandler],
    ['gateway', iotGatewayHandler],
  ]) {
    for (const [body, status, error] of [
      [oversized, 413, 'BODY_TOO_LARGE'],
      ['{', 400, 'INVALID_INPUT'],
    ]) {
      const refused = ingestDatabase(undefined, { digest: tokenHash('other') });
      if (name === 'device') refused.database.query = async () => ({ rows: [] });
      const wrongKey = await request(
        handler(() => refused.database, env),
        body,
      );
      assert.equal(wrongKey.status, 401, name);

      const limited = ingestDatabase(device, { hits: 601 });
      const overBudget = await request(
        handler(() => limited.database, env),
        body,
      );
      assert.equal(overBudget.status, 429, name);
      assert.equal(overBudget.headers['Retry-After'], '60');

      const { database, calls } = ingestDatabase();
      const rejected = await request(
        handler(() => database, env),
        body,
      );
      assert.equal(rejected.status, status, name);
      assert.equal(rejected.bytes, JSON.stringify({ error }), name);
      const statements = calls.map(([sql]) => sql);
      assert.equal(statements.filter((sql) => sql.includes('RETURNING hits')).length, 1);
      assert.equal(statements.at(-1), 'COMMIT', name);
    }
  }
});
