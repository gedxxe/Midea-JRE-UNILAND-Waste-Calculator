import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gasCheckpoint, gasHeartbeat, gasLive, gasTrend } from './fixtures/iot-gas.mjs';
import {
  iotGasDeadline,
  iotWatchHandler,
  recordIotGasTrend,
  saveIotGasLive,
} from '../server/iot-gas.js';
import { iotGasHourlyConsumption, validateIotGasEvent } from '../iot-contract.js';
import { validateIotEvent as validateEvent } from '../iot-contract.js';
import { iotCloudEndpoint, iotNodeConfig, IOT_NODE_PROFILES } from '../iot-contract.js';
import { validateIotHeartbeat, iotPresence } from '../iot-contract.js';
import { formatIotReading } from '../iot-contract.js';
import { validIotName, iotConnectionConfig } from '../iot-contract.js';
import { iotProvisioningEndpoint } from '../server/iot.js';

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
import { iotIngestHandler, iotDevicesHandler, iotRefreshHandler } from '../server/iot.js';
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
