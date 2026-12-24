import { utilityPeriods } from '../fixtures/shift-utilities.mjs';
import {
  iotIngestHandler,
  iotReadingsHandler,
  iotDevicesHandler,
  iotRefreshHandler,
} from '../../server/iot.js';
import { iotWatchHandler } from '../../server/iot-gas.js';
import { iotGatewayHandler, iotGatewaysHandler } from '../../server/iot-gateway.js';
import { gasCheckpoint, gasHeartbeat, gasLive, gasTrend } from '../fixtures/iot-gas.mjs';
import {
  tokenHash,
  hashPassword,
  audit,
  getSession,
  rateKey,
  issueSession,
  sessionCookie,
  withMeterConfigPublish,
} from '../../server/auth.js';
import { gasCalibration, GAS_TABLE_VERSION, JRE_GAS_INPUT_VERSION } from '../../gas.js';
import {
  layout2Draft,
  layout3JreDraft,
  layout4JreDraft,
  layout5JreDraft,
  layout6JreDraft,
} from '../fixtures/legacy-layout.mjs';
import { reportPeriods } from '../fixtures/report-periods.mjs';
import {
  selectReport,
  createDraft,
  createWorkingHoursDraft,
  createNightShiftDraft,
  calculateDraft,
} from '../../engine.js';
import { shareElectricityEdits, emptyNightShifts } from '../../observations.js';
import { layout3Draft } from '../fixtures/uniland-input.mjs';
import { PLANT_SCHEMAS } from '../../schema.js';
import { draftsHandler } from '../../server/drafts.js';
import { emptyWorkingHours } from '../../storage.js';
import { importHistory } from '../../server/history-import.js';
import { graphsHandler } from '../../server/graphs.js';
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPool, transaction } from '../../server/db.js';
import { authHandler, usersHandler } from '../../server/auth-handlers.js';
import { HttpError } from '../../server/http.js';
import { reportsHandler } from '../../server/reports.js';
import { migrate, grantRuntimeRights } from '../../scripts/migrations.mjs';
import { exampleDraft } from '../../examples.js';

if (!process.env.TEST_DATABASE_URL)
  throw new Error('TEST_DATABASE_URL must point to an isolated test/development database.');
const db = createPool(process.env.TEST_DATABASE_URL);
const runtime = process.env.TEST_RUNTIME_DATABASE_URL
  ? createPool(process.env.TEST_RUNTIME_DATABASE_URL)
  : db;
const env = {
  IOT_ENABLED: '1',
  IOT_MANUAL_REFRESH_ENABLED: '1',
  IOT_PUBLIC_ORIGIN: 'https://iot.example.com',
  DATABASE_URL: process.env.TEST_DATABASE_URL,
  AUTH_SECRET: randomBytes(32).toString('hex'),
};
const ids = [];
const names = [];
const password = 'Test-only initial passphrase 123';

const dbRows = async (sql, params) => (await db.query(sql, params)).rows;
const dbRow = async (sql, params) => (await dbRows(sql, params))[0];
// The latest autosaved period of an account that has one.
const savedPeriod = async (actor) =>
  (await dbRow('SELECT snapshot FROM meter_app.period_autosaves WHERE owner_id=$1', [actor.id]))
    .snapshot;
const saveDrafts = (actor, workspace, baseVersion, more = {}) =>
  call('/api/drafts', { actor, body: { workspace, baseVersion, ...more } });
const addDevice = (id, owner, key, { profile = 'fort', plant = 'JRE' } = {}) =>
  db.query(
    'INSERT INTO meter_app.iot_devices(device_id,owner_id,plant,meter_id,meter_profile,token_hash) VALUES($1,$2,$3,$4,$5,$6)',
    [id, owner.id, plant, 'meter_1', profile, tokenHash(key)],
  );
const assertStatus = async (status, request) => assert.equal((await request).status, status);
// The runtime role runs the statement and the database must refuse it with this error code.
const assertRefused = (code, sql, params) =>
  assert.rejects(runtime.query(sql, params), (error) => error.code === code);
const assertWorkspaceRefused = (actor, workspace) =>
  assertRefused(
    '23514',
    'UPDATE meter_app.working_drafts SET workspace=$2::jsonb WHERE owner_id=$1',
    [actor.id, JSON.stringify(workspace)],
  );

test('text that the database cannot store and deep nesting are refused with 400', async () => {
  const actor = await autosaveActor();
  const draft = createDraft('JRE', '2026-10-05', '2026-10-06');
  draft.rows[0].start[0] = '100';
  for (const bad of ['a\0b', 'a\ud83d', '\udc00']) {
    draft.utilities[0].note = bad;
    const saved = await saveDrafts(actor, autosaveWorkspace(draft), 0);
    assert.deepEqual([saved.status, saved.value.error], [400, 'INVALID_TEXT']);
    const body = { draft, autosaveLayout: 1, baseRevision: 0, workspaceVersion: 0 };
    await assertStatus(400, call('/api/reports', { actor, body }));
  }
  // JSON.stringify cannot build such a body.
  const deep = '['.repeat(5000) + ']'.repeat(5000);
  for (const path of ['/api/drafts', '/api/reports'])
    await assertStatus(
      400,
      call(path, { actor, raw: `{"workspace":${deep},"draft":${deep},"baseVersion":0}` }),
    );
  draft.utilities[0].note = 'a \ud83d\ude00';
  assert.equal((await saveDrafts(actor, autosaveWorkspace(draft), 0)).status, 200);
});

test('JRE air flow autosaves incomplete readings in every mode and rollback writers cannot discard them', async () => {
  for (const draft of reportPeriods('JRE', '2026-11-12')) {
    const actor = await autosaveActor();
    draft.airCompressor = { start: '0010.000001', end: '0015,000002' };
    const initial = structuredClone(draft);
    initial.rows.forEach((r) => {
      r.start.fill('');
      r.end.fill('');
    });
    initial.utilities.forEach((u) => {
      u.value = '';
      u.note = '';
    });
    delete initial.water;
    initial.airCompressor = { start: '0010.', end: '' };
    const first = await saveDrafts(actor, autosaveWorkspace(initial), 0);
    assert.equal(first.status, 200);
    const firstRow = await savedPeriod(actor);
    assert.equal(firstRow.draft.airCompressor.start, '0010.');
    assert.equal(firstRow.complete, false);
    const workspace = autosaveWorkspace(draft);
    const saved = await saveDrafts(actor, workspace, first.value.version);
    assert.equal(saved.status, 200);
    const record = await savedPeriod(actor);
    assert.deepEqual(record.draft.airCompressor, draft.airCompressor);
    assert.equal(record.output.airCompressor.value, '5.000001');
    const report = await call('/api/reports', {
      actor,
      body: { draft, autosaveLayout: 1, baseRevision: 0, workspaceVersion: saved.value.version },
    });
    assert.equal(report.status, 201);
    const oldCheckpoint = structuredClone(report.value.snapshot);
    oldCheckpoint.draft.meterLayout = 7;
    delete oldCheckpoint.draft.airCompressor;
    await assertRefused(
      '23514',
      'INSERT INTO meter_app.report_revisions(report_id,revision,actor_id,snapshot) VALUES($1,2,$2,$3::jsonb)',
      [report.value.id, actor.id, JSON.stringify(oldCheckpoint)],
    );
    let active = (await call('/api/drafts', { actor })).value;
    const oldWorkspace = structuredClone(active.workspace);
    for (const collection of ['drafts', 'workingHours', 'nightShifts']) {
      oldWorkspace[collection].JRE.meterLayout = 7;
      delete oldWorkspace[collection].JRE.airCompressor;
      oldWorkspace[collection].JRE.utilities = oldWorkspace[collection].JRE.utilities.slice(0, 5);
    }
    await assertStatus(409, saveDrafts(actor, oldWorkspace, active.version));
    await assertWorkspaceRefused(actor, oldWorkspace);
    await assertRefused(
      '23514',
      'UPDATE meter_app.period_autosaves SET snapshot=$2::jsonb WHERE owner_id=$1',
      [actor.id, JSON.stringify(oldCheckpoint)],
    );
    draft.airCompressor.end = '';
    active = (await call('/api/drafts', { actor })).value;
    const partial = await saveDrafts(actor, autosaveWorkspace(draft), active.version);
    assert.equal(partial.status, 200);
    const after = await savedPeriod(actor);
    assert.deepEqual(after.draft.airCompressor, { start: '0010.000001', end: '' });
    assert.equal(after.complete, false);
    assert.equal(after.output.airCompressor.ratio, '');
    assert.deepEqual(
      (
        await call(
          '/api/reports?id=' +
            report.value.id +
            '&kind=' +
            (draft.periodKind || 'daily') +
            '&revision=1',
          { actor },
        )
      ).value.snapshot,
      report.value.snapshot,
    );
  }
});

test('gas watch, live upserts and hourly history use restricted storage and preserve power sources', async () => {
  const owner = await login(await seed('admin'));
  const stranger = await login(await seed('admin'));
  const viewer = await login(await seed());
  const gas = 'gas_' + randomUUID();
  const power = 'power_' + randomUUID();
  const [plant] = Object.keys(PLANT_SCHEMAS);
  const bearer = randomBytes(32).toString('base64url');
  const upload = (body, id = gas) =>
    call('/api/iot-ingest', {
      body,
      headers: { Authorization: 'Bearer ' + bearer, 'X-Device-ID': id },
    });
  const watch = (actor = viewer, id = gas) =>
    call('/api/iot-watch', { actor, body: { device_id: id } });
  const latest = (actor = viewer) => call('/api/iot-watch?device_id=' + gas, { actor });
  const hour = '2025-11-30T17:00:00Z';
  const gasEvent = gasCheckpoint(gas, hour, '99999995');
  const powerBeat = { ...gasHeartbeat(power), meter_profile: 'fort' };
  const powerEvent = {
    ...powerBeat,
    event_type: 'telemetry',
    event_id: 'sample_1',
    quality: 'valid',
    captured_at: hour,
    readings: { active_energy_kwh: '1.123456' },
  };
  const powerSnapshot = async () =>
    await dbRows(
      `SELECT to_jsonb(d) AS device, to_jsonb(r) AS reading FROM meter_app.iot_devices d
     JOIN meter_app.iot_readings r USING(device_id) WHERE d.device_id=$1`,
      [power],
    );
  const operatorSnapshot = async () =>
    await dbRows(`SELECT jsonb_build_array(
       (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM meter_app.working_drafts t),
       (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM meter_app.period_autosaves t),
       (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM meter_app.reports t)
     ) AS snapshots`);
  try {
    for (const [id, profile] of [
      [gas, 'gas-turbine'],
      [power, 'fort'],
    ])
      await addDevice(id, owner, bearer, { profile, plant });
    for (const body of [gasHeartbeat(gas), gasLive(gas, hour)]) {
      const disabled = await upload(body);
      assert.equal(disabled.status, 503, body.event_type);
      assert.equal(disabled.value.error, 'IOT_GAS_NOT_READY', body.event_type);
    }
    assert.equal((await watch()).status, 404);
    assert.equal(
      (await call('/api/iot-readings', { actor: owner })).value.connection.gas_ready,
      undefined,
    );
    const beforePower = await upload(powerBeat, power);
    assert.deepEqual(Object.keys(beforePower.value), [
      'event_type',
      'device_id',
      'server_time',
      'heartbeat_interval_seconds',
    ]);
    assert.equal(beforePower.value.heartbeat_interval_seconds, 60);
    assert.equal((await upload(powerEvent, power)).status, 201);
    const powerBeforeGas = await powerSnapshot();
    const operatorsBeforeGas = await operatorSnapshot();
    assert.deepEqual(await migrate(db), []);
    assert.deepEqual(await powerSnapshot(), powerBeforeGas);

    env.IOT_GAS_ENABLED = '1';
    await db.query('ALTER TABLE meter_app.iot_gas_watch RENAME TO iot_gas_watch_unavailable_test');
    try {
      assert.equal(
        (await call('/api/iot-readings', { actor: owner })).value.connection.gas_ready,
        false,
      );
      assert.equal((await watch()).value.error, 'IOT_GAS_NOT_READY');
      assert.equal((await upload(gasHeartbeat(gas))).value.error, 'IOT_GAS_NOT_READY');
    } finally {
      await db.query(
        'ALTER TABLE meter_app.iot_gas_watch_unavailable_test RENAME TO iot_gas_watch',
      );
    }
    const listing = await call('/api/iot-readings', { actor: owner });
    assert.equal(listing.value.connection.gas_ready, true);
    assert.ok(listing.value.devices.some(({ device_id }) => device_id === gas));
    assert.equal((await upload({ ...gasEvent, device_id: power }, power)).status, 400);
    const powerAfterRejectedUpload = await powerSnapshot();
    assert.deepEqual(powerAfterRejectedUpload, [
      {
        device: { ...powerBeforeGas[0].device, hits: powerBeforeGas[0].device.hits + 1 },
        reading: powerBeforeGas[0].reading,
      },
    ]);
    await assertStatus(
      400,
      upload({ ...powerEvent, device_id: gas, meter_profile: 'gas-turbine' }),
    );
    assert.equal((await watch(stranger)).status, 404);
    assert.equal((await latest(stranger)).status, 404);
    assert.equal((await watch(viewer, power)).status, 404);
    assert.equal((await call('/api/iot-watch', { body: { device_id: gas } })).status, 401);
    await assertStatus(
      403,
      call('/api/iot-watch', {
        actor: viewer,
        body: { device_id: gas },
        headers: { Origin: 'https://other.example' },
      }),
    );
    await assertStatus(
      400,
      call('/api/iot-watch', {
        actor: viewer,
        body: { device_id: gas, live_until: 200 },
      }),
    );
    await assertStatus(404, call('/api/iot-refresh', { actor: owner, body: { device_id: gas } }));
    const idle = await upload(gasHeartbeat(gas));
    assert.equal(idle.value.heartbeat_interval_seconds, 15);
    assert.equal(idle.value.live_until_utc, undefined);
    assert.equal(idle.value.live_interval_seconds, undefined);
    assert.equal(idle.value.refresh_after_utc, undefined);

    const lease = await watch();
    assert.equal(lease.status, 200);
    assert.equal(lease.value.live_interval_seconds, 2);
    const leaseTime = await dbRow(
      `SELECT
      floor(extract(epoch FROM live_until))::int AS deadline,
      extract(epoch FROM live_until-clock_timestamp())::float AS remaining
      FROM meter_app.iot_gas_watch WHERE device_id=$1`,
      [gas],
    );
    assert.equal(lease.value.live_until_utc, leaseTime.deadline);
    assert.ok(leaseTime.remaining > 43 && leaseTime.remaining <= 45);
    const watched = await upload(gasHeartbeat(gas));
    assert.equal(watched.value.live_until_utc, lease.value.live_until_utc);
    assert.equal(watched.value.live_interval_seconds, 2);

    const first = gasLive(gas, '2025-12-01T05:00:00Z');
    const second = {
      ...gasLive(gas, '2025-12-01T05:00:02Z'),
      readings: { standard_volume_nm3: '71.000001' },
      alarms: ['pressure_high'],
    };
    const liveAck = await upload(first);
    assert.deepEqual(liveAck, {
      status: 200,
      cookie: undefined,
      value: { event_type: 'live', device_id: gas, ...lease.value },
    });
    assert.equal((await upload(second)).status, 200);
    assert.equal((await upload(first)).status, 200);
    const sample = (await latest()).value.latest;
    assert.equal(Date.parse(sample.captured_at), Date.parse(second.captured_at));
    assert.deepEqual(sample.readings, second.readings);
    assert.deepEqual(sample.alarms, second.alarms);
    assert.equal(
      (await db.query('SELECT * FROM meter_app.iot_gas_live WHERE device_id=$1', [gas])).rowCount,
      1,
    );
    assert.equal(
      (await db.query('SELECT * FROM meter_app.iot_readings WHERE device_id=$1', [gas])).rowCount,
      0,
    );
    await db.query(
      "UPDATE meter_app.iot_gas_watch SET live_until=clock_timestamp()-interval '1 second' WHERE device_id=$1",
      [gas],
    );
    assert.equal((await upload(second)).value.live_until_utc, 0);
    assert.equal((await upload(gasHeartbeat(gas))).value.live_until_utc, undefined);
    const renewal = await watch();
    assert.equal(renewal.status, 200);
    assert.ok(renewal.value.live_until_utc >= lease.value.live_until_utc);

    assert.equal((await upload(gasEvent)).status, 201);
    assert.deepEqual((await upload(gasEvent)).value, {
      event_id: gasEvent.event_id,
      duplicate: true,
    });
    await assertStatus(409, upload({ ...gasEvent, readings: { standard_volume_nm3: '9' } }));
    for (const [time, total] of [
      ['2025-11-30T18:00:00Z', '5'],
      ['2025-11-30T19:00:00Z', '5'],
      ['2025-11-30T20:00:00Z', '2'],
      ['2025-11-30T22:00:00Z', '8'],
    ])
      assert.equal((await upload(gasCheckpoint(gas, time, total))).status, 201);
    const historyPath = '/api/iot-watch?device_id=' + gas;
    const history = await call(historyPath + '&day=2025-12-01', { actor: viewer });
    assert.equal(history.status, 200);
    assert.equal(history.value.start, '2025-11-30T17:00:00.000Z');
    assert.equal(history.value.consumption_nm3.length, 24);
    assert.deepEqual(history.value.consumption_nm3.slice(0, 6), [10, 0, null, null, null, null]);
    env.IOT_GAS_ROLLOVER_NM3 = '100000010';
    assert.equal(
      (await call(historyPath + '&day=2025-12-01', { actor: viewer })).value.consumption_nm3[0],
      20,
    );
    assert.equal(
      (await call(historyPath + '&previous=1', { actor: viewer })).value.consumption_nm3.length,
      24,
    );
    assert.equal((await call(historyPath + '&day=2025-02-30', { actor: viewer })).status, 400);
    assert.equal((await call(historyPath + '&day=2025-12-01', { actor: stranger })).status, 404);
    assert.ok(
      (await call('/api/iot-readings', { actor: viewer })).value.readings.every(
        (row) => row.device_id !== gas,
      ),
    );

    await db.query(
      'UPDATE meter_app.iot_devices SET hits=120,window_start=now() WHERE device_id=$1',
      [gas],
    );
    assert.equal((await upload(second)).status, 429);
    assert.deepEqual(await powerSnapshot(), powerAfterRejectedUpload);
    assert.deepEqual(await operatorSnapshot(), operatorsBeforeGas);
    const powerAfter = await upload(powerBeat, power);
    delete powerAfter.value.server_time;
    delete beforePower.value.server_time;
    assert.deepEqual(powerAfter, beforePower);
    await db.query(
      'UPDATE meter_app.iot_devices SET active=false,archived_at=now() WHERE device_id=$1',
      [gas],
    );
    assert.equal((await watch()).status, 404);
    assert.equal((await latest()).status, 404);
    assert.equal((await call(historyPath + '&day=2025-12-01', { actor: viewer })).status, 404);
  } finally {
    delete env.IOT_GAS_ENABLED;
    delete env.IOT_GAS_ROLLOVER_NM3;
    await db.query('DELETE FROM meter_app.iot_readings WHERE device_id=ANY($1)', [[gas, power]]);
    await db.query('DELETE FROM meter_app.iot_devices WHERE device_id=ANY($1)', [[gas, power]]);
  }
});

test('migration 013 records both gas tables and grants only operational columns to the runtime role', async () => {
  assert.equal(
    (
      await db.query(
        "SELECT 1 FROM meter_app.migrations WHERE name='013_iot_gas_live.sql' AND length(checksum)=64",
      )
    ).rowCount,
    1,
  );
  assert.deepEqual(await migrate(db), []);
  if (runtime === db) return;
  for (const [table, mutable] of [
    ['iot_gas_live', ['captured_at', 'received_at', 'readings', 'alarms']],
    ['iot_gas_watch', ['live_until']],
  ]) {
    const permissions = (
      await runtime.query(
        `SELECT has_table_privilege($1,'SELECT,INSERT') AS table_access,
        has_table_privilege($1,'UPDATE,DELETE,TRUNCATE') AS broad_write,
        has_column_privilege($1,'device_id','UPDATE') AS id_write,
        has_schema_privilege('meter_app','CREATE') AS ddl,
        (SELECT bool_and(has_column_privilege($1, name,'UPDATE')) FROM unnest($2::text[]) AS name) AS updates`,
        ['meter_app.' + table, mutable],
      )
    ).rows[0];
    assert.deepEqual(permissions, {
      table_access: true,
      broad_write: false,
      id_write: false,
      ddl: false,
      updates: true,
    });
  }
});

test('a runtime role that is created after the migrations gets the rights of every migration', async () => {
  const stop = Error('roll back');
  await assert.rejects(
    transaction(db, async (client) => {
      const { rowCount } = await client.query(
        "SELECT 1 FROM pg_roles WHERE rolname='meter_app_runtime'",
      );
      if (!rowCount) await client.query('CREATE ROLE meter_app_runtime');
      await client.query('REVOKE ALL ON ALL TABLES IN SCHEMA meter_app FROM meter_app_runtime');
      await grantRuntimeRights(client);
      const { rows } = await client.query(
        `SELECT name, bool_and(has_any_column_privilege('meter_app_runtime','meter_app.'||name,kind)) AS allowed,
                has_table_privilege('meter_app_runtime','meter_app.'||name,'UPDATE') AS broad
         FROM (VALUES ('iot_devices','SELECT'), ('iot_devices','INSERT'), ('iot_devices','UPDATE'),
           ('iot_readings','SELECT'), ('iot_readings','INSERT'), ('iot_refresh_requests','UPDATE'),
           ('iot_gas_live','UPDATE'), ('iot_gas_trend','INSERT'), ('iot_gateways','INSERT'),
           ('iot_gateway_bindings','UPDATE'), ('meter_config_versions','INSERT')) AS need(name,kind)
         GROUP BY name`,
      );
      assert.equal(rows.length, 8);
      for (const row of rows) assert.deepEqual([row.allowed, row.broad], [true, false], row.name);
      throw stop;
    }),
    stop,
  );
});

test('migration 014 records the gas trend table and grants only select, insert and delete', async () => {
  assert.equal(
    (
      await db.query(
        "SELECT 1 FROM meter_app.migrations WHERE name='014_iot_gas_trend.sql' AND length(checksum)=64",
      )
    ).rowCount,
    1,
  );
  if (runtime === db) return;
  const { rows } = await runtime.query(
    `SELECT has_table_privilege(t,'SELECT') AS can_read,
            has_table_privilege(t,'INSERT') AS can_insert,
            has_table_privilege(t,'DELETE') AS can_delete,
            has_any_column_privilege(t,'UPDATE') AS can_update,
            has_table_privilege(t,'TRUNCATE') AS can_truncate
     FROM (SELECT 'meter_app.iot_gas_trend'::text AS t) AS relation`,
  );
  assert.deepEqual(rows[0], {
    can_read: true,
    can_insert: true,
    can_delete: true,
    can_update: false,
    can_truncate: false,
  });
});

test('gas trend ingest is independent of watches and hourly history and expires only its own old rows', async () => {
  const source = 'trend_' + randomUUID();
  const otherSource = 'trend_' + randomUUID();
  const bearer = randomBytes(32).toString('base64url');
  const upload = (body) =>
    call('/api/iot-ingest', {
      body,
      headers: { Authorization: 'Bearer ' + bearer, 'X-Device-ID': source },
    });
  const get = (query, actor = admin, headers) =>
    call('/api/iot-watch?device_id=' + source + '&' + query, { actor, headers });
  const wireTime = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
  const seeds = [source, otherSource];
  const lastContact = async () =>
    (await dbRow('SELECT last_received_at FROM meter_app.iot_devices WHERE device_id=$1', [source]))
      .last_received_at;
  const clearContact = () =>
    db.query('UPDATE meter_app.iot_devices SET last_received_at=NULL WHERE device_id=$1', [source]);
  try {
    for (const id of seeds)
      await db.query(
        `INSERT INTO meter_app.iot_devices(device_id,owner_id,plant,meter_id,meter_profile,token_hash)
         VALUES($1,$2,'UNILAND','meter_1','gas-turbine',$3)`,
        [id, admin.id, tokenHash(bearer)],
      );
    const { time } = await dbRow('SELECT clock_timestamp() AS time');
    const slot = Math.floor(+time / 300000) * 300000 - 300000;
    const sample = gasTrend(source, wireTime(slot));
    const expired = gasTrend(source, wireTime(slot - 15 * 24 * 60 * 60 * 1000));
    const disabled = await upload(sample);
    assert.deepEqual([disabled.status, disabled.value], [503, { error: 'IOT_GAS_NOT_READY' }]);

    env.IOT_GAS_ENABLED = '1';
    const stranger = await login(await seed('admin'));
    await db.query('ALTER TABLE meter_app.iot_gas_trend RENAME TO iot_gas_trend_unavailable_test');
    try {
      const unavailable = await upload(sample);
      assert.deepEqual(
        [unavailable.status, unavailable.value],
        [503, { error: 'IOT_GAS_TREND_NOT_READY' }],
      );
      const report = await get('trend=6', operator);
      assert.deepEqual(
        [report.status, report.value],
        [200, { ready: false, interval_seconds: 300, points: [] }],
      );
      assert.equal((await get('trend=6', stranger)).status, 404);
      assert.equal(
        (await call('/api/iot-readings', { actor: admin })).value.connection.trend_ready,
        false,
      );
      const hour = Math.floor(+time / 3600000) * 3600000;
      assert.equal((await upload(gasLive(source, wireTime(hour)))).status, 200);
      assert.equal((await upload(gasCheckpoint(source, wireTime(hour)))).status, 201);
    } finally {
      await db.query(
        'ALTER TABLE meter_app.iot_gas_trend_unavailable_test RENAME TO iot_gas_trend',
      );
    }
    assert.equal(
      (await call('/api/iot-readings', { actor: admin })).value.connection.trend_ready,
      true,
    );
    await clearContact();
    const rejected = await upload(expired);
    assert.deepEqual([rejected.status, rejected.value], [409, { error: 'TREND_EXPIRED' }]);
    assert.equal(await lastContact(), null);

    const dayMs = 86400000;
    const old = slot - 15 * dayMs;
    const retained = slot - 13 * dayMs;
    const earlier = gasTrend(source, wireTime(slot - 300000));
    earlier.readings.temperature_c = '-1.25';
    for (const point of [
      gasTrend(source, wireTime(old)),
      gasTrend(otherSource, wireTime(old)),
      gasTrend(source, wireTime(retained)),
      earlier,
    ])
      await db.query(
        `INSERT INTO meter_app.iot_gas_trend(device_id,event_id,scheduled_at,captured_at,readings,payload_hash)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [
          point.device_id,
          point.event_id,
          point.scheduled_at,
          point.captured_at,
          point.readings,
          'seed',
        ],
      );
    const inserted = await upload(sample);
    assert.deepEqual(
      [inserted.status, inserted.value],
      [201, { event_id: sample.event_id, duplicate: false }],
    );
    assert.ok(await lastContact());
    const retry = Object.fromEntries(Object.entries(sample).reverse());
    retry.readings = Object.fromEntries(Object.entries(sample.readings).reverse());
    await clearContact();
    const duplicate = await upload(retry);
    assert.deepEqual(
      [duplicate.status, duplicate.value],
      [200, { event_id: sample.event_id, duplicate: true }],
    );
    assert.ok(await lastContact());
    retry.readings.standard_flow_nm3h = '12.34';
    const conflict = await upload(retry);
    assert.deepEqual([conflict.status, conflict.value], [409, { error: 'EVENT_CONFLICT' }]);
    const stored = await dbRows(
      'SELECT device_id,scheduled_at,readings FROM meter_app.iot_gas_trend WHERE device_id=ANY($1) ORDER BY scheduled_at',
      [seeds],
    );
    assert.deepEqual(
      stored.map(({ device_id, scheduled_at }) => [device_id, +scheduled_at]),
      [
        [otherSource, old],
        [source, retained],
        [source, slot - 300000],
        [source, slot],
      ],
    );
    assert.deepEqual(stored.at(-1).readings, sample.readings);
    assert.deepEqual(
      await dbRows('SELECT event_type FROM meter_app.iot_readings WHERE device_id=$1', [source]),
      [{ event_type: 'checkpoint' }],
    );
    assert.equal(
      (await db.query('SELECT 1 FROM meter_app.iot_gas_watch WHERE device_id=$1', [source]))
        .rowCount,
      0,
    );
    for (const actor of [admin, operator]) {
      const series = await get('trend=6', actor);
      assert.equal(series.status, 200);
      assert.equal(series.value.ready, true);
      assert.equal(series.value.interval_seconds, 300);
      assert.equal(Date.parse(series.value.end) - Date.parse(series.value.start), 6 * 3600000);
      assert.deepEqual(series.value.points, [
        {
          at: new Date(slot - 300000).toISOString(),
          standard_flow_nm3h: '12.340000',
          temperature_c: '-1.25',
        },
        { at: new Date(slot).toISOString(), standard_flow_nm3h: '12.340000' },
      ]);
    }
    assert.equal((await get('trend=6', stranger)).status, 404);
    await assertStatus(403, get('trend=6', operator, { Origin: 'https://external.example.com' }));

    const hourMs = 3600000;
    const currentHour = Math.floor(+time / hourMs) * hourMs;
    const first = currentHour - 3 * hourMs;
    for (const [hour, total] of [
      [first, '99999999.999999'],
      [first + hourMs, '0.000001'],
    ])
      assert.equal((await upload(gasCheckpoint(source, wireTime(hour), total))).status, 201);
    for (const [actor, hours] of [
      [admin, 24],
      [operator, 336],
    ]) {
      const history = await get('hours=' + hours, actor);
      assert.equal(history.status, 200);
      assert.equal(history.value.hours, hours);
      const start = Date.parse(history.value.start);
      assert.equal(start % hourMs, 0);
      const expected = Array(hours).fill(null);
      expected[(first - start) / hourMs] = '0.000002';
      assert.deepEqual(history.value.consumption_nm3, expected);
      assert.deepEqual(history.value.checkpoints, [
        { hour: wireTime(first), standard_volume_nm3: '99999999.999999' },
        { hour: wireTime(first + hourMs), standard_volume_nm3: '0.000001' },
        { hour: wireTime(currentHour), standard_volume_nm3: '70.000001' },
      ]);
    }
    assert.equal((await get('hours=168', stranger)).status, 404);
    await db.query(
      'UPDATE meter_app.iot_devices SET active=false,archived_at=now() WHERE device_id=$1',
      [source],
    );
    assert.equal((await get('hours=24', operator)).status, 404);
    assert.equal((await get('trend=6', admin)).status, 404);
  } finally {
    delete env.IOT_GAS_ENABLED;
    await db.query('DELETE FROM meter_app.iot_readings WHERE device_id=$1', [source]);
    await db.query('DELETE FROM meter_app.iot_devices WHERE device_id=ANY($1)', [seeds]);
  }
});

test('the device command keeps a key file only for a credential that can be valid', async () => {
  const actor = await seed(),
    id = 'test_' + randomBytes(8).toString('hex'),
    cwd = await mkdtemp(join(tmpdir(), 'meter-device-'));
  const run = (owner) =>
    spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, '../../scripts/iot-device.mjs'),
        ...['create', owner, id, 'JRE', 'meter_1', 'fort'],
      ],
      {
        cwd,
        env: {
          SystemRoot: process.env.SystemRoot,
          DATABASE_MIGRATION_URL: process.env.TEST_DATABASE_URL,
        },
        encoding: 'utf8',
        timeout: 20000,
      },
    );
  const files = () => readdir(join(cwd, '.private/iot'));
  try {
    // Unknown owner: no row is written.
    assert.equal(run(randomUUID()).status, 1);
    assert.deepEqual(await files(), []);
    const created = run(actor.id);
    assert.equal(created.status, 0, created.stderr);
    const [file, ...others] = await files();
    assert.deepEqual(others, []);
    // The card exists already: the database refuses the row and the first key stays.
    assert.equal(run(actor.id).status, 1);
    assert.deepEqual(await files(), [file]);
    const key = (await readFile(join(cwd, '.private/iot', file), 'utf8')).trim();
    const { token_hash: stored } = await dbRow(
      'SELECT token_hash FROM meter_app.iot_devices WHERE device_id=$1',
      [id],
    );
    assert.equal(stored, tokenHash(key));
    assert.equal((created.stdout + created.stderr).includes(key), false);
  } finally {
    await db.query('DELETE FROM meter_app.iot_devices WHERE device_id=$1', [id]);
    await rm(cwd, { recursive: true, force: true });
  }
});

test('IoT ingestion deduplicates atomically, isolates owners and rejects revoked or conflicting uploads without report writes', async () => {
  const actor = await login(await seed()),
    stranger = await login(await seed()),
    id = 'test_' + randomBytes(8).toString('hex'),
    key = randomBytes(32).toString('base64url');
  const body = {
    schema_version: 1,
    event_id: 'reading_1',
    device_id: id,
    meter_id: 'meter_1',
    meter_profile: 'fort',
    event_type: 'telemetry',
    captured_at: '2026-11-01T01:00:00Z',
    quality: 'valid',
    readings: { active_energy_kwh: '123.000001' },
  };
  const headers = { 'X-Device-ID': id, Authorization: 'Bearer ' + key };
  await addDevice(id, actor, key);
  try {
    assert.equal((await call('/api/iot-ingest', { body })).status, 401);
    const results = await Promise.all([
      call('/api/iot-ingest', { body, headers }),
      call('/api/iot-ingest', { body, headers }),
    ]);
    assert.deepEqual(results.map((x) => x.status).sort(), [200, 201]);
    await assertStatus(
      409,
      call('/api/iot-ingest', {
        body: { ...body, readings: { active_energy_kwh: '124' } },
        headers,
      }),
    );
    await assertStatus(
      403,
      call('/api/iot-ingest', { body: { ...body, meter_id: 'forged' }, headers }),
    );
    assert.equal((await call('/api/iot-readings', { actor })).value.readings.length, 1);
    assert.equal(
      (await call('/api/iot-readings?device_id=' + id, { actor: stranger })).value.readings.length,
      0,
    );
    assert.equal((await call('/api/iot-readings')).status, 401);
    assert.equal((await call('/api/reports', { actor })).value.reports.length, 0);
    await db.query(
      'UPDATE meter_app.iot_devices SET hits=120,window_start=now() WHERE device_id=$1',
      [id],
    );
    assert.equal((await call('/api/iot-ingest', { body, headers })).status, 429);
    await db.query('UPDATE meter_app.iot_devices SET active=false WHERE device_id=$1', [id]);
    assert.equal((await call('/api/iot-ingest', { body, headers })).status, 401);
  } finally {
    await db.query('DELETE FROM meter_app.iot_readings WHERE device_id=$1', [id]);
    await db.query('DELETE FROM meter_app.iot_devices WHERE device_id=$1', [id]);
  }
});

test('authenticated heartbeats show presence without a meter reading and cannot bypass binding, budgets or revocation', async () => {
  const actor = await login(await seed()),
    stranger = await login(await seed());
  const id = 'heartbeat_' + randomBytes(8).toString('hex'),
    key = randomBytes(32).toString('base64url');
  const headers = { 'X-Device-ID': id, Authorization: 'Bearer ' + key };
  const body = {
    schema_version: 1,
    event_type: 'heartbeat',
    device_id: id,
    meter_id: 'meter_1',
    meter_profile: 'fort',
  };
  const read = async () => (await call('/api/iot-readings', { actor })).value;
  const stored = async () =>
    (await dbRow('SELECT last_received_at FROM meter_app.iot_devices WHERE device_id=$1', [id]))
      .last_received_at;
  await addDevice(id, actor, key);
  try {
    assert.equal((await read()).devices[0].connection_status, 'unknown');
    assert.equal((await call('/api/iot-ingest', { headers, method: 'GET' })).status, 405);
    assert.equal((await call('/api/iot-ingest', { body })).status, 401);
    assert.equal((await call('/api/iot-ingest', { body, actor })).status, 401);
    await assertStatus(
      401,
      call('/api/iot-ingest', {
        body,
        headers: { ...headers, Authorization: 'Bearer ' + 'x'.repeat(43) },
      }),
    );
    await assertStatus(
      403,
      call('/api/iot-ingest', { body: { ...body, meter_id: 'wrong' }, headers }),
    );
    await assertStatus(
      403,
      call('/api/iot-ingest', { body: { ...body, meter_profile: 'wrong' }, headers }),
    );
    await assertStatus(
      400,
      call('/api/iot-ingest', {
        body: { ...body, readings: { active_energy_kwh: '0' } },
        headers,
      }),
    );
    assert.equal(await stored(), null);
    const beat = await call('/api/iot-ingest', { body, headers });
    assert.equal(beat.status, 200);
    assert.equal(beat.value.event_type, 'heartbeat');
    assert.equal(beat.value.device_id, id);
    assert.equal(beat.value.heartbeat_interval_seconds, 60);
    assert.equal(beat.value.event_id, undefined);
    assert.ok(Number.isFinite(Date.parse(beat.value.server_time)));
    let list = await read();
    assert.equal(list.devices[0].connection_status, 'connected');
    assert.equal(list.devices[0].latest_reading, null);
    assert.equal(list.readings.length, 0);
    assert.equal(list.connection.presence_timeout_seconds, 180);
    assert.ok(Number.isFinite(Date.parse(list.server_time)));
    assert.equal((await call('/api/iot-readings', { actor: stranger })).value.devices.length, 0);
    assert.ok(!JSON.stringify(list).includes(tokenHash(key)));
    assert.ok(!JSON.stringify(list).includes(key));
    await db.query(
      "UPDATE meter_app.iot_devices SET last_received_at=now()-interval '4 minutes' WHERE device_id=$1",
      [id],
    );
    assert.equal((await read()).devices[0].connection_status, 'offline');
    assert.equal((await call('/api/iot-ingest', { body, headers })).status, 200);
    assert.equal((await read()).devices[0].connection_status, 'connected');
    const telemetry = {
      ...body,
      event_type: 'telemetry',
      event_id: 'sample_1',
      captured_at: '2026-11-01T01:00:00Z',
      quality: 'valid',
      readings: { active_energy_kwh: '123.000001' },
    };
    assert.equal((await call('/api/iot-ingest', { body: telemetry, headers })).status, 201);
    const before = (await read()).devices[0].latest_reading;
    await db.query(
      "UPDATE meter_app.iot_devices SET last_received_at=now()-interval '4 minutes' WHERE device_id=$1",
      [id],
    );
    assert.equal((await call('/api/iot-ingest', { body: telemetry, headers })).status, 200);
    list = await read();
    assert.equal(list.devices[0].connection_status, 'connected');
    assert.deepEqual(list.devices[0].latest_reading, before);
    assert.equal(list.readings.length, 1);
    const seen = await stored();
    await assertStatus(
      409,
      call('/api/iot-ingest', {
        body: { ...telemetry, readings: { active_energy_kwh: '124' } },
        headers,
      }),
    );
    assert.deepEqual(await stored(), seen);
    await db.query(
      'UPDATE meter_app.iot_devices SET hits=120,window_start=now() WHERE device_id=$1',
      [id],
    );
    assert.equal((await call('/api/iot-ingest', { body, headers })).status, 429);
    assert.deepEqual(await stored(), seen);
    await db.query('UPDATE meter_app.iot_devices SET active=false WHERE device_id=$1', [id]);
    assert.equal((await call('/api/iot-ingest', { body, headers })).status, 401);
    assert.equal((await read()).devices[0].connection_status, 'disabled');
    assert.deepEqual(await stored(), seen);
    await db.query('UPDATE meter_app.iot_devices SET active=true,hits=0 WHERE device_id=$1', [id]);
    await db.query('UPDATE meter_app.users SET active=false WHERE id=$1', [actor.id]);
    assert.equal((await call('/api/iot-ingest', { body, headers })).status, 401);
    assert.deepEqual(await stored(), seen);
    assert.equal(
      (
        await dbRow('SELECT count(*)::int AS n FROM meter_app.reports WHERE owner_id=$1', [
          actor.id,
        ])
      ).n,
      0,
    );
  } finally {
    await db.query('DELETE FROM meter_app.iot_readings WHERE device_id=$1', [id]);
    await db.query('DELETE FROM meter_app.iot_devices WHERE device_id=$1', [id]);
  }
});

test('manual read is admin-owner-scoped, atomic and delivered by signed heartbeat until fresh telemetry', async () => {
  const actor = await login(await seed('admin')),
    stranger = await login(await seed('admin'));
  const id = 'manual_' + randomBytes(8).toString('hex'),
    key = randomBytes(32).toString('base64url');
  const headers = { 'X-Device-ID': id, Authorization: 'Bearer ' + key };
  const beat = {
    schema_version: 1,
    event_type: 'heartbeat',
    device_id: id,
    meter_id: 'meter_1',
    meter_profile: 'fort',
  };
  await db.query(
    'INSERT INTO meter_app.iot_devices(device_id,owner_id,plant,meter_id,meter_profile,token_hash,last_received_at) VALUES($1,$2,$3,$4,$5,$6,now())',
    [id, actor.id, 'JRE', 'meter_1', 'fort', tokenHash(key)],
  );
  try {
    const ask = () => call('/api/iot-refresh', { actor, body: { device_id: id } });
    assert.equal((await call('/api/iot-refresh', { body: { device_id: id } })).status, 401);
    await assertStatus(
      403,
      call('/api/iot-refresh', {
        actor,
        body: { device_id: id },
        headers: { Origin: 'https://evil.example' },
      }),
    );
    assert.equal((await call('/api/iot-refresh', { actor, method: 'GET' })).status, 405);
    await assertStatus(404, call('/api/iot-refresh', { actor: stranger, body: { device_id: id } }));
    await assertStatus(
      400,
      call('/api/iot-refresh', { actor, body: { device_id: id, force: true } }),
    );
    const firstRequests = await Promise.all([ask(), ask(), ask()]);
    assert.deepEqual(firstRequests.map((r) => r.status).sort(), [202, 409, 409]);
    const queued = firstRequests.find((r) => r.status === 202);
    assert.equal(queued.status, 202);
    assert.equal(queued.value.queued, true);
    const parallel = await Promise.all([ask(), ask(), ask()]);
    assert.ok(
      parallel.every((result) => result.status === 409 && result.value.error === 'REFRESH_PENDING'),
    );
    let list = (await call('/api/iot-readings', { actor })).value;
    assert.equal(list.connection.telemetry_interval_seconds, 600);
    assert.equal(list.connection.manual_cooldown_seconds, 10);
    assert.equal(list.devices.find((d) => d.device_id === id).refresh_pending, true);
    const statusOnly = (await call('/api/iot-readings?status_only=1', { actor })).value;
    assert.equal(statusOnly.status_only, true);
    assert.deepEqual(statusOnly.readings, []);
    assert.equal(Object.hasOwn(statusOnly.devices[0], 'latest_reading'), false);
    assert.equal(statusOnly.devices[0].refresh_pending, true);
    assert.equal((await call('/api/iot-readings?status_only=yes', { actor })).status, 400);
    const pulse = await call('/api/iot-ingest', { body: beat, headers });
    assert.equal(pulse.status, 200);
    assert.equal(typeof pulse.value.refresh_after_utc, 'number');
    assert.equal(
      pulse.value.refresh_after_utc,
      Math.floor(Date.parse(queued.value.requested_at) / 1000),
    );
    assert.equal(
      (await call('/api/iot-readings', { actor: stranger })).value.devices.some(
        (d) => d.device_id === id,
      ),
      false,
    );
    // A cached pre-request telemetry event must not complete the command.
    const telemetry = {
      ...beat,
      event_type: 'telemetry',
      event_id: 'manual_sample_old',
      captured_at: '2026-11-01T01:00:00Z',
      quality: 'valid',
      readings: { active_energy_kwh: '19.000000' },
    };
    assert.equal((await call('/api/iot-ingest', { body: telemetry, headers })).status, 201);
    assert.equal(
      (await call('/api/iot-readings', { actor })).value.devices.find((d) => d.device_id === id)
        .refresh_pending,
      true,
    );
    telemetry.event_id = 'manual_sample_future';
    telemetry.captured_at =
      new Date((await dbRow("SELECT clock_timestamp()+interval '60 seconds' AS stamp")).stamp)
        .toISOString()
        .slice(0, 19) + 'Z';
    assert.equal((await call('/api/iot-ingest', { body: telemetry, headers })).status, 201);
    assert.equal(
      (await call('/api/iot-readings?status_only=1', { actor })).value.devices[0].refresh_pending,
      true,
    );
    await db.query(
      "UPDATE meter_app.iot_refresh_requests SET requested_at=clock_timestamp()-interval '3 seconds' WHERE device_id=$1",
      [id],
    );
    telemetry.event_id = 'manual_sample_new';
    telemetry.captured_at =
      new Date((await dbRow('SELECT clock_timestamp() AS stamp')).stamp)
        .toISOString()
        .slice(0, 19) + 'Z';
    assert.equal((await call('/api/iot-ingest', { body: telemetry, headers })).status, 201);
    list = (await call('/api/iot-readings', { actor })).value;
    assert.equal(list.devices.find((d) => d.device_id === id).refresh_pending, false);
    assert.equal(
      (await call('/api/iot-ingest', { body: beat, headers })).value.refresh_after_utc,
      undefined,
    );
    // Set an exact recent completion rather than relying on network timings for cooldown.
    await db.query(
      "UPDATE meter_app.iot_refresh_requests SET requested_at=clock_timestamp()-interval '1 second',completed_at=clock_timestamp() WHERE device_id=$1",
      [id],
    );
    assert.equal((await ask()).status, 429);
    await db.query(
      "UPDATE meter_app.iot_refresh_requests SET requested_at=now()-interval '11 seconds',completed_at=now()-interval '10 seconds' WHERE device_id=$1",
      [id],
    );
    assert.equal((await ask()).status, 202);
    assert.equal((await ask()).status, 409);
    await db.query(
      "UPDATE meter_app.iot_refresh_requests SET requested_at=clock_timestamp()-interval '121 seconds',completed_at=NULL WHERE device_id=$1",
      [id],
    );
    assert.equal((await ask()).status, 202);
    await db.query('UPDATE meter_app.iot_devices SET active=false WHERE device_id=$1', [id]);
    assert.equal((await ask()).status, 409);
    await db.query('UPDATE meter_app.iot_devices SET active=true WHERE device_id=$1', [id]);
    // A queued ingest transaction can be older than the request it later completes.
    const blocker = await db.connect();
    let upload;
    try {
      await blocker.query('BEGIN');
      await blocker.query(
        'SELECT device_id FROM meter_app.iot_devices WHERE device_id=$1 FOR UPDATE',
        [id],
      );
      const captured =
        new Date(
          (await dbRow("SELECT clock_timestamp()+interval '2500 milliseconds' AS stamp")).stamp,
        )
          .toISOString()
          .slice(0, 19) + 'Z';
      upload = call('/api/iot-ingest', {
        body: { ...telemetry, event_id: 'queued_transaction', captured_at: captured },
        headers,
      });
      let waiting = false;
      for (let i = 0; i < 40; i++) {
        waiting = (
          await dbRow(
            "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT d.* FROM meter_app.iot_devices%') AS waiting",
          )
        ).waiting;
        if (waiting) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.equal(waiting, true);
      await blocker.query(
        'UPDATE meter_app.iot_refresh_requests SET requested_at=clock_timestamp(),completed_at=NULL WHERE device_id=$1',
        [id],
      );
      await new Promise((resolve) => setTimeout(resolve, 2600));
      await blocker.query('COMMIT');
      assert.equal((await upload).status, 201);
      assert.equal(
        (await call('/api/iot-readings?status_only=1', { actor })).value.devices[0].refresh_pending,
        false,
      );
    } finally {
      await blocker.query('ROLLBACK').catch(() => {});
      blocker.release();
      if (upload) await upload;
    }
  } finally {
    await db.query('DELETE FROM meter_app.iot_readings WHERE device_id=$1', [id]);
    await db.query('DELETE FROM meter_app.iot_devices WHERE device_id=$1', [id]);
  }
});

test('manual refresh flag off keeps ingest and status reads working without migration 010 schema', async () => {
  const actor = await login(await seed('admin')),
    id = 'old_schema_' + randomBytes(8).toString('hex'),
    key = randomBytes(32).toString('base64url');
  const flag = env.IOT_MANUAL_REFRESH_ENABLED;
  let renamed = false;
  await addDevice(id, actor, key);
  try {
    env.IOT_MANUAL_REFRESH_ENABLED = '0';
    await db.query(
      'ALTER TABLE meter_app.iot_refresh_requests RENAME TO iot_refresh_requests_hidden_test',
    );
    renamed = true;
    const headers = { 'X-Device-ID': id, Authorization: 'Bearer ' + key };
    const beat = {
      schema_version: 1,
      event_type: 'heartbeat',
      device_id: id,
      meter_id: 'meter_1',
      meter_profile: 'fort',
    };
    assert.equal((await call('/api/iot-ingest', { body: beat, headers })).status, 200);
    const read = await call('/api/iot-readings?status_only=1', { actor });
    assert.equal(read.status, 200);
    assert.equal(read.value.connection.manual_refresh_enabled, false);
    assert.equal((await call('/api/iot-readings', { actor })).status, 200);
    assert.equal((await call('/api/iot-refresh', { actor, body: { device_id: id } })).status, 503);
  } finally {
    if (renamed)
      await db.query(
        'ALTER TABLE meter_app.iot_refresh_requests_hidden_test RENAME TO iot_refresh_requests',
      );
    env.IOT_MANUAL_REFRESH_ENABLED = flag;
    await db.query('DELETE FROM meter_app.iot_devices WHERE device_id=$1', [id]);
  }
});

test('operators see admin fleet readings and presence, but cannot mutate cards or queue readings', async () => {
  const owner = await login(await seed('admin'));
  const viewer = await login(await seed());
  const privateOwner = await login(await seed());
  const prefix = 'shared_' + randomBytes(8).toString('hex');
  const sources = [prefix + '_jre', prefix + '_uniland', prefix + '_private'];
  const snapshot = async () => {
    const result = {};
    for (const table of [
      'iot_devices',
      'iot_readings',
      'iot_refresh_requests',
      'working_drafts',
      'period_autosaves',
      'reports',
      'report_revisions',
    ])
      result[table] = await dbRows(
        `SELECT to_jsonb(t) AS row FROM meter_app.${table} t ORDER BY to_jsonb(t)::text`,
      );
    return result;
  };
  try {
    for (const [index, id] of sources.entries()) {
      const key = randomBytes(32).toString('base64url');
      await db.query(
        'INSERT INTO meter_app.iot_devices(device_id,owner_id,plant,meter_id,meter_profile,token_hash) VALUES($1,$2,$3,$4,$5,$6)',
        [
          id,
          index === 2 ? privateOwner.id : owner.id,
          index === 1 ? 'UNILAND' : 'JRE',
          'meter_1',
          'fort',
          tokenHash(key),
        ],
      );
      const event = {
        schema_version: 1,
        event_type: 'telemetry',
        event_id: 'reading_1',
        device_id: id,
        meter_id: 'meter_1',
        meter_profile: 'fort',
        captured_at: '2026-11-01T01:00:00Z',
        quality: 'valid',
        readings: { active_energy_kwh: '123.000001', current_a: '1.234567' },
      };
      await assertStatus(
        201,
        call('/api/iot-ingest', {
          body: event,
          headers: { 'X-Device-ID': id, Authorization: 'Bearer ' + key },
        }),
      );
    }
    const before = await snapshot();
    for (const suffix of ['', '?status_only=1']) {
      const result = await call('/api/iot-readings' + suffix, { actor: viewer });
      assert.equal(result.status, 200);
      const cards = result.value.devices.filter((d) => sources.includes(d.device_id));
      assert.deepEqual(cards.map((d) => d.device_id).sort(), sources.slice(0, 2).sort());
      assert.ok(cards.every((d) => d.connection_status === 'connected'));
      assert.equal(result.value.connection.manual_refresh_enabled, false);
      assert.equal(result.value.connection.card_management_ready, false);
      assert.equal(JSON.stringify(result.value).includes('token_hash'), false);
      assert.equal(JSON.stringify(result.value).includes('owner_id'), false);
      if (suffix) {
        assert.deepEqual(result.value.readings, []);
        assert.ok(cards.every((d) => !Object.hasOwn(d, 'latest_reading')));
      } else {
        assert.equal(cards[0].latest_reading.readings.active_energy_kwh, '123.000001');
        assert.equal(cards[0].latest_reading.readings.current_a, '1.234567');
        assert.equal(result.value.readings.filter((r) => sources.includes(r.device_id)).length, 2);
      }
    }
    const filtered = await call(
      '/api/iot-readings?device_id=' + sources[0] + '&event_type=telemetry',
      { actor: viewer },
    );
    assert.deepEqual(
      filtered.value.readings.map((r) => r.device_id),
      [sources[0]],
    );
    assert.deepEqual(
      (await call('/api/iot-readings?device_id=' + sources[2], { actor: viewer })).value.readings,
      [],
    );
    await assertStatus(403, call('/api/iot-readings?include_archived=1', { actor: viewer }));
    await assertStatus(400, call('/api/iot-readings?owner_id=' + owner.id, { actor: viewer }));
    assert.equal((await call('/api/iot-readings')).status, 401);
    for (const action of ['create', 'update', 'delete', 'restore', 'rotate', 'revoke'])
      await assertStatus(
        403,
        call('/api/iot-devices', { actor: viewer, body: { action, device_id: sources[0] } }),
      );
    await assertStatus(
      403,
      call('/api/iot-refresh', { actor: viewer, body: { device_id: sources[0] } }),
    );
    assert.deepEqual(await snapshot(), before);
    // Removal hides shared cards/history without deleting observations.
    await assertStatus(
      200,
      call('/api/iot-devices', {
        actor: owner,
        body: { action: 'delete', device_id: sources[0] },
      }),
    );
    const removed = await call('/api/iot-readings', { actor: viewer });
    assert.ok(!removed.value.devices.some((d) => d.device_id === sources[0]));
    assert.ok(!removed.value.readings.some((r) => r.device_id === sources[0]));
    await db.query('UPDATE meter_app.users SET active=false WHERE id=$1', [owner.id]);
    assert.ok(
      !(await call('/api/iot-readings', { actor: viewer })).value.devices.some((d) =>
        sources.includes(d.device_id),
      ),
    );
  } finally {
    await db.query('DELETE FROM meter_app.iot_readings WHERE device_id=ANY($1::text[])', [sources]);
    await db.query('DELETE FROM meter_app.iot_devices WHERE device_id=ANY($1::text[])', [sources]);
  }
});

test('the list of recent device readings stays newest first and reads only a short part of each card history', async () => {
  const owner = await login(await seed('admin'));
  const cards = ['a', 'b', 'c'].map((name) => 'recent-' + name + '-' + randomUUID());
  for (const [index, id] of cards.entries()) {
    await addDevice(id, owner, 'r'.repeat(43));
    await db.query(
      `INSERT INTO meter_app.iot_readings(device_id,event_id,captured_at,received_at,event_type,payload,payload_hash)
       SELECT $1,'e_'||n,now()-n*interval '10 minutes'-$2::int*interval '1 minute',now(),
         CASE WHEN n%15=0 THEN 'checkpoint' ELSE 'telemetry' END,'{"readings":{"active_energy_kwh":"1"}}',repeat('a',64)
       FROM generate_series(1,4000) n`,
      [id, index],
    );
  }
  await db.query('ANALYZE meter_app.iot_readings');
  const statements = [];
  const recording = {
    query(sql, params) {
      statements.push([sql, params]);
      return runtime.query(sql, params);
    },
  };
  const handler = iotReadingsHandler(() => recording, env);
  for (const kind of ['', 'telemetry', 'checkpoint']) {
    statements.length = 0;
    let body;
    await handler(
      {
        method: 'GET',
        url: '/api/iot-readings' + (kind && '?event_type=' + kind),
        headers: { cookie: owner.cookie, 'x-meter-user': owner.id },
      },
      { setHeader() {}, end: (text) => (body = JSON.parse(text)) },
    );
    const expected = await dbRows(
      `SELECT device_id,event_id FROM meter_app.iot_readings WHERE device_id=ANY($1)
       AND ($2='' OR event_type=$2) ORDER BY captured_at DESC LIMIT 100`,
      [cards, kind],
    );
    assert.deepEqual(
      body.readings.map(({ device_id, event_id }) => ({ device_id, event_id })),
      expected,
    );
    if (kind === 'checkpoint') continue; // Few rows match, so a small table is read whole.
    const [sql, params] = statements.find(([text]) => text.includes('r.event_id'));
    const plan = (await runtime.query('EXPLAIN (ANALYZE,FORMAT JSON) ' + sql, params)).rows[0];
    let read = 0;
    (function visit(step) {
      if (step['Relation Name'] === 'iot_readings')
        read +=
          (step['Actual Rows'] + (step['Rows Removed by Filter'] || 0)) * step['Actual Loops'];
      step.Plans?.forEach(visit);
    })(plan['QUERY PLAN'][0].Plan);
    assert.ok(read > 0 && read < 6000, kind + ' read ' + read + ' of 12000 rows');
  }
  await db.query('DELETE FROM meter_app.iot_readings WHERE device_id=ANY($1)', [cards]);
  await db.query('DELETE FROM meter_app.iot_devices WHERE device_id=ANY($1)', [cards]);
});

test('diagnostic meter management enforces admin ownership, one-time keys, latest per source and no report writes', async () => {
  const actor = await login(await seed('admin'));
  const stranger = await login(await seed('admin'));
  const source = 'registry_' + randomBytes(8).toString('hex');
  const body = {
    action: 'create',
    device_id: source,
    plant: 'UNILAND',
    meter_id: 'custom_meter',
    meter_profile: 'custom_profile',
  };
  const registry = (payload, owner = actor, headers = {}) =>
    call('/api/iot-devices', { actor: owner, body: payload, headers });
  const inventory = async () => {
    const result = {};
    for (const table of ['working_drafts', 'period_autosaves', 'reports'])
      result[table] = await dbRows(
        `SELECT to_jsonb(t) AS row FROM meter_app.${table} t WHERE owner_id=$1 ORDER BY to_jsonb(t)::text`,
        [actor.id],
      );
    result.revisions = await dbRows(
      'SELECT to_jsonb(v) AS row FROM meter_app.report_revisions v JOIN meter_app.reports r ON r.id=v.report_id WHERE r.owner_id=$1 ORDER BY to_jsonb(v)::text',
      [actor.id],
    );
    return result;
  };
  try {
    assert.equal((await registry(body, null)).status, 401);
    assert.equal((await registry(body, operator)).status, 403);
    assert.equal((await registry(body, actor, { Origin: 'https://evil.example' })).status, 403);
    await assertStatus(
      409,
      registry(body, null, { Cookie: actor.cookie, 'X-Meter-User': stranger.id }),
    );
    assert.equal((await registry({ ...body, owner_id: stranger.id })).status, 400);
    assert.equal((await registry({ ...body, endpoint: 'http://127.0.0.1/internal' })).status, 400);
    assert.equal((await registry({ ...body, device_id: '../bad' })).status, 400);
    const configuredOrigin = env.IOT_PUBLIC_ORIGIN;
    try {
      env.IOT_PUBLIC_ORIGIN = 'http://127.0.0.1:3000';
      const missingCloud = await registry(body);
      assert.equal(missingCloud.status, 503);
      assert.equal(missingCloud.value.error, 'IOT_CLOUD_NOT_CONFIGURED');
    } finally {
      env.IOT_PUBLIC_ORIGIN = configuredOrigin;
    }
    const draft = exampleDraft('JRE');
    assert.equal((await call('/api/reports', { actor, body: { draft } })).status, 201);
    await assertStatus(
      200,
      saveDrafts(actor, { version: 4, drafts: { JRE: draft, UNILAND: createDraft('UNILAND') } }, 0),
    );
    const before = await inventory();
    const created = await Promise.all([registry(body), registry(body)]);
    assert.deepEqual(created.map((r) => r.status).sort(), [201, 409]);
    const key = created.find((r) => r.status === 201).value.credential;
    assert.equal(
      created.find((r) => r.status === 201).value.connection.endpoint,
      'https://iot.example.com/api/iot-ingest',
    );
    assert.match(key, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(created.find((r) => r.status === 201).value.device.plant, 'UNILAND');
    assert.equal(
      (await dbRow('SELECT token_hash FROM meter_app.iot_devices WHERE device_id=$1', [source]))
        .token_hash,
      tokenHash(key),
    );
    const event = {
      schema_version: 1,
      event_id: 'latest',
      device_id: source,
      meter_id: body.meter_id,
      meter_profile: body.meter_profile,
      event_type: 'telemetry',
      captured_at: '2026-11-02T01:00:00Z',
      quality: 'valid',
      readings: {
        active_energy_kwh: '321.000001',
        current_l1_a: '1.01',
        current_l2_a: '2.02',
        current_l3_a: '0',
      },
    };
    const upload = (credential, payload = event) =>
      call('/api/iot-ingest', {
        body: payload,
        headers: { 'X-Device-ID': source, Authorization: 'Bearer ' + credential },
      });
    assert.equal((await upload(key)).status, 201);
    await assertStatus(
      201,
      upload(key, {
        ...event,
        event_id: 'backfill',
        captured_at: '2026-11-01T01:00:00Z',
        readings: { active_energy_kwh: '123', current_a: '0.1' },
      }),
    );
    const other = await registry({ ...body, device_id: source + '_busy' });
    assert.equal(other.status, 201);
    await db.query(
      `INSERT INTO meter_app.iot_readings(device_id,event_id,captured_at,event_type,payload,payload_hash)
      SELECT $1,'busy_'||n,'2026-11-03T01:00:00Z'::timestamptz,'telemetry',$2::jsonb,repeat('0',64) FROM generate_series(1,101) n`,
      [
        source + '_busy',
        { ...event, device_id: source + '_busy', captured_at: '2026-11-03T01:00:00Z' },
      ],
    );
    const list = await call('/api/iot-readings', { actor });
    assert.equal(list.value.readings.length, 100);
    assert.equal(list.value.connection.schema_version, 1);
    assert.equal(list.value.connection.endpoint, 'https://iot.example.com/api/iot-ingest');
    assert.ok(list.value.readings.every((r) => r.device_id !== source));
    const device = list.value.devices.find((d) => d.device_id === source);
    assert.equal(device.latest_reading.readings.active_energy_kwh, '321.000001');
    assert.equal(device.latest_reading.readings.current_l3_a, '0');
    assert.equal(
      new Date(device.latest_reading.captured_at).toISOString(),
      '2026-11-02T01:00:00.000Z',
    );
    assert.ok(!JSON.stringify(list.value).includes(key));
    assert.ok(!JSON.stringify(list.value).includes('token_hash'));
    const filtered = await call('/api/iot-readings?event_type=checkpoint', { actor });
    assert.equal(filtered.value.readings.length, 0);
    assert.equal(
      filtered.value.devices.find((d) => d.device_id === source).latest_reading.readings
        .active_energy_kwh,
      '321.000001',
    );
    assert.equal((await call('/api/iot-readings', { actor: stranger })).value.devices.length, 0);
    for (const action of ['rotate', 'revoke'])
      assert.equal((await registry({ action, device_id: source }, stranger)).status, 404);
    const replaced = await registry({ action: 'rotate', device_id: source });
    assert.equal(replaced.status, 200);
    assert.notEqual(replaced.value.credential, key);
    assert.equal(
      (
        await dbRow('SELECT last_received_at FROM meter_app.iot_devices WHERE device_id=$1', [
          source,
        ])
      ).last_received_at,
      null,
    );
    assert.equal((await upload(key)).status, 401);
    assert.equal((await upload(replaced.value.credential)).status, 200);
    const revoked = await registry({ action: 'revoke', device_id: source });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.value.credential, undefined);
    assert.equal((await upload(replaced.value.credential)).status, 401);
    const immutableReadings = await dbRows(
      'SELECT to_jsonb(t) AS row FROM meter_app.iot_readings t WHERE device_id=$1 ORDER BY event_id',
      [source],
    );
    for (const action of ['update', 'delete', 'restore']) {
      const payload = {
        action,
        device_id: source,
        ...(action === 'update' ? { display_name: 'Other account' } : {}),
      };
      assert.equal((await registry(payload, stranger)).status, 404);
      assert.equal((await registry(payload, operator)).status, 403);
    }
    await assertStatus(
      400,
      registry({ action: 'update', device_id: source, display_name: 'a'.repeat(81) }),
    );
    await assertStatus(
      400,
      registry({
        action: 'update',
        device_id: source,
        display_name: 'Warehouse',
        meter_id: 'changed',
      }),
    );
    const renamed = await registry({
      action: 'update',
      device_id: source,
      display_name: '仓库 Warehouse',
    });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.value.device.display_name, '仓库 Warehouse');
    assert.equal(renamed.value.device.meter_profile, body.meter_profile);
    const removed = await registry({ action: 'delete', device_id: source });
    assert.equal(removed.status, 200);
    assert.ok(removed.value.device.archived_at);
    assert.equal(removed.value.device.active, false);
    await assert.rejects(
      db.query('UPDATE meter_app.iot_devices SET active=true WHERE device_id=$1', [source]),
      (error) => error.code === '23514',
    );
    assert.ok(
      !(await call('/api/iot-readings', { actor })).value.devices.some(
        (d) => d.device_id === source,
      ),
    );
    await assertStatus(403, call('/api/iot-readings?include_archived=1', { actor: operator }));
    const archived = (await call('/api/iot-readings?include_archived=1', { actor })).value;
    assert.equal(archived.connection.card_management_ready, true);
    assert.ok(archived.devices.some((d) => d.device_id === source));
    assert.equal((await registry({ action: 'rotate', device_id: source })).status, 409);
    assert.equal(
      (await registry({ action: 'restore', device_id: source })).value.device.active,
      false,
    );
    assert.equal((await upload(replaced.value.credential)).status, 401);
    const restoredKey = await registry({ action: 'rotate', device_id: source });
    assert.equal(restoredKey.status, 200);
    assert.equal(
      (
        await dbRow('SELECT last_received_at FROM meter_app.iot_devices WHERE device_id=$1', [
          source,
        ])
      ).last_received_at,
      null,
    );
    assert.equal((await upload(restoredKey.value.credential)).status, 200);
    assert.deepEqual(
      await dbRows(
        'SELECT to_jsonb(t) AS row FROM meter_app.iot_readings t WHERE device_id=$1 ORDER BY event_id',
        [source],
      ),
      immutableReadings,
    );
    assert.equal(
      (await call('/api/iot-readings?device_id=' + source, { actor })).value.readings.length,
      2,
    );
    await db.query(
      `INSERT INTO meter_app.iot_devices(device_id,owner_id,plant,meter_id,meter_profile,token_hash)
      SELECT $1||'_quota_'||n,$2,'JRE','meter','profile',repeat('0',64) FROM generate_series(1,98) n`,
      [source, actor.id],
    );
    const limited = await registry({ ...body, device_id: source + '_over' });
    assert.equal(limited.status, 409);
    assert.equal(limited.value.error, 'DEVICE_LIMIT_REACHED');
    assert.deepEqual(await inventory(), before);
  } finally {
    await db.query(
      'DELETE FROM meter_app.iot_readings WHERE device_id IN (SELECT device_id FROM meter_app.iot_devices WHERE owner_id=$1)',
      [actor.id],
    );
    await db.query('DELETE FROM meter_app.iot_devices WHERE owner_id=$1', [actor.id]);
  }
});

test('removed IoT cards can be deleted permanently with the password and typed id, freeing the id', async () => {
  const actor = await login(await seed('admin'));
  const stranger = await login(await seed('admin'));
  const source = 'purge_' + randomBytes(8).toString('hex');
  const keep = source + '_keep';
  const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].map((ip) =>
    rateKey('iot:purge:ip:' + ip, env),
  );
  const registry = (payload, owner = actor) =>
    call('/api/iot-devices', { actor: owner, body: payload });
  const create = (id, owner = actor) =>
    registry(
      {
        action: 'create',
        device_id: id,
        plant: 'UNILAND',
        meter_id: 'meter_' + id.slice(-6),
        meter_profile: 'custom_profile',
      },
      owner,
    );
  const purge = (overrides = {}, owner = actor) =>
    registry(
      {
        action: 'purge',
        device_id: source,
        confirm_device_id: source,
        password,
        ...overrides,
      },
      owner,
    );
  const reading = (id, n) =>
    db.query(
      `INSERT INTO meter_app.iot_readings(device_id,event_id,captured_at,event_type,payload,payload_hash)
       VALUES ($1,$2,now(),'telemetry',$3,repeat('a',64))`,
      [id, 'evt_' + n, { readings: { active_energy_kwh: String(n) } }],
    );
  const rows = async (table, id) =>
    await dbRows(
      `SELECT to_jsonb(t) AS row FROM meter_app.${table} t WHERE device_id=$1 ORDER BY to_jsonb(t)::text`,
      [id],
    );
  const audits = async (action) =>
    (
      await dbRow(
        'SELECT count(*)::int AS n FROM meter_app.audit_events WHERE actor_id=$1 AND action=$2',
        [actor.id, action],
      )
    ).n;
  try {
    await db.query('DELETE FROM meter_app.rate_limits WHERE key_hash=ANY($1::text[])', [loopback]);
    assert.equal((await create(source)).status, 201);
    assert.equal((await create(keep)).status, 201);
    for (const n of [1, 2]) await reading(source, n);
    await reading(keep, 3);
    await db.query(
      'INSERT INTO meter_app.iot_refresh_requests(device_id,requested_at) VALUES ($1,now())',
      [source],
    );
    const kept = {
      readings: await rows('iot_readings', keep),
      device: await rows('iot_devices', keep),
    };
    const readiness = (await call('/api/iot-readings?include_archived=1', { actor })).value;
    assert.equal(readiness.connection.purge_ready, true);
    // Active cards must be removed (archived) first; operators and other admins cannot purge.
    const active = await purge();
    assert.equal(active.status, 409);
    assert.equal(active.value.error, 'DEVICE_NOT_ARCHIVED');
    assert.equal((await registry({ action: 'delete', device_id: source })).status, 200);
    const archivedCreate = await create(source);
    assert.equal(archivedCreate.status, 409);
    assert.equal(archivedCreate.value.error, 'DEVICE_ID_ARCHIVED');
    const strangerCreate = await create(source, stranger);
    assert.equal(strangerCreate.status, 409);
    assert.equal(strangerCreate.value.error, 'ALREADY_EXISTS');
    assert.equal((await purge({}, operator)).status, 403);
    assert.equal((await purge({}, stranger)).status, 404);
    const mismatch = await purge({ confirm_device_id: source.toUpperCase() });
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.value.error, 'IOT_PURGE_CONFIRMATION');
    assert.equal((await purge({ confirm_device_id: undefined })).status, 400);
    assert.equal((await purge({ owner_id: stranger.id })).status, 400);
    const failed = await purge({ password: 'wrong password' });
    assert.equal(failed.status, 401);
    assert.equal(failed.value.error, 'IOT_PURGE_PASSWORD_FAILED');
    assert.equal(await audits('iot.device.purge_step_up_failed'), 1);
    assert.equal((await rows('iot_readings', source)).length, 2);
    assert.equal((await rows('iot_devices', source)).length, 1);
    const purged = await purge();
    assert.equal(purged.status, 200);
    assert.deepEqual(purged.value.purged, { device_id: source, readings: 2 });
    for (const table of ['iot_devices', 'iot_readings', 'iot_refresh_requests'])
      assert.deepEqual(await rows(table, source), []);
    assert.equal(await audits('iot.device.purge'), 1);
    assert.deepEqual(
      { readings: await rows('iot_readings', keep), device: await rows('iot_devices', keep) },
      kept,
    );
    assert.equal((await purge()).status, 404);
    // The id is free again, for any admin.
    assert.equal((await create(source)).status, 201);
    assert.equal((await registry({ action: 'delete', device_id: source })).status, 200);
    // Five failed passwords lock further attempts; a locked attempt does not delete.
    for (let i = 0; i < 4; i++) assert.equal((await purge({ password: 'wrong ' + i })).status, 401);
    const locked = await purge();
    assert.equal(locked.status, 429);
    assert.equal(locked.value.error, 'IOT_PURGE_LOCKED');
    assert.equal((await rows('iot_devices', source)).length, 1);
    // The runtime role cannot delete registry rows or readings directly.
    if (runtime !== db) {
      await assertRefused('42501', 'DELETE FROM meter_app.iot_readings WHERE device_id=$1', [keep]);
      await assertRefused('42501', 'DELETE FROM meter_app.iot_devices WHERE device_id=$1', [keep]);
      // The function itself refuses an active card even when called directly.
      await assertRefused('P0002', 'SELECT meter_app.iot_purge_device($1,$2)', [keep, actor.id]);
    }
  } finally {
    await db.query('DELETE FROM meter_app.rate_limits WHERE key_hash=ANY($1::text[])', [loopback]);
    await db.query(
      'DELETE FROM meter_app.iot_readings WHERE device_id IN (SELECT device_id FROM meter_app.iot_devices WHERE owner_id=ANY($1::uuid[]))',
      [[actor.id, stranger.id]],
    );
    await db.query('DELETE FROM meter_app.iot_devices WHERE owner_id=ANY($1::uuid[])', [
      [actor.id, stranger.id],
    ]);
  }
});

test('the firmware header key can be downloaded again by its owner and always matches uploads', async () => {
  const actor = await login(await seed('admin'));
  const stranger = await login(await seed('admin'));
  const source = 'header_' + randomBytes(8).toString('hex');
  const other = source + '_other';
  const registry = (payload, owner = actor) =>
    call('/api/iot-devices', { actor: owner, body: payload });
  const create = (id) =>
    registry({
      action: 'create',
      device_id: id,
      plant: 'UNILAND',
      meter_id: 'meter_' + id.slice(-6),
      meter_profile: 'custom_profile',
    });
  const header = (owner = actor, id = source) =>
    registry({ action: 'credential', device_id: id }, owner);
  const stored = async (id) =>
    await dbRow('SELECT token_hash, token_sealed FROM meter_app.iot_devices WHERE device_id=$1', [
      id,
    ]);
  const audits = async () =>
    (
      await dbRow(
        "SELECT count(*)::int AS n FROM meter_app.audit_events WHERE actor_id=$1 AND action='iot.device.credential_download'",
        [actor.id],
      )
    ).n;
  try {
    const created = await create(source);
    assert.equal(created.status, 201);
    const first = await header();
    assert.equal(first.status, 200);
    assert.equal(first.value.credential, created.value.credential);
    assert.equal(first.value.device.device_id, source);
    assert.equal(JSON.stringify(first.value.device).includes('v1.'), false);
    assert.equal((await stored(source)).token_hash, tokenHash(first.value.credential));
    assert.equal((await header()).value.credential, created.value.credential);
    assert.equal(await audits(), 2);
    // The list shows only a flag to the owner, never the sealed value.
    const list = (await call('/api/iot-readings?status_only=1', { actor })).value;
    assert.equal(list.connection.credential_download_ready, true);
    assert.equal(list.devices.find((d) => d.device_id === source).credential_stored, true);
    assert.equal(JSON.stringify(list).includes((await stored(source)).token_sealed), false);
    const operatorView = (await call('/api/iot-readings?status_only=1', { actor: operator })).value;
    assert.equal(operatorView.connection.credential_download_ready, false);
    for (const d of operatorView.devices) assert.equal(d.credential_stored, null);
    assert.equal((await header(operator)).status, 403);
    assert.equal((await header(stranger)).status, 404);
    await assertStatus(400, registry({ action: 'credential', device_id: source, extra: 1 }));
    // Replace key: the download follows the new key, the old one is gone.
    const rotated = await registry({ action: 'rotate', device_id: source });
    assert.equal(rotated.status, 200);
    assert.notEqual(rotated.value.credential, created.value.credential);
    assert.equal((await header()).value.credential, rotated.value.credential);
    // A card created before migration 017 has no stored key.
    assert.equal((await create(other)).status, 201);
    await db.query('UPDATE meter_app.iot_devices SET token_sealed=NULL WHERE device_id=$1', [
      other,
    ]);
    const missing = await header(actor, other);
    assert.equal(missing.status, 409);
    assert.equal(missing.value.error, 'CREDENTIAL_NOT_STORED');
    assert.equal(
      (await call('/api/iot-readings?status_only=1', { actor })).value.devices.find(
        (d) => d.device_id === other,
      ).credential_stored,
      false,
    );
    // A sealed value copied from another card does not open (device id is bound).
    await db.query(
      'UPDATE meter_app.iot_devices SET token_sealed=(SELECT token_sealed FROM meter_app.iot_devices WHERE device_id=$2) WHERE device_id=$1',
      [other, source],
    );
    assert.equal((await header(actor, other)).value.error, 'CREDENTIAL_NOT_STORED');
    // A stale copy that no longer matches the upload hash is refused.
    const stale = await stored(source);
    await db.query('UPDATE meter_app.iot_devices SET token_hash=$2 WHERE device_id=$1', [
      source,
      tokenHash('x'.repeat(43)),
    ]);
    assert.equal((await header()).value.error, 'CREDENTIAL_NOT_STORED');
    await db.query('UPDATE meter_app.iot_devices SET token_hash=$2 WHERE device_id=$1', [
      source,
      stale.token_hash,
    ]);
    // Disabled and removed cards give no key.
    assert.equal((await registry({ action: 'revoke', device_id: source })).status, 200);
    assert.equal((await header()).value.error, 'DEVICE_INACTIVE');
    assert.equal((await registry({ action: 'delete', device_id: source })).status, 200);
    assert.equal((await header()).value.error, 'DEVICE_ARCHIVED');
  } finally {
    await db.query('DELETE FROM meter_app.iot_devices WHERE owner_id=ANY($1::uuid[])', [
      [actor.id, stranger.id],
    ]);
  }
});

test('pre-011 schema keeps reads and key operations available while metadata writes fail clearly', async () => {
  const actor = await login(await seed('admin'));
  const source = 'staged_' + randomBytes(8).toString('hex');
  await db.query(
    'ALTER TABLE meter_app.iot_devices RENAME COLUMN display_name TO display_name_staged',
  );
  try {
    await db.query(
      'ALTER TABLE meter_app.iot_devices RENAME COLUMN archived_at TO archived_at_staged',
    );
    try {
      const created = await call('/api/iot-devices', {
        actor,
        body: {
          action: 'create',
          device_id: source,
          plant: 'JRE',
          meter_id: 'm1',
          meter_profile: 'custom',
        },
      });
      assert.equal(created.status, 201);
      const read = await call('/api/iot-readings', { actor });
      assert.equal(read.status, 200);
      assert.equal(read.value.connection.card_management_ready, false);
      await assertStatus(
        200,
        call('/api/iot-devices', { actor, body: { action: 'rotate', device_id: source } }),
      );
      const blocked = await call('/api/iot-devices', {
        actor,
        body: { action: 'update', device_id: source, display_name: 'New name' },
      });
      assert.equal(blocked.status, 503);
      assert.equal(blocked.value.error, 'IOT_MANAGEMENT_NOT_READY');
    } finally {
      await db.query(
        'ALTER TABLE meter_app.iot_devices RENAME COLUMN archived_at_staged TO archived_at',
      );
    }
  } finally {
    await db.query(
      'ALTER TABLE meter_app.iot_devices RENAME COLUMN display_name_staged TO display_name',
    );
    await db.query('DELETE FROM meter_app.iot_devices WHERE device_id=$1', [source]);
  }
});

test('work reports persist times and private revisions separately from daily reports and graphs', async () => {
  const actor = await login(await seed());
  for (const plant of ['JRE', 'UNILAND']) {
    const daily = exampleDraft(plant);
    const d = { ...createWorkingHoursDraft(plant, daily.startDate), rows: daily.rows };
    const normal = await call('/api/reports', { actor, body: { draft: daily } });
    const first = await call('/api/reports', { actor, body: { draft: d } });
    assert.equal(normal.status, 201);
    assert.equal(first.status, 201);
    assert.notEqual(first.value.id, normal.value.id);
    assert.equal((await call('/api/reports?id=' + first.value.id, { actor })).status, 404);
    await assertStatus(
      404,
      call('/api/reports?id=' + first.value.id + '&kind=workingHours', { actor: admin }),
    );
    assert.equal((await call('/api/reports?plant=' + plant, { actor })).value.reports.length, 1);
    const list = await call('/api/reports?kind=workingHours&plant=' + plant, { actor });
    assert.equal(list.value.reports.length, 1);
    assert.equal(list.value.reports[0].end_date, d.startDate);
    const original = first.value.snapshot.output.reportText;
    d.endTime = '17:15';
    d.rows[0].end[0] = String(Number(d.rows[0].end[0]) + 1);
    const revised = await call('/api/reports', {
      actor,
      body: { id: first.value.id, baseRevision: 1, draft: d },
    });
    assert.equal(revised.status, 200);
    assert.equal(revised.value.revision, 2);
    const old = await call('/api/reports?id=' + first.value.id + '&kind=workingHours&revision=1', {
      actor,
    });
    assert.equal(old.value.snapshot.output.reportText, original);
    const query = '/api/graphs?plant=' + plant + '&start=2026-09-01&end=2026-09-30';
    const dailyGraph = await call(query, { actor });
    const workGraph = await call(query + '&kind=workingHours', { actor });
    assert.equal(dailyGraph.value.records.length, 1);
    assert.equal(workGraph.value.records.length, 1);
    assert.equal(workGraph.value.records[0].periodKind, 'workingHours');
    assert.equal(workGraph.value.records[0].minutes, 555);
    assert.equal(workGraph.value.records[0].revision, 2);
    assert.equal(
      workGraph.value.records[0].values.r0,
      calculateDraft(d).totalDirectEnergy * (plant === 'UNILAND' ? 1000 : 1),
    );
    assert.ok(
      Object.keys(workGraph.value.records[0].values)
        .filter((k) => k.startsWith('u') || k.startsWith('kg'))
        .every((k) => workGraph.value.records[0].values[k] === null),
    );
    d.utilities[0].value = 'invalid';
    await assertStatus(
      422,
      call('/api/reports', {
        actor,
        body: { id: first.value.id, baseRevision: 2, draft: d },
      }),
    );
  }
  assert.equal((await call('/api/reports?kind=unknown', { actor })).status, 400);
  await assertStatus(
    400,
    call('/api/graphs?plant=JRE&start=2026-09-01&end=2026-09-30&kind=unknown', { actor }),
  );
});

test('expanded draft saves are replaceable and protected from old clients and rollback writers', async () => {
  const actor = await login(await seed());
  const workspace = {
    version: 4,
    drafts: { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND') },
    workingHours: emptyWorkingHours(),
  };
  workspace.workingHours.JRE.rows[0].end[0] = '123.';
  const saved = await saveDrafts(actor, workspace, 0);
  assert.equal(saved.status, 200);
  const reread = (await call('/api/drafts', { actor })).value;
  assert.equal(reread.workspace.workingHours.JRE.rows[0].end[0], '123.');
  const old = { version: 4, drafts: workspace.drafts };
  const rejected = await saveDrafts(actor, old, reread.version);
  assert.equal(rejected.status, 409);
  assert.equal(rejected.value.error, 'DRAFT_FORMAT_CHANGED');
  await assertWorkspaceRefused(actor, old);
  assert.equal((await call('/api/drafts', { actor })).value.version, reread.version);
  assert.equal((await call('/api/reports?kind=workingHours', { actor })).value.reports.length, 0);
  await assertStatus(200, saveDrafts(actor, null, reread.version));
});
test('stale UNILAND clients cannot replace expanded daily or work drafts', async () => {
  const actor = await login(await seed());
  const workspace = {
    version: 4,
    drafts: { JRE: createDraft('JRE'), UNILAND: exampleDraft('UNILAND') },
    workingHours: emptyWorkingHours(),
  };
  const newIndex = PLANT_SCHEMAS.UNILAND.rows.findIndex((row) => row.name === 'Painting');
  workspace.drafts.UNILAND.rows[newIndex].end[0] = '123.';
  workspace.workingHours.UNILAND.rows[newIndex].start[0] = '45,00';
  const saved = await saveDrafts(actor, workspace, 0);
  assert.equal(saved.status, 200);
  for (const collection of ['drafts', 'workingHours']) {
    const stale = structuredClone(workspace);
    stale[collection].UNILAND = layout3Draft(stale[collection].UNILAND);
    const rejected = await saveDrafts(actor, stale, saved.value.version);
    assert.equal(rejected.status, 409);
    assert.equal(rejected.value.error, 'DRAFT_FORMAT_CHANGED');
  }
  const kept = (await call('/api/drafts', { actor })).value;
  assert.equal(kept.version, saved.value.version);
  assert.equal(kept.workspace.drafts.UNILAND.rows[newIndex].end[0], '123.');
  assert.equal(kept.workspace.workingHours.UNILAND.rows[newIndex].start[0], '45,00');
});

test('API boundaries reject unauthenticated reads, forged identities, cross-site writes and SQL-shaped input', async () => {
  for (const path of [
    '/api/reports',
    '/api/drafts',
    '/api/graphs?plant=JRE&start=2026-09-01&end=2026-09-30',
    '/api/users',
  ]) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal((await response.json()).error, 'LOGIN_REQUIRED');
  }
  for (const path of ['/api/auth', '/api/reports', '/api/drafts', '/api/users']) {
    const result = await call(path, {
      actor: admin,
      body: { action: 'logout' },
      headers: { Origin: 'https://untrusted.invalid' },
    });
    assert.equal(result.status, 403);
    assert.equal(result.value.error, 'ORIGIN_REJECTED');
  }
  const forged = await fetch(origin + '/api/reports', {
    headers: { Cookie: operator.cookie, 'X-Meter-User': admin.id },
  });
  assert.equal(forged.status, 409);
  assert.equal((await forged.json()).error, 'ACCOUNT_CHANGED');
  const injection = encodeURIComponent("' OR 1=1 --");
  assert.equal((await call('/api/reports?id=' + injection, { actor: operator })).status, 400);
  await assertStatus(
    400,
    call('/api/graphs?plant=' + injection + '&start=2026-09-01&end=2026-09-30', {
      actor: operator,
    }),
  );
  const wrongType = await call('/api/reports', {
    actor: operator,
    body: {},
    headers: { 'Content-Type': 'text/plain' },
  });
  assert.equal(wrongType.status, 415);
  assert.equal((await call('/api/auth', { actor: admin })).value.user.id, admin.id);
});

test('injection corpus cannot bypass login, alter SQL queries or promote an operator', async () => {
  const probe = await login(await seed());
  const payloads = [
    "' OR '1'='1",
    "'; SELECT 1; --",
    '\" OR 1=1 --',
    '<svg/onload=window.__probe=1>',
  ];
  for (const payload of payloads) {
    const auth = await call('/api/auth', {
      body: { action: 'login', username: probe.name, password: payload },
    });
    assert.equal(auth.status, 401);
    assert.equal(auth.cookie, undefined);
    const invalidName = await call('/api/auth', {
      body: { action: 'login', username: payload, password },
    });
    assert.equal(invalidName.status, 400);
    const query = encodeURIComponent(payload);
    for (const path of [
      '/api/reports?id=' + query,
      '/api/reports?page=' + query,
      '/api/graphs?plant=JRE&start=' + query + '&end=2026-09-30',
    ])
      assert.equal((await call(path, { actor: probe })).status, 400);
    const draft = exampleDraft('JRE');
    draft.rows[0].end[0] = payload;
    await assertStatus(
      422,
      call('/api/reports', {
        actor: probe,
        body: { draft, owner_id: admin.id, role: 'admin' },
      }),
    );
  }
  assert.equal((await call('/api/reports', { actor: probe })).value.reports.length, 0);
  await assertStatus(
    403,
    call('/api/users', {
      actor: probe,
      body: { action: 'create', username: 'not-created', role: 'admin' },
    }),
  );
  assert.equal((await call('/api/auth', { actor: probe })).value.user.role, 'operator');
});

test('stored hostile text stays data and prototype/owner fields are discarded through draft and report persistence', async () => {
  const probe = await login(await seed());
  const draft = exampleDraft('JRE');
  const payload = "<img src=xss-probe onerror=window.__probe=1> '); SELECT 1; --";
  draft.utilities[0] = { value: '0', note: payload };
  const workspace = { version: 4, drafts: { JRE: draft, UNILAND: createDraft('UNILAND') } };
  Object.defineProperty(workspace, '__proto__', {
    value: { securityPolluted: true },
    enumerable: true,
  });
  workspace.owner_id = 'forged';
  // An own JSON __proto__ key must also be ignored without merging it into defaults.
  Object.defineProperty(draft, '__proto__', {
    value: { securityPolluted: true },
    enumerable: true,
  });
  await assertStatus(200, saveDrafts(probe, workspace, 0, { owner_id: admin.id }));
  const restored = (await call('/api/drafts', { actor: probe })).value.workspace;
  assert.equal(restored.drafts.JRE.utilities[0].note, payload);
  assert.equal(Object.hasOwn(restored, 'owner_id'), false);
  assert.equal(Object.hasOwn(restored.drafts.JRE, '__proto__'), false);
  assert.equal({}.securityPolluted, undefined);
  const saved = await call('/api/reports', { actor: probe, body: { draft, owner_id: admin.id } });
  assert.equal(saved.status, 201);
  const own = await call('/api/reports?id=' + saved.value.id, { actor: probe });
  assert.equal(own.value.snapshot.draft.utilities[0].note, payload);
  assert.ok(own.value.snapshot.output.reportText.includes(payload));
  assert.equal((await call('/api/reports?id=' + saved.value.id, { actor: admin })).status, 404);
  assert.equal((await call('/api/users', { actor: probe })).status, 403);
});

test('malformed HTTP bodies, duplicate cookies and browser cross-site metadata cannot bypass boundaries', async () => {
  const headers = {
    Origin: origin,
    'Content-Type': 'application/json',
    Cookie: operator.cookie,
    'X-Meter-User': operator.id,
  };
  for (const [body, status] of [
    ['{', 400],
    ['[]', 400],
    ['null', 400],
    [JSON.stringify({ padding: 'x'.repeat(512 * 1024) }), 413],
  ]) {
    const r = await fetch(origin + '/api/drafts', { method: 'POST', headers, body });
    assert.equal(r.status, status);
    assert.equal(r.headers.get('cache-control'), 'private, no-store');
  }
  for (const Cookie of [
    operator.cookie + '; ' + operator.cookie,
    'meter_session=' + randomBytes(32).toString('base64url'),
  ]) {
    const r = await fetch(origin + '/api/reports', {
      headers: { Cookie, 'X-Meter-User': operator.id },
    });
    assert.equal(r.status, 401);
  }
  for (const Origin of ['', 'null', 'https://attacker.invalid']) {
    const r = await fetch(origin + '/api/auth', {
      method: 'POST',
      headers: { ...headers, Origin },
      body: JSON.stringify({ action: 'logout' }),
    });
    assert.equal(r.status, 403);
  }
  const r = await fetch(origin + '/api/auth', {
    method: 'POST',
    headers: { ...headers, 'Sec-Fetch-Site': 'cross-site' },
    body: JSON.stringify({ action: 'logout' }),
  });
  assert.equal(r.status, 403);
  assert.equal((await call('/api/auth', { actor: operator })).value.user.id, operator.id);
  for (const path of ['/api/auth', '/api/reports', '/api/drafts', '/api/users', '/api/graphs'])
    assert.equal((await call(path, { actor: operator, method: 'PUT' })).status, 405);
});

test('a database connection that ends inside a transaction fails that request only', async () => {
  // Without a listener for errors of clients in use, this ends the process and all its requests.
  await assert.rejects(
    transaction(runtime, async (client) => {
      const { pid } = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0];
      const lost = new Promise((resolve) => client.once('end', resolve));
      await db.query('SELECT pg_terminate_backend($1)', [pid]);
      await lost;
      await client.query('SELECT 1');
    }),
  );
  assert.equal((await runtime.query('SELECT 1 AS value')).rows[0].value, 1);
});

test('two password changes at once give one winner and no server error', async () => {
  for (let round = 0; round < 3; round++) {
    const actor = await autosaveActor();
    const results = await Promise.all(
      ['first', 'second'].map((word) =>
        call('/api/auth', {
          actor,
          body: {
            action: 'changePassword',
            currentPassword: password,
            password: 'Synthetic replacement phrase ' + word,
          },
        }),
      ),
    );
    assert.deepEqual(results.map((result) => result.status).sort(), [200, 401]);
  }
});

test('a new sign-in ends the session it replaces and leaves other devices signed in', async () => {
  const user = await seed();
  const first = await login(user);
  const elsewhere = await login(user);
  const again = await call('/api/auth', {
    body: { action: 'login', username: user.name, password },
    headers: { Cookie: first.cookie },
  });
  assert.equal(again.status, 200);
  await assertStatus(401, call('/api/reports', { actor: first }));
  await assertStatus(200, call('/api/reports', { actor: elsewhere }));
  await assertStatus(200, call('/api/reports', { actor: { ...user, cookie: again.cookie } }));
});

test('a sign-in removes expired sessions of all accounts and old limits in bounded steps', async () => {
  const gone = await seed();
  const key = (name) => 'old-limit-' + name + '-' + gone.id;
  await db.query(
    `INSERT INTO meter_app.sessions(token_hash,user_id,auth_version,expires_at)
     SELECT $1::text||n,$2,1,now()-interval '1 second' FROM generate_series(1,150) n`,
    [gone.id, gone.id],
  );
  await db.query(
    `INSERT INTO meter_app.rate_limits(key_hash,window_start,hits)
     VALUES($1,now()-interval '25 hours',9),($2,now()-interval '23 hours',9)`,
    [key('a'), key('b')],
  );
  const left = async () =>
    (await dbRow('SELECT count(*)::int AS n FROM meter_app.sessions WHERE user_id=$1', [gone.id]))
      .n;
  await login(await seed());
  // Another test may leave a few expired sessions, which count for the 100 of one sign-in.
  const rest = await left();
  assert.ok(rest >= 50 && rest < 150, String(rest));
  await login(await seed());
  assert.equal(await left(), 0);
  assert.deepEqual(
    await dbRows('SELECT key_hash FROM meter_app.rate_limits WHERE key_hash=ANY($1)', [
      [key('a'), key('b')],
    ]),
    [{ key_hash: key('b') }],
  );
});

test('login throttling persists across handler instances and canonical username variations', async () => {
  const probe = await seed();
  const key = rateKey('login:user:' + probe.name, env);
  let previous,
    blocked = false;
  // Count attempts within the actual database window, not across a wall-clock rollover.
  // Two windows still leave enough attempts to observe the unchanged 10-attempt limit.
  for (let i = 0; i < 22 && !blocked; i++) {
    const result = await call(i % 2 ? '/api/auth-replica' : '/api/auth', {
      body: {
        action: 'login',
        username: i % 2 ? ' ' + probe.name.toUpperCase() + ' ' : probe.name,
        password: 'wrong synthetic password',
      },
      headers: { 'X-Forwarded-For': '203.0.113.' + (i + 1) },
    });
    const counter = await dbRow(
      'SELECT hits,window_start::text FROM meter_app.rate_limits WHERE key_hash=$1',
      [key],
    );
    assert.ok(counter);
    assert.equal(
      counter.hits,
      previous?.window_start === counter.window_start ? previous.hits + 1 : 1,
    );
    blocked = counter.hits > 10;
    assert.equal(result.status, blocked ? 429 : 401);
    assert.equal(result.value.error, blocked ? 'RATE_LIMITED' : 'INVALID_CREDENTIALS');
    assert.equal(result.cookie, undefined);
    previous = counter;
  }
  assert.equal(blocked, true, 'The 11th attempt in one database window must be blocked');
  assert.equal(previous.hits, 11);

  // Reproduce the boundary explicitly on this synthetic key: the next window starts at one.
  await db.query(
    "UPDATE meter_app.rate_limits SET window_start=now()-interval '15 minutes' WHERE key_hash=$1",
    [key],
  );
  const reset = await call('/api/auth-replica', {
    body: { action: 'login', username: probe.name, password: 'wrong synthetic password' },
  });
  assert.equal(reset.status, 401);
  assert.equal(reset.value.error, 'INVALID_CREDENTIALS');
  assert.equal(reset.cookie, undefined);
  assert.equal(
    (await dbRow('SELECT hits FROM meter_app.rate_limits WHERE key_hash=$1', [key])).hits,
    1,
  );
});

test('authentication IP budget is shared across accounts and handlers and ignores forged forwarded addresses', async () => {
  const key = rateKey('auth:ip:127.0.0.1', env);
  const probes = [await seed(), await seed()];
  for (const [index, hits] of [59, 60].entries()) {
    // Place this synthetic counter ahead of the boundary to avoid a clock rollover.
    await db.query(
      `INSERT INTO meter_app.rate_limits(key_hash,window_start,hits)
       VALUES($1,now()+interval '15 minutes',$2)
       ON CONFLICT(key_hash) DO UPDATE SET window_start=EXCLUDED.window_start,hits=EXCLUDED.hits`,
      [key, hits],
    );
    const result = await call(index ? '/api/auth-replica' : '/api/auth', {
      body: { action: 'login', username: probes[index].name, password: 'wrong synthetic password' },
      headers: { 'X-Forwarded-For': '203.0.113.' + (index + 1) },
    });
    assert.equal(result.status, index ? 429 : 401);
    assert.equal(result.value.error, index ? 'RATE_LIMITED' : 'INVALID_CREDENTIALS');
    assert.equal(result.cookie, undefined);
    assert.equal(
      (await dbRow('SELECT hits FROM meter_app.rate_limits WHERE key_hash=$1', [key])).hits,
      hits + 1,
    );
  }
});

test('working drafts replace partial entries without report revisions and reject stale or foreign writes', async () => {
  const workspace = {
    version: 4,
    drafts: { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND') },
  };
  workspace.drafts.JRE.rows[0].start[0] = '123.';
  workspace.drafts.JRE.water = { start: '100,25', end: '' };
  workspace.drafts.JRE.additionalReadings = [
    { start: '100,25', end: '' },
    { start: '', end: '' },
    { start: '', end: '' },
    { start: '', end: '' },
  ];
  const initial = await call('/api/drafts', { actor: operator });
  assert.equal(initial.status, 200);
  assert.equal(initial.value.version, 0);
  assert.equal((await call('/api/drafts')).status, 401);
  await assertStatus(
    403,
    call('/api/drafts', {
      actor: operator,
      body: { workspace, baseVersion: 0 },
      headers: { Origin: 'https://other.invalid' },
    }),
  );
  const saved = await saveDrafts(operator, workspace, 0, { owner_id: admin.id });
  assert.equal(saved.status, 200);
  assert.equal(saved.value.version, 1);
  assert.ok(Number.isFinite(Date.parse(saved.value.updated_at)));
  assert.equal((await call('/api/drafts', { actor: admin })).value.workspace, null);
  const repeat = await saveDrafts(operator, workspace, 0);
  assert.equal(repeat.value.version, 1);
  assert.equal(repeat.value.unchanged, true);
  assert.equal(repeat.value.updated_at, saved.value.updated_at);
  assert.equal(
    (await call('/api/drafts', { actor: operator })).value.updated_at,
    saved.value.updated_at,
  );
  assert.equal((await call('/api/reports', { actor: operator })).value.reports.length, 0);
  const replacements = ['124', '125'].map((value) => {
    const copy = structuredClone(workspace);
    copy.drafts.JRE.rows[0].start[0] = value;
    return saveDrafts(operator, copy, 1);
  });
  const results = await Promise.all(replacements);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(results.find((r) => r.status === 409).value.error, 'DRAFT_CONFLICT');
  const latest = await call('/api/drafts', { actor: operator });
  assert.equal(latest.value.version, 2);
  assert.equal(latest.value.workspace.drafts.JRE.rows[0].end[0], '');
  assert.deepEqual(latest.value.workspace.drafts.JRE.water, workspace.drafts.JRE.water);
  assert.deepEqual(
    latest.value.workspace.drafts.JRE.additionalReadings,
    workspace.drafts.JRE.additionalReadings,
  );
  await assertStatus(400, saveDrafts(operator, {}, 2));
  await assertStatus(200, saveDrafts(operator, null, 2));
  await assertStatus(409, saveDrafts(operator, workspace, 0));
  assert.equal((await call('/api/drafts', { actor: operator })).value.workspace, null);
});
let server, origin, admin, operator, other, reportId;
const routes = {
  '/api/iot-gateway': iotGatewayHandler(() => runtime, env),
  '/api/iot-gateways': iotGatewaysHandler(() => runtime, env),
  '/api/iot-refresh': iotRefreshHandler(() => runtime, env),
  '/api/iot-watch': iotWatchHandler(() => runtime, env),
  '/api/iot-devices': iotDevicesHandler(() => runtime, env),
  '/api/iot-ingest': iotIngestHandler(() => runtime, env),
  '/api/iot-readings': iotReadingsHandler(() => runtime, env),
  '/api/auth': authHandler(() => runtime, env),
  '/api/auth-replica': authHandler(() => runtime, env),
  '/api/users': usersHandler(() => runtime, env),
  '/api/drafts': draftsHandler(() => runtime, env),
  '/api/graphs': graphsHandler(() => runtime, env),
  '/api/graphs-replica': graphsHandler(() => runtime, env),
  '/api/reports': reportsHandler(() => runtime, env),
};
async function call(path, { body, raw, actor, headers = {}, method } = {}) {
  raw ??= body && JSON.stringify(body);
  const h = { ...headers };
  if (actor) {
    h.Cookie = actor.cookie;
    h['X-Meter-User'] = actor.id;
  }
  if (raw) {
    h.Origin ??= origin;
    h['Content-Type'] ??= 'application/json';
  }
  const response = await fetch(origin + path, {
    method: method || (raw ? 'POST' : 'GET'),
    headers: h,
    body: raw,
  });
  return {
    status: response.status,
    value: await response.json(),
    cookie: response.headers.get('set-cookie')?.split(';')[0],
  };
}
async function seed(role = 'operator', temporary = false, fixedName) {
  const id = randomUUID();
  const name = fixedName ?? 'test-' + id.slice(0, 12);
  ids.push(id);
  names.push(name);
  await db.query(
    'INSERT INTO meter_app.users(id,username,password_hash,role,must_change_password) VALUES ($1,$2,$3,$4,$5)',
    [id, name, await hashPassword(password), role, temporary],
  );
  return { id, name };
}
async function login(user, pwd = password) {
  const result = await call('/api/auth', {
    body: { action: 'login', username: user.name, password: pwd },
  });
  assert.equal(result.status, 200);
  return { ...user, cookie: result.cookie };
}

test('meter configuration step-up verifies fresh credentials and audits each attempt', async () => {
  const editor = await login(await seed('admin', false, 'power-engineer'));
  const sessionFor = (actor) => getSession(runtime, { headers: { cookie: actor.cookie } }, origin);
  const session = await sessionFor(editor);
  for (const [actor, canEditMeterConfig] of [
    [editor, true],
    [admin, false],
    [operator, false],
    [other, false],
  ]) {
    const me = await call('/api/auth', { actor });
    assert.equal(me.status, 200);
    assert.equal(me.value.user.canEditMeterConfig, canEditMeterConfig);
    assert.equal(Object.hasOwn(me.value.user, 'password_hash'), false);
  }

  let validations = 0;
  let mutations = 0;
  const publish = (candidate, actor = session, ip = '192.0.2.1', rejectMutation = false) =>
    withMeterConfigPublish(
      runtime,
      actor,
      { ip, env },
      {
        validate() {
          validations++;
          return { password: candidate, change: { factory: 'JRE' } };
        },
        async mutate(client, change) {
          mutations++;
          assert.deepEqual(change, { factory: 'JRE' });
          if (rejectMutation) {
            await audit(client, editor.id, 'test_meter_config_mutation', editor.id);
            throw new HttpError(409, 'TEST_PUBLISH_REJECTED');
          }
          return change.factory;
        },
      },
    );
  const rejected = (status, code) => (error) =>
    error instanceof HttpError && error.status === status && error.code === code;
  for (const actor of [admin, operator]) {
    await assert.rejects(
      publish(password, await sessionFor(actor)),
      rejected(403, 'METER_CONFIG_FORBIDDEN'),
    );
  }
  assert.equal(validations, 0);
  await assert.rejects(
    withMeterConfigPublish(
      runtime,
      session,
      { ip: '192.0.2.1', env },
      {
        validate() {
          throw new HttpError(400, 'INVALID_INPUT');
        },
        mutate() {
          assert.fail('Invalid submissions cannot publish');
        },
      },
    ),
    rejected(400, 'INVALID_INPUT'),
  );

  const currentPassword = 'Another test-only passphrase 456';
  await db.query('UPDATE meter_app.users SET password_hash=$2 WHERE id=$1', [
    editor.id,
    await hashPassword(currentPassword),
  ]);
  await assert.rejects(publish(password), rejected(401, 'METER_CONFIG_STEP_UP_FAILED'));
  assert.equal(await publish(currentPassword), 'JRE');
  await assert.rejects(
    publish(currentPassword, session, '192.0.2.1', true),
    rejected(409, 'TEST_PUBLISH_REJECTED'),
  );
  assert.equal(mutations, 2);

  // A different IP can independently be locked, even with a valid password.
  await db.query(
    `INSERT INTO meter_app.rate_limits(key_hash,window_start,hits)
     VALUES ($1,to_timestamp(floor(extract(epoch FROM now()) / 900) * 900),5)`,
    [rateKey('meter-config:step-up:ip:192.0.2.2', env)],
  );
  await assert.rejects(
    publish(currentPassword, session, '192.0.2.2'),
    rejected(429, 'METER_CONFIG_STEP_UP_LOCKED'),
  );
  for (let attempt = 0; attempt < 4; attempt++) {
    await assert.rejects(publish(password), rejected(401, 'METER_CONFIG_STEP_UP_FAILED'));
  }
  await assert.rejects(publish(currentPassword), rejected(429, 'METER_CONFIG_STEP_UP_LOCKED'));
  await db.query('UPDATE meter_app.users SET role=$2 WHERE id=$1', [editor.id, 'operator']);
  const demoted = await call('/api/auth', { actor: editor });
  assert.equal(demoted.value.user.canEditMeterConfig, false);
  await assert.rejects(publish(currentPassword), rejected(403, 'METER_CONFIG_FORBIDDEN'));
  assert.equal(mutations, 2);

  const { rows } = await db.query(
    'SELECT action, target_id FROM meter_app.audit_events WHERE actor_id=$1',
    [editor.id],
  );
  assert.deepEqual(rows.map((row) => row.action).sort(), [
    ...Array(7).fill('meter_config_step_up_failed'),
    ...Array(2).fill('meter_config_step_up_ok'),
  ]);
  assert.ok(rows.every((row) => row.target_id === editor.id));
});

before(async () => {
  await migrate(db);
  assert.deepEqual(await migrate(db), []);
  server = createServer((req, res) => {
    const handler = routes[new URL(req.url, 'http://localhost').pathname];
    if (handler) void handler(req, res);
    else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  env.APP_ORIGIN = origin;
  admin = await login(await seed('admin'));
  operator = await login(await seed());
  other = await login(await seed('operator', true));
});
beforeEach(async () => {
  // Independent scenarios share a loopback server, not one user's 15-minute login budget.
  // Keep the real limiter active within every scenario, including the boundary test above.
  await db.query('DELETE FROM meter_app.rate_limits WHERE key_hash=$1', [
    rateKey('auth:ip:127.0.0.1', env),
  ]);
});

after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  try {
    await transaction(db, async (client) => {
      await client.query(
        'DELETE FROM meter_app.consumption_history WHERE owner_id=ANY($1::uuid[])',
        [ids],
      );
      await client.query(
        'DELETE FROM meter_app.consumption_imports WHERE owner_id=ANY($1::uuid[])',
        [ids],
      );
      await client.query('DELETE FROM meter_app.report_revisions WHERE actor_id=ANY($1::uuid[])', [
        ids,
      ]);
      await client.query('DELETE FROM meter_app.reports WHERE owner_id=ANY($1::uuid[])', [ids]);
      await client.query(
        'DELETE FROM meter_app.audit_events WHERE actor_id=ANY($1::uuid[]) OR target_id=ANY($1::uuid[])',
        [ids],
      );
      await client.query('DELETE FROM meter_app.users WHERE id=ANY($1::uuid[])', [ids]);
      const keys = [
        'auth:ip:127.0.0.1',
        'meter-config:step-up:ip:192.0.2.1',
        'meter-config:step-up:ip:192.0.2.2',
        ...names.map((n) => 'login:user:' + n),
        ...ids.flatMap((id) => [
          'password:' + id,
          'reports:' + id,
          'admin:' + id,
          'drafts:' + id,
          'reads:' + id,
          'graphs:read:' + id,
          'meter-config:step-up:user:' + id,
          'iot:purge:user:' + id,
        ]),
      ].map((k) => rateKey(k, env));
      await client.query('DELETE FROM meter_app.rate_limits WHERE key_hash=ANY($1::text[])', [
        keys,
      ]);
    });
  } finally {
    if (runtime !== db) await runtime.end();
    await db.end();
  }
});
test('requests need a session, exact origin, JSON and the matching active account', async () => {
  assert.equal((await call('/api/reports')).status, 401);
  await assertStatus(
    403,
    call('/api/auth', {
      body: { action: 'login', username: operator.name, password },
      headers: { Origin: 'https://evil.example' },
    }),
  );
  await assertStatus(
    415,
    call('/api/auth', {
      body: { action: 'login', username: operator.name, password },
      headers: { 'Content-Type': 'text/plain' },
    }),
  );
  assert.equal(
    (await call('/api/reports', { headers: { Cookie: operator.cookie, 'X-Meter-User': admin.id } }))
      .value.error,
    'ACCOUNT_CHANGED',
  );
  assert.equal(
    (
      await call('/api/auth', {
        body: { action: 'login', username: operator.name, password: 'incorrect' },
      })
    ).value.error,
    'INVALID_CREDENTIALS',
  );
});
test('temporary accounts must change their password; the old session is revoked', async () => {
  assert.equal(
    (await call('/api/reports', { actor: other })).value.error,
    'PASSWORD_CHANGE_REQUIRED',
  );
  const old = { ...other };
  const changed = await call('/api/auth', {
    actor: other,
    body: {
      action: 'changePassword',
      currentPassword: password,
      password: 'New test-only passphrase 456',
    },
  });
  assert.equal(changed.status, 200);
  assert.equal(changed.value.user.mustChangePassword, false);
  other.cookie = changed.cookie;
  assert.equal((await call('/api/reports', { actor: old })).status, 401);
  assert.equal((await call('/api/reports', { actor: other })).status, 200);
});
test('UNILAND tank gas persists incomplete drafts, recalculates on the server and separates kg graph history', async () => {
  const actor = await login(await seed());
  const draft = exampleDraft('UNILAND');
  const point = (reading) => ({ reading, temperature: '' });
  draft.utilities[0] = { value: '12.5', note: 'synthetic manual value' };
  const legacy = await call('/api/reports', { actor, body: { draft } });
  assert.equal(legacy.status, 201);
  draft.gas.entries[0] = {
    enabled: true,
    start: point('60'),
    end: point(''),
    refills: [{ before: point('50'), after: point('80') }],
  };
  draft.water = { start: '100,25', end: '' };
  const workspace = { version: 4, drafts: { JRE: createDraft('JRE'), UNILAND: draft } };
  await assertStatus(200, saveDrafts(actor, workspace, 0));
  const restored = (await call('/api/drafts', { actor })).value.workspace;
  assert.deepEqual(restored.drafts.UNILAND.gas, draft.gas);
  assert.deepEqual(restored.drafts.UNILAND.water, draft.water);
  await assertStatus(
    422,
    call('/api/reports', { actor, body: { id: legacy.value.id, baseRevision: 1, draft } }),
  );
  draft.gas.entries[0].end.reading = '40';
  draft.water.end = '125.75';
  draft.gas.entries[0].kg = 999999;
  const saved = await call('/api/reports', {
    actor,
    body: { id: legacy.value.id, baseRevision: 1, draft, output: { gas: [{ kg: 999999 }] } },
  });
  assert.equal(saved.status, 200);
  const own = (await call('/api/reports?id=' + saved.value.id, { actor })).value.snapshot;
  assert.equal(own.draft.gas.version, 'uniland-2026-10-v1');
  assert.equal(own.draft.gas.entries[0].kg, undefined);
  assert.equal(own.draft.utilities[0].value, '12.5');
  assert.deepEqual(own.draft.water, draft.water);
  assert.equal(own.output.water.value, '25.5');
  assert.match(own.output.reportText, /LPG: 4735.29 Kg/);
  assert.ok(Math.abs(own.output.gas[0].kg - 4735.29) < 1e-7);
  const original = await call('/api/reports?id=' + saved.value.id + '&revision=1', { actor });
  assert.equal(original.value.snapshot.output.reportText, legacy.value.snapshot.output.reportText);
  assert.match(original.value.snapshot.output.reportText, /LPG: 12.5 Nm3/);
  const graphs = await call('/api/graphs?plant=UNILAND&start=2026-09-01&end=2026-09-30', { actor });
  assert.equal(graphs.status, 200);
  assert.equal(graphs.value.records[0].values.kg0, 4735.29);
  assert.equal(graphs.value.records[0].values.u0, null);
  assert.equal(graphs.value.records[0].values.u4, 25.5);
  assert.equal((await call('/api/reports?id=' + saved.value.id, { actor: other })).status, 404);
  draft.gas.version = createDraft('JRE').gas.version;
  await assertStatus(
    400,
    call('/api/reports', { actor, body: { id: saved.value.id, baseRevision: 2, draft } }),
  );
  await assertStatus(400, saveDrafts(actor, workspace, 1));
});

test('both plants expose explicitly marked stock increases while preserving stored plus notation and revisions', async () => {
  const actor = await login(await seed());
  for (const plant of ['JRE', 'UNILAND']) {
    const draft = exampleDraft(plant);
    const point = (reading) => ({ reading, temperature: '' });
    draft.gas.entries[2] = { enabled: true, start: point('1050'), end: point('1000'), refills: [] };
    const original = await call('/api/reports', { actor, body: { draft } });
    assert.equal(original.status, 201);
    [draft.gas.entries[2].start, draft.gas.entries[2].end] = [
      draft.gas.entries[2].end,
      draft.gas.entries[2].start,
    ];
    draft.gas.entries[2].kg = 999999;
    const saved = await call('/api/reports', {
      actor,
      body: {
        id: original.value.id,
        baseRevision: 1,
        draft,
        output: { reportText: 'forged', gas: [{ kg: 999999 }] },
      },
    });
    assert.equal(saved.status, 200);
    const stored = (await call('/api/reports?id=' + saved.value.id, { actor })).value.snapshot;
    assert.ok(stored.output.gas[0].kg < 0);
    assert.equal(stored.draft.gas.entries[2].kg, undefined);
    assert.equal(stored.draft.gas.entries[2].end.reading, '1050');
    assert.equal(stored.output.gas[0].warnings[0].code, 'gasStockIncrease');
    assert.match(stored.output.reportText, /Nitrogen: \+[\d.]+ Kg \(measured stock increase\)/);
    const old = await call('/api/reports?id=' + saved.value.id + '&revision=1', { actor });
    assert.equal(old.value.snapshot.output.reportText, original.value.snapshot.output.reportText);
    const graphs = await call('/api/graphs?plant=' + plant + '&start=2026-09-01&end=2026-09-30', {
      actor,
    });
    assert.equal(graphs.status, 200);
    const metric = plant === 'JRE' ? 'u2' : 'kg3';
    assert.equal(
      graphs.value.records[0].values[metric],
      Math.abs(Number(stored.output.gas[0].kg.toFixed(6))),
    );
    assert.ok(graphs.value.records[0].stockIncrease.includes(metric));
    draft.gas.entries[2].end = point('950');
    draft.gas.entries[2].refills = [{ before: point('1010'), after: point('1100') }];
    const positive = await call('/api/reports', {
      actor,
      body: { id: saved.value.id, baseRevision: 2, draft },
    });
    assert.equal(positive.status, 200);
    assert.ok(positive.value.snapshot.output.gas[0].kg > 0);
    assert.equal(positive.value.snapshot.output.gas[0].warnings[0].point, 'before0');
    const positiveGraphs = await call(
      '/api/graphs?plant=' + plant + '&start=2026-09-01&end=2026-09-30',
      { actor },
    );
    assert.equal(
      positiveGraphs.value.records[0].values[plant === 'JRE' ? 'u2' : 'kg3'],
      Number(positive.value.snapshot.output.gas[0].kg.toFixed(6)),
    );
    assert.equal(
      (await call('/api/reports?id=' + saved.value.id + '&revision=2', { actor })).value.snapshot
        .output.reportText,
      stored.output.reportText,
    );
    draft.gas.entries[2].refills = [{ before: point('1100'), after: point('1090') }];
    await assertStatus(
      422,
      call('/api/reports', { actor, body: { id: saved.value.id, baseRevision: 3, draft } }),
    );
    assert.equal(
      (await call('/api/reports?id=' + saved.value.id, { actor })).value.latestRevision,
      3,
    );
  }
});

test('report ownership comes from the session; server output and raw readings are retained', async () => {
  const draft = exampleDraft('JRE');
  draft.water = { start: '100,25', end: '125.75' };
  draft.additionalReadings = [
    { start: '10.25', end: '14.5' },
    ...Array.from({ length: 3 }, () => ({ start: '', end: '' })),
  ];
  draft.gas.entries[3] = {
    enabled: true,
    start: { reading: '587', temperature: '33.5', unit: 'mm' },
    end: { reading: '550', temperature: '33.5', unit: 'mm' },
    refills: [],
  };
  const saved = await call('/api/reports', {
    actor: operator,
    body: { draft, owner_id: other.id, output: { reportText: 'forged' } },
  });
  assert.equal(saved.status, 201);
  reportId = saved.value.id;
  assert.equal(saved.value.snapshot.output.reportText, calculateDraft(draft).reportSectionText);
  const own = await call('/api/reports?id=' + reportId, { actor: operator });
  assert.equal(own.value.snapshot.draft.rows[0].start[0], draft.rows[0].start[0]);
  assert.deepEqual(own.value.snapshot.draft.gas, draft.gas);
  assert.deepEqual(own.value.snapshot.draft.water, draft.water);
  assert.equal(own.value.snapshot.output.water.value, '25.5');
  assert.deepEqual(own.value.snapshot.draft.additionalReadings, draft.additionalReadings);
  assert.match(own.value.snapshot.output.reportText, /T1 consumption: 4.25 kWh/);
  assert.equal(own.value.snapshot.output.gas[0].calibration, gasCalibration('JRE').version);
  assert.ok(Math.abs(own.value.snapshot.output.gas[0].kg - 154.2086) < 1e-7);
  assert.equal((await call('/api/reports?id=' + reportId, { actor: other })).status, 404);
  assert.equal((await call('/api/reports?id=' + reportId, { actor: admin })).status, 404);
  await assertStatus(
    404,
    call('/api/reports', { actor: other, body: { id: reportId, baseRevision: 1, draft } }),
  );
  const duplicate = await call('/api/reports', { actor: operator, body: { draft } });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.value.unchanged, true);
  assert.equal(duplicate.value.revision, 1);
  assert.equal((await call('/api/reports', { actor: other, body: { draft } })).status, 201);
  assert.equal((await call('/api/reports', { actor: operator })).value.reports.length, 1);
});
test('concurrent edits keep one winner and preserve the old revision', async () => {
  const draft = exampleDraft('JRE');
  draft.rows[0].end[0] = '99999';
  const results = await Promise.all(
    [1, 2].map((value) => {
      const different = structuredClone(draft);
      different.rows[0].end[0] = String(99997 + value);
      return call('/api/reports', {
        actor: operator,
        body: { id: reportId, baseRevision: 1, draft: different },
      });
    }),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const original = await call('/api/reports?id=' + reportId + '&revision=1', { actor: operator });
  assert.equal(original.value.latestRevision, 2);
  assert.equal(original.value.snapshot.draft.rows[0].end[0], exampleDraft('JRE').rows[0].end[0]);
  const incomplete = structuredClone(draft);
  incomplete.rows[0].end[0] = '';
  await assertStatus(
    422,
    call('/api/reports', {
      actor: operator,
      body: { id: reportId, baseRevision: 2, draft: incomplete },
    }),
  );
  assert.equal(
    (await call('/api/reports?id=' + reportId, { actor: operator })).value.latestRevision,
    2,
  );
});
test('graphs use only the current owner latest revisions and validate the date range', async () => {
  const path = '/api/graphs?plant=JRE&start=2026-09-01&end=2026-09-30';
  assert.equal((await call(path)).status, 401);
  const own = await call(path, { actor: operator });
  assert.equal(own.status, 200);
  assert.equal(own.value.records.length, 1);
  assert.equal(own.value.records[0].id, reportId);
  assert.equal(own.value.records[0].revision, 2);
  const foreign = await call(path, { actor: other });
  assert.equal(foreign.value.records.length, 1);
  assert.notEqual(foreign.value.records[0].id, reportId);
  assert.deepEqual((await call(path, { actor: admin })).value.records, []);
  assert.equal(
    (await call(path + '&owner_id=' + other.id, { actor: operator })).value.records[0].id,
    reportId,
  );
  await assertStatus(
    400,
    call('/api/graphs?plant=JRE&start=2026-02-31&end=2026-09-30', { actor: operator }),
  );
  await assertStatus(
    400,
    call('/api/graphs?plant=JRE&start=2025-01-01&end=2026-09-30', { actor: operator }),
  );
  assert.equal(
    (await call('/api/graphs?plant=JRE&start=2026-10-01&end=2026-10-30', { actor: operator })).value
      .records.length,
    0,
  );
  const latest = await call('/api/reports?id=' + reportId, { actor: operator });
  assert.match(latest.value.snapshot.output.reportText, /^1\. Total: -$/m);
  assert.equal(
    own.value.records[0].values.r0,
    null,
    'latest unavailable result must not reuse an older total',
  );
});
test('historical imports are atomic, idempotent, owner-scoped and preserve existing reports', async () => {
  const input = {
    version: 1,
    sourceName: 'synthetic.xlsx',
    sourceSha256: 'b'.repeat(64),
    records: [
      {
        plant: 'JRE',
        startDate: '2026-09-01',
        endDate: '2026-09-03',
        values: { w0: 12, w1: 0 },
        sheet: 'JRE',
        row: 4,
        range: 'C4:T4',
      },
      {
        plant: 'JRE',
        startDate: exampleDraft('JRE').startDate,
        endDate: exampleDraft('JRE').endDate,
        values: { w0: 99 },
        sheet: 'JRE',
        row: 5,
        range: 'C5:T5',
      },
    ],
  };
  const plan = await importHistory(db, { username: operator.name, input });
  assert.equal(plan.toImport, 1);
  assert.equal(plan.skipped, 1);
  assert.equal(
    (
      await dbRow(
        'SELECT count(*)::int AS n FROM meter_app.consumption_history WHERE owner_id=$1',
        [operator.id],
      )
    ).n,
    0,
  );
  await assert.rejects(
    () => importHistory(db, { username: operator.name, input, apply: true, expectedPlan: 'stale' }),
    /IMPORT_PLAN_CHANGED/,
  );
  const applied = await importHistory(db, {
    username: operator.name,
    input,
    apply: true,
    expectedPlan: plan.planHash,
  });
  assert.equal(applied.imported, 1);
  assert.equal(
    (
      await importHistory(db, {
        username: operator.name,
        input,
        apply: true,
        expectedPlan: plan.planHash,
      })
    ).alreadyImported,
    true,
  );
  const path = '/api/graphs?plant=JRE&start=2026-09-01&end=2026-09-30';
  const own = await call(path, { actor: operator });
  const imported = own.value.records.find((r) => r.source === 'excel');
  assert.equal(imported.values.w0, 12);
  assert.equal(imported.values.w1, 0);
  assert.equal(imported.values.r0, null);
  assert.equal(imported.days, 2);
  assert.equal(imported.revision, null);
  assert.equal(
    (await call(path, { actor: other })).value.records.some((r) => r.source === 'excel'),
    false,
  );
  assert.equal((await call('/api/reports', { actor: operator })).value.reports.length, 1);
  const conflicting = structuredClone(input);
  conflicting.sourceSha256 = 'c'.repeat(64);
  conflicting.records[0].values.w0 = 13;
  await assert.rejects(
    () => importHistory(db, { username: operator.name, input: conflicting }),
    /IMPORT_CONFLICT/,
  );
  const permission = (
    await runtime.query(
      "SELECT has_table_privilege(current_user,'meter_app.consumption_history','SELECT') AS can_read,has_table_privilege(current_user,'meter_app.consumption_history','INSERT') AS can_write",
    )
  ).rows[0];
  assert.equal(permission.can_read, true);
  if (runtime !== db) assert.equal(permission.can_write, false);
});

test('admin account management does not grant access to private reports; reset and disable revoke sessions', async () => {
  assert.equal((await call('/api/users', { actor: operator })).status, 403);
  const name = 'test-' + randomUUID().slice(0, 12);
  names.push(name);
  const created = await call('/api/users', {
    actor: admin,
    body: { action: 'create', username: name, role: 'admin' },
  });
  assert.equal(created.status, 200);
  ids.push(created.value.id);
  const createdLogin = await login({ id: created.value.id, name }, created.value.temporaryPassword);
  assert.equal((await call('/api/auth', { actor: createdLogin })).value.user.role, 'operator');
  await assertStatus(
    400,
    call('/api/users', {
      actor: admin,
      body: { action: 'setActive', id: admin.id, active: false },
    }),
  );
  const reset = await call('/api/users', {
    actor: admin,
    body: { action: 'resetPassword', id: operator.id },
  });
  assert.equal(reset.status, 200);
  assert.equal((await call('/api/reports', { actor: operator })).status, 401);
  const newSession = await login(operator, reset.value.temporaryPassword);
  await assertStatus(
    200,
    call('/api/users', {
      actor: admin,
      body: { action: 'setActive', id: operator.id, active: false },
    }),
  );
  assert.equal((await call('/api/auth', { actor: newSession })).value.user, null);
});
test('expired sessions and logout cannot read reports; repeated wrong passwords are rate limited', async () => {
  const badName = 'test-' + randomUUID().slice(0, 12);
  names.push(badName);
  for (let i = 0; i < 10; i++)
    await assertStatus(
      401,
      call('/api/auth', {
        body: { action: 'login', username: badName, password: 'incorrect' },
      }),
    );
  await assertStatus(
    429,
    call('/api/auth', {
      body: { action: 'login', username: badName, password: 'incorrect' },
    }),
  );
  await db.query(
    "UPDATE meter_app.sessions SET expires_at=now()-interval '1 minute' WHERE user_id=$1",
    [other.id],
  );
  assert.equal((await call('/api/reports', { actor: other })).status, 401);
  assert.equal((await call('/api/auth', { actor: admin, body: { action: 'logout' } })).status, 200);
  assert.equal((await call('/api/reports', { actor: admin })).status, 401);
});

test('Night and daily reports coexist on identical dates with owner-isolated revisions and immutable graphs', async () => {
  const actor = await login(await seed()),
    other = await login(await seed());
  for (const plant of ['JRE', 'UNILAND']) {
    const daily = exampleDraft(plant),
      night = {
        ...createNightShiftDraft(plant, daily.startDate),
        rows: structuredClone(daily.rows),
      };
    const normal = await call('/api/reports', { actor, body: { draft: daily } });
    const first = await call('/api/reports', { actor, body: { draft: night } });
    assert.equal(normal.status, 201);
    assert.equal(first.status, 201);
    assert.notEqual(normal.value.id, first.value.id);
    assert.equal((await call('/api/reports?id=' + first.value.id, { actor })).status, 404);
    await assertStatus(
      404,
      call('/api/reports?id=' + first.value.id + '&kind=nightShift', { actor: other }),
    );
    const original = first.value.snapshot.output.reportText;
    night.endTime = '08:15';
    night.rows[0].end[0] = String(Number(night.rows[0].end[0]) + 1);
    const revised = await call('/api/reports', {
      actor,
      body: { id: first.value.id, baseRevision: 1, draft: night },
    });
    assert.equal(revised.status, 200);
    assert.equal(revised.value.revision, 2);
    const old = await call('/api/reports?id=' + first.value.id + '&kind=nightShift&revision=1', {
      actor,
    });
    assert.equal(old.value.snapshot.output.reportText, original);
    const list = await call('/api/reports?kind=nightShift&plant=' + plant, { actor });
    assert.equal(list.value.reports.length, 1);
    const graph = await call(
      '/api/graphs?plant=' + plant + '&start=2026-09-01&end=2026-09-30&kind=nightShift',
      { actor },
    );
    assert.equal(graph.status, 200);
    assert.equal(graph.value.records.length, 1);
    assert.equal(graph.value.records[0].minutes, 915);
    assert.equal(graph.value.records[0].periodKind, 'nightShift');
    const invalid = { ...night, endDate: night.startDate };
    assert.equal((await call('/api/reports', { actor, body: { draft: invalid } })).status, 422);
  }
});

test('Night drafts reject old writers, conflicting shared cells and direct rollback overwrites', async () => {
  const actor = await login(await seed());
  const workspace = {
    version: 4,
    drafts: { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND') },
    workingHours: emptyWorkingHours(),
    nightShifts: emptyNightShifts(),
  };
  workspace.workingHours.JRE = createWorkingHoursDraft('JRE', '2026-09-16');
  workspace.nightShifts.JRE = createNightShiftDraft('JRE', '2026-09-16');
  workspace.workingHours.JRE.rows[0].end[0] = '123.';
  workspace.nightShifts.JRE.rows[0].start[0] = '123.';
  workspace.nightShifts.JRE.rows[0].end[0] = '124.';
  const first = await saveDrafts(actor, workspace, 0);
  assert.equal(first.status, 200);
  const old = structuredClone(workspace);
  delete old.nightShifts;
  const rejected = await saveDrafts(actor, old, first.value.version);
  assert.equal(rejected.status, 409);
  assert.equal(rejected.value.error, 'DRAFT_FORMAT_CHANGED');
  await assertWorkspaceRefused(actor, old);
  const conflicting = structuredClone(workspace);
  conflicting.nightShifts.JRE.rows[0].start[0] = '999';
  await assertStatus(400, saveDrafts(actor, conflicting, first.value.version));
  const kept = (await call('/api/drafts', { actor })).value;
  assert.equal(kept.version, first.value.version);
  assert.equal(kept.workspace.nightShifts.JRE.rows[0].start[0], '123.');
});

test('three-period drafts round trip, preserve legacy differences and leave saved outputs immutable', async () => {
  const actor = await login(await seed());
  const workspace = { version: 4, drafts: {}, workingHours: {}, nightShifts: {} };
  for (const plant of ['JRE', 'UNILAND']) {
    const [daily, after, night] = reportPeriods(plant);
    daily.rows[0].start[0] = '999';
    workspace.drafts[plant] = daily;
    workspace.workingHours[plant] = after;
    workspace.nightShifts[plant] = night;
  }
  const first = await saveDrafts(actor, workspace, 0);
  assert.equal(first.status, 200);
  const kept = (await call('/api/drafts', { actor })).value;
  const snapshots = [];
  for (const plant of ['JRE', 'UNILAND']) {
    const periods = [
      kept.workspace.drafts[plant],
      kept.workspace.workingHours[plant],
      kept.workspace.nightShifts[plant],
    ];
    assert.equal(periods[0].rows[0].start[0], '999');
    assert.equal(periods[1].rows[0].start[0], '1000');
    assert.equal(selectReport(periods, 'all').error, 'selectionReadings');
    const next = shareElectricityEdits(periods, 'workingHours', [{ ri: 0, mi: 0, side: 'start' }]);
    assert.equal(selectReport(next, 'all').success, true);
    for (const draft of next) {
      const saved = await call('/api/reports', { actor, body: { draft } });
      assert.equal(saved.status, 201);
      snapshots.push({
        id: saved.value.id,
        kind: draft.periodKind || 'daily',
        output: saved.value.snapshot.output,
      });
    }
    assert.equal(new Set(snapshots.map((s) => s.id)).size, snapshots.length);
    next[1].rows[0].end[0] = '1005';
    const edited = shareElectricityEdits(next, 'workingHours', [{ ri: 0, mi: 0, side: 'end' }]);
    [
      kept.workspace.drafts[plant],
      kept.workspace.workingHours[plant],
      kept.workspace.nightShifts[plant],
    ] = edited;
  }
  const updated = await saveDrafts(actor, kept.workspace, kept.version);
  assert.equal(updated.status, 200);
  const reread = (await call('/api/drafts', { actor })).value;
  for (const plant of ['JRE', 'UNILAND']) {
    assert.equal(reread.workspace.workingHours[plant].rows[0].end[0], '1005');
    assert.equal(reread.workspace.nightShifts[plant].rows[0].start[0], '1005');
    assert.equal(reread.workspace.drafts[plant].water.end, '102');
  }
  for (const snapshot of snapshots) {
    const old = await call('/api/reports?id=' + snapshot.id + '&kind=' + snapshot.kind, { actor });
    assert.deepEqual(old.value.snapshot.output, snapshot.output);
  }
});

test('new reports reject cumulative readings fractionally above the documented maximum', async () => {
  const actor = await login(await seed());
  const draft = exampleDraft('UNILAND');
  draft.rows[0].start[0] = draft.rows[0].end[0] = '1000000000000.000001';
  const response = await call('/api/reports', { actor, body: { draft } });
  assert.equal(response.status, 422);
  assert.equal(response.value.error, 'INCOMPLETE_REPORT');
  assert.equal(
    (await db.query('SELECT id FROM meter_app.reports WHERE owner_id=$1', [actor.id])).rowCount,
    0,
  );
});

test('read budgets are shared across handlers, owner-scoped and independent of editing', async () => {
  const actor = await login(await seed());
  const peer = await login(await seed());
  const setBudget = async (prefix, hits, expired = false) =>
    db.query(
      `INSERT INTO meter_app.rate_limits(key_hash,window_start,hits)
       VALUES($1,to_timestamp(floor(extract(epoch FROM now()) / 900) * 900) - $3::integer * interval '30 minutes',$2)
       ON CONFLICT(key_hash) DO UPDATE SET hits=excluded.hits,window_start=excluded.window_start`,
      [rateKey(prefix + actor.id, env), hits, expired ? 1 : 0],
    );
  await setBudget('reads:', 599);
  assert.equal((await call('/api/drafts', { actor })).status, 200);
  const blocked = await fetch(origin + '/api/reports', {
    headers: { Cookie: actor.cookie, 'X-Meter-User': actor.id },
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get('retry-after'), '900');
  assert.equal(blocked.headers.get('cache-control'), 'private, no-store');
  assert.equal((await blocked.json()).error, 'RATE_LIMITED');
  assert.equal((await call('/api/reports', { actor: peer })).status, 200);
  assert.equal((await call('/api/users', { actor })).status, 403);
  // An exhausted read budget must not prevent saving an unfinished draft.
  await assertStatus(200, saveDrafts(actor, null, 0));
  await setBudget('reads:', 600, true);
  assert.equal((await call('/api/drafts', { actor })).status, 200);
  await setBudget('graphs:read:', 119);
  const query = '?plant=JRE&start=2026-01-01&end=2026-01-02';
  assert.equal((await call('/api/graphs' + query, { actor })).status, 200);
  assert.equal((await call('/api/graphs-replica' + query, { actor })).status, 429);
  assert.equal((await call('/api/graphs' + query, { actor: peer })).status, 200);
  assert.equal((await call('/api/drafts', { actor })).status, 200);
});

test('stale JRE clients cannot remove new meter fields from any electricity period', async () => {
  const actor = await login(await seed());
  const [daily, after, night] = reportPeriods('JRE', '2026-10-25');
  const workspace = {
    version: 4,
    drafts: { JRE: daily, UNILAND: createDraft('UNILAND') },
    workingHours: { JRE: after, UNILAND: createWorkingHoursDraft('UNILAND') },
    nightShifts: { JRE: night, UNILAND: createNightShiftDraft('UNILAND') },
  };
  daily.rows[4].end[1] = '1010,';
  const saved = await saveDrafts(actor, workspace, 0);
  assert.equal(saved.status, 200);
  for (const collection of ['drafts', 'workingHours', 'nightShifts'])
    for (const legacy of [
      layout2Draft,
      layout3JreDraft,
      layout4JreDraft,
      layout5JreDraft,
      layout6JreDraft,
    ]) {
      const old = structuredClone(workspace);
      old[collection].JRE = legacy(old[collection].JRE);
      const rejected = await saveDrafts(actor, old, saved.value.version);
      assert.equal(rejected.status, 409);
      assert.equal(rejected.value.error, 'DRAFT_FORMAT_CHANGED');
      const report = await call('/api/reports', { actor, body: { draft: old[collection].JRE } });
      assert.equal(report.status, 409);
      assert.equal(report.value.error, 'METER_LAYOUT_CHANGED');
    }
  const kept = (await call('/api/drafts', { actor })).value;
  assert.equal(kept.version, saved.value.version);
  assert.equal(kept.workspace.drafts.JRE.rows[4].end[1], '1010,');
  assert.equal(kept.workspace.workingHours.JRE.rows[29].end[0], '1004');
  assert.equal(kept.workspace.nightShifts.JRE.rows[29].start[0], '1004');
  assert.equal(kept.workspace.drafts.JRE.rows[15].end[2], '2000');
});

test('JRE report API stores raw Piping meter 3 while recalculating net Window and Piping output', async () => {
  const actor = await login(await seed());
  for (const [i, draft] of reportPeriods('JRE').entries()) {
    const response = await call('/api/reports', { actor, body: { draft, totalEnergy: 999999 } });
    assert.equal(response.status, 201);
    const loaded = await call(
      '/api/reports?id=' + response.value.id + '&kind=' + (draft.periodKind || 'daily'),
      { actor },
    );
    assert.equal(loaded.status, 200);
    const saved = loaded.value.snapshot;
    assert.equal(saved.draft.meterLayout, 8);
    assert.deepEqual(saved.draft.rows[15], draft.rows[15]);
    assert.match(
      saved.output.reportText,
      new RegExp('16\\. Piping Building 1#: ' + [1010, 404, 606][i] + '\\.00 kWh'),
    );
    assert.match(
      saved.output.reportText,
      new RegExp('4\\. Window: ' + [3010, 1204, 1806][i] + '\\.00 kWh'),
    );
    assert.match(
      saved.output.reportText,
      new RegExp('20\\. Structural Laboratory: ' + [600, 240, 360][i] + '\\.00 kWh'),
    );
  }
});

test('JRE report API recalculates Building 2 from exact scaled components, preserving raw observations and saved revisions', async () => {
  const actor = await login(await seed());
  for (const [index, draft] of reportPeriods('JRE').entries()) {
    const response = await call('/api/reports', {
      actor,
      body: { draft, totalEnergy: 999999, engineVersion: '0.11.6-alpha' },
    });
    assert.equal(response.status, 201);
    const url = '/api/reports?id=' + response.value.id + '&kind=' + (draft.periodKind || 'daily');
    const loaded = await call(url, { actor });
    assert.equal(loaded.status, 200);
    const saved = loaded.value.snapshot;
    assert.deepEqual(saved.draft.rows[18], draft.rows[18]);
    assert.deepEqual(saved.draft.rows[5], draft.rows[5]);
    assert.deepEqual(saved.draft.rows[10], draft.rows[10]);
    assert.match(
      saved.output.reportText,
      new RegExp('19\\. Electricity Building 2#: ' + [950, 380, 570][index] + '\\.00 kWh'),
    );
    assert.deepEqual(saved.draft.rows[30], draft.rows[30]);
    const graph = await call(
      '/api/graphs?plant=JRE&start=2026-09-01&end=2026-09-30&kind=' + (draft.periodKind || 'daily'),
      { actor },
    );
    assert.equal(graph.value.records[0].values.r30, [10, 4, 6][index]);
    for (const source of [5, 10, 30]) {
      const invalid = structuredClone(draft);
      invalid.rows[source].end[0] = '';
      const rejected = await call('/api/reports', {
        actor,
        body: { draft: invalid, id: response.value.id, baseRevision: 1 },
      });
      assert.equal(rejected.status, 422);
      assert.equal(rejected.value.error, 'INCOMPLETE_REPORT');
    }
    const kept = await call(url, { actor });
    assert.equal(kept.value.revision, 1);
    assert.deepEqual(kept.value.snapshot, saved);
  }
});

test('Structural zero rule is enforced by the server in every period without replacing raw observations or saved revisions', async () => {
  const actor = await login(await seed());
  for (const [index, draft] of reportPeriods('JRE').entries()) {
    draft.rows[19].start[0] = index === 2 ? '1004' : '1000';
    draft.rows[19].end[0] = index === 1 ? '1004' : '1010';
    const raw = structuredClone(draft),
      kind = draft.periodKind || 'daily';
    const response = await call('/api/reports', { actor, body: { draft, totalEnergy: 999999 } });
    assert.equal(response.status, 201);
    const url = '/api/reports?id=' + response.value.id + '&kind=' + kind;
    const saved = (await call(url, { actor })).value.snapshot;
    assert.deepEqual(saved.draft.rows[19], raw.rows[19]);
    assert.deepEqual(saved.draft.rows[15], raw.rows[15]);
    assert.match(saved.output.reportText, /20\. Structural Laboratory: 0 kWh/);
    assert.match(saved.output.worksheetText, /^Structural: 0$/m);
    assert.doesNotMatch(saved.output.reportText, /included Piping Building 1# usage exceeds/);
    const graph = await call('/api/graphs?plant=JRE&start=2026-09-01&end=2026-09-30&kind=' + kind, {
      actor,
    });
    assert.equal(graph.status, 200);
    assert.equal(graph.value.records[0].values.w11, 0);
    for (const row of [15, 19]) {
      const invalid = structuredClone(draft);
      invalid.rows[row].end[0] = '';
      const rejected = await call('/api/reports', {
        actor,
        body: { draft: invalid, id: response.value.id, baseRevision: 1 },
      });
      assert.equal(rejected.status, 422);
      assert.equal(rejected.value.error, 'INCOMPLETE_REPORT');
    }
    const kept = (await call(url, { actor })).value;
    assert.equal(kept.revision, 1);
    assert.deepEqual(kept.snapshot, saved);
  }
});

test('each plant saves shift gas, refill observations, Water and manual totals with server-owned calculations and immutable revisions', async () => {
  const actor = await login(await seed());
  for (const plant of ['JRE', 'UNILAND'])
    for (const draft of utilityPeriods(plant).slice(1)) {
      draft.gas.entries[0].refills = [
        { before: { reading: '60', temperature: '' }, after: { reading: '75', temperature: '' } },
      ];
      const raw = structuredClone(draft),
        expected = calculateDraft(draft);
      const response = await call('/api/reports', {
        actor,
        body: { draft, totalEnergy: 999999, gas: { kg: 999999 } },
      });
      assert.equal(response.status, 201);
      const url = '/api/reports?id=' + response.value.id + '&kind=' + draft.periodKind;
      const first = (await call(url, { actor })).value.snapshot;
      assert.deepEqual(first.draft.gas, raw.gas);
      assert.deepEqual(first.draft.water, raw.water);
      assert.deepEqual(first.draft.utilities, raw.utilities);
      assert.equal(first.draft.utilityLayout, 1);
      assert.equal(first.output.reportText, expected.reportSectionText);
      assert.equal(first.output.gas[0].kg, expected.gasResults[0].kg);
      const graph = await call(
        '/api/graphs?plant=' + plant + '&start=2026-09-01&end=2026-09-30&kind=' + draft.periodKind,
        { actor },
      );
      assert.equal(graph.status, 200);
      assert.equal(graph.value.records[0].values.u4, Number(expected.waterResult.value));
      draft.water.end = String(Number(draft.water.end) + 1);
      const revised = await call('/api/reports', {
        actor,
        body: { id: response.value.id, baseRevision: 1, draft },
      });
      assert.equal(revised.status, 200);
      assert.equal(revised.value.revision, 2);
      const original = (await call(url + '&revision=1', { actor })).value.snapshot;
      assert.deepEqual(original, first);
      draft.gas.entries[3].end.temperature = '';
      const invalid = await call('/api/reports', {
        actor,
        body: { id: response.value.id, baseRevision: 2, draft },
      });
      assert.equal(invalid.status, 422);
      assert.equal((await call(url, { actor })).value.revision, 2);
    }
});

test('shift utility markers and migration guards prevent stale clients and rollback writers from discarding new records', async () => {
  const actor = await login(await seed()),
    j = utilityPeriods(),
    u = utilityPeriods('UNILAND');
  const workspace = {
    version: 4,
    drafts: { JRE: j[0], UNILAND: u[0] },
    workingHours: { JRE: j[1], UNILAND: u[1] },
    nightShifts: { JRE: j[2], UNILAND: u[2] },
  };
  const saved = await saveDrafts(actor, workspace, 0);
  assert.equal(saved.status, 200);
  for (const collection of ['workingHours', 'nightShifts']) {
    const old = structuredClone(workspace);
    delete old[collection].JRE.utilityLayout;
    old[collection].JRE.gas.entries[0].refills = [];
    const rejected = await saveDrafts(actor, old, saved.value.version);
    assert.equal(rejected.status, 409);
    assert.equal(rejected.value.error, 'DRAFT_FORMAT_CHANGED');
    await assertWorkspaceRefused(actor, old);
  }
  const raw = structuredClone(j[1]);
  delete raw.utilityLayout;
  assert.equal((await call('/api/reports', { actor, body: { draft: raw } })).status, 409);
  const report = await call('/api/reports', { actor, body: { draft: j[1] } });
  assert.equal(report.status, 201);
  const oldSnapshot = structuredClone(report.value.snapshot);
  delete oldSnapshot.draft.utilityLayout;
  await assertRefused(
    '23514',
    'INSERT INTO meter_app.report_revisions(report_id,revision,actor_id,snapshot) VALUES($1,2,$2,$3::jsonb)',
    [report.value.id, actor.id, JSON.stringify(oldSnapshot)],
  );
  const kept = await call('/api/reports?id=' + report.value.id + '&kind=workingHours', { actor });
  assert.equal(kept.value.revision, 1);
  assert.deepEqual(kept.value.snapshot, report.value.snapshot);
  assert.equal((await call('/api/drafts', { actor })).value.version, saved.value.version);
});
async function autosaveActor() {
  const user = await seed();
  const token = await issueSession(db, { id: user.id, auth_version: 1 });
  return { ...user, cookie: sessionCookie(origin, token).split(';')[0] };
}
function autosaveWorkspace(draft) {
  const workspace = {
    version: 4,
    autosaveLayout: 1,
    drafts: { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND') },
    workingHours: emptyWorkingHours(),
    nightShifts: emptyNightShifts(),
  };
  const collection =
    draft.periodKind === 'workingHours'
      ? 'workingHours'
      : draft.periodKind === 'nightShift'
        ? 'nightShifts'
        : 'drafts';
  workspace[collection][draft.plantKey] = structuredClone(draft);
  return workspace;
}
function partialPeriod(date = '2026-11-10') {
  const draft = createDraft('JRE', date, date === '2026-11-10' ? '2026-11-11' : '2026-11-12');
  draft.rows[0].start[0] = '100';
  draft.rows[0].end[0] = '125';
  return draft;
}

test('Outdoor meter 3 remains intact when old clients revisit archived periods in every mode', async () => {
  const actor = await autosaveActor();
  let version = 0;
  for (const draft of reportPeriods('JRE', '2026-11-07')) {
    draft.rows[2].start[2] = '1000.000001';
    draft.rows[2].end[2] = '1000.125002';
    const workspace = autosaveWorkspace(draft);
    let saved = await saveDrafts(actor, workspace, version);
    assert.equal(saved.status, 200);
    const key = ['JRE', draft.periodKind || 'daily', draft.startDate, draft.endDate].join(':');
    const url = '/api/drafts?period=' + encodeURIComponent(key);
    const before = (await call(url, { actor })).value;
    assert.deepEqual(before.draft.rows[2], draft.rows[2]);
    const elsewhere = structuredClone(draft);
    elsewhere.startDate = '2026-11-20';
    elsewhere.endDate = draft.periodKind === 'workingHours' ? '2026-11-20' : '2026-11-21';
    saved = await saveDrafts(actor, autosaveWorkspace(elsewhere), saved.value.version);
    assert.equal(saved.status, 200);
    // The active copy is no longer this period, so only its durable archive can protect it.
    const oldWorkspace = autosaveWorkspace(layout6JreDraft(draft));
    const rejected = await saveDrafts(actor, oldWorkspace, saved.value.version, {
      periodVersions: { [key]: before.version },
    });
    assert.equal(rejected.status, 409);
    assert.equal(rejected.value.error, 'DRAFT_FORMAT_CHANGED');
    assert.deepEqual((await call(url, { actor })).value, before);
    // A current client with the loaded version may still save an incomplete deliberate edit.
    draft.rows[2].end[2] = '';
    const updated = await saveDrafts(actor, autosaveWorkspace(draft), saved.value.version, {
      periodVersions: { [key]: before.version },
    });
    assert.equal(updated.status, 200);
    const after = (await call(url, { actor })).value;
    assert.equal(after.draft.rows[2].start[2], '1000.000001');
    assert.equal(after.draft.rows[2].end[2], '');
    assert.equal(
      (
        await dbRow(
          'SELECT count(*)::int AS n FROM meter_app.report_revisions WHERE report_id IN (SELECT id FROM meter_app.reports WHERE owner_id=$1)',
          [actor.id],
        )
      ).n,
      0,
    );
    version = updated.value.version;
  }
});

test('JRE R32 kg persists with units and rejects stale clients and rollback writers without changing raw data or checkpoints', async () => {
  const actor = await autosaveActor(),
    draft = exampleDraft('JRE');
  draft.gas.entries[3] = {
    enabled: true,
    start: { reading: '1500.125', temperature: '', unit: 'kg' },
    end: { reading: '1200.025', temperature: '', unit: 'kg' },
    refills: [],
  };
  const workspace = autosaveWorkspace(draft);
  const saved = await saveDrafts(actor, workspace, 0);
  assert.equal(saved.status, 200);
  const key = ['JRE', 'daily', draft.startDate, draft.endDate].join(':');
  const stored = await call('/api/drafts?period=' + encodeURIComponent(key), { actor });
  assert.equal(stored.status, 200);
  assert.deepEqual(stored.value.draft.gas.entries[3], draft.gas.entries[3]);
  const missingUnit = structuredClone(workspace);
  delete missingUnit.drafts.JRE.gas.entries[3].end.unit;
  const malformed = await saveDrafts(actor, missingUnit, saved.value.version);
  assert.equal(malformed.status, 400);
  const downgrade = (value) => {
    const old = structuredClone(value);
    old.version = GAS_TABLE_VERSION;
    for (const point of [
      old.entries[3].start,
      old.entries[3].end,
      ...old.entries[3].refills.flatMap((e) => [e.before, e.after]),
    ])
      delete point.unit;
    return old;
  };
  const oldWorkspace = structuredClone(workspace);
  oldWorkspace.drafts.JRE.gas = downgrade(draft.gas);
  const rejected = await saveDrafts(actor, oldWorkspace, saved.value.version);
  assert.equal(rejected.status, 409);
  assert.equal(rejected.value.error, 'DRAFT_FORMAT_CHANGED');
  await assertWorkspaceRefused(actor, oldWorkspace);
  const row = await dbRow(
    'SELECT snapshot FROM meter_app.period_autosaves WHERE owner_id=$1 AND plant=$2 AND start_date=$3',
    [actor.id, 'JRE', draft.startDate],
  );
  const oldSnapshot = structuredClone(row.snapshot);
  oldSnapshot.draft.gas = downgrade(oldSnapshot.draft.gas);
  await assertRefused(
    '23514',
    'UPDATE meter_app.period_autosaves SET snapshot=$2::jsonb WHERE owner_id=$1',
    [actor.id, JSON.stringify(oldSnapshot)],
  );
  const report = await call('/api/reports', {
    actor,
    body: { draft, autosaveLayout: 1, baseRevision: 0, workspaceVersion: saved.value.version },
  });
  assert.equal(report.status, 201);
  assert.equal(report.value.snapshot.draft.gas.version, JRE_GAS_INPUT_VERSION);
  assert.equal(report.value.snapshot.output.gas.find((g) => g.gas === 'R32').kg, 300.1);
  const oldCheckpoint = structuredClone(report.value.snapshot);
  oldCheckpoint.draft.gas = downgrade(oldCheckpoint.draft.gas);
  await assertRefused(
    '23514',
    'INSERT INTO meter_app.report_revisions(report_id,revision,actor_id,snapshot) VALUES($1,2,$2,$3::jsonb)',
    [report.value.id, actor.id, JSON.stringify(oldCheckpoint)],
  );
  const staleDraft = structuredClone(draft);
  staleDraft.gas = downgrade(draft.gas);
  const active = await call('/api/drafts', { actor });
  const queued = await saveDrafts(actor, autosaveWorkspace(partialPeriod()), active.value.version, {
    periods: [staleDraft],
  });
  assert.equal(queued.status, 409);
  assert.equal(queued.value.error, 'DRAFT_FORMAT_CHANGED');
  const cleared = await saveDrafts(actor, null, active.value.version);
  assert.equal(cleared.status, 200);
  const afterClear = await saveDrafts(actor, oldWorkspace, cleared.value.version);
  assert.equal(afterClear.status, 409);
  assert.equal(afterClear.value.error, 'DRAFT_FORMAT_CHANGED');
  await assertWorkspaceRefused(actor, oldWorkspace);
  const kept = await call('/api/reports?id=' + report.value.id, { actor });
  assert.deepEqual(kept.value.snapshot, report.value.snapshot);
  const keptRaw = await call('/api/drafts?period=' + encodeURIComponent(key), { actor });
  assert.deepEqual(keptRaw.value.draft.gas.entries[3], draft.gas.entries[3]);
});
test('partial autosaves appear as Revision 1 in history and monitoring before a manual checkpoint', async () => {
  const actor = await autosaveActor(),
    draft = partialPeriod(),
    workspace = autosaveWorkspace(draft);
  const saved = await saveDrafts(actor, workspace, 0, { periods: [] });
  assert.equal(saved.status, 200);
  assert.equal(saved.value.records.length, 1);
  const record = saved.value.records[0];
  assert.equal(record.revision, 1);
  assert.equal(record.checkpointRevision, 0);
  assert.equal(record.complete, false);
  const list = await call('/api/reports?plant=JRE', { actor });
  assert.equal(list.value.reports.length, 1);
  assert.equal(list.value.reports[0].revision, 1);
  assert.equal(list.value.reports[0].autosaved, true);
  const detail = await call('/api/reports?id=' + record.id, { actor });
  assert.equal(detail.value.snapshot.draft.rows[0].end[0], '125');
  assert.equal(detail.value.checkpointRevision, 0);
  const graph = await call('/api/graphs?plant=JRE&start=2026-11-01&end=2026-11-30', { actor });
  assert.equal(graph.value.records[0].values.r0, 25);
  assert.equal(graph.value.records[0].values.w0, null);
  assert.equal(graph.value.records[0].autosaved, true);
  assert.equal(
    (await dbRow('SELECT count(*)::int AS n FROM meter_app.reports WHERE owner_id=$1', [actor.id]))
      .n,
    0,
  );
  const other = await autosaveActor();
  assert.equal((await call('/api/reports?id=' + record.id, { actor: other })).status, 404);
  assert.equal(
    (await call('/api/graphs?plant=JRE&start=2026-11-01&end=2026-11-30', { actor: other })).value
      .records.length,
    0,
  );
});
test('manual checkpoints deduplicate repeated saves while later autosaves retain immutable revisions', async () => {
  const actor = await autosaveActor(),
    draft = partialPeriod(),
    workspace = autosaveWorkspace(draft);
  let saved = await saveDrafts(actor, workspace, 0, { periods: [] });
  let manual = await call('/api/reports', {
    actor,
    body: { autosaveLayout: 1, draft, baseRevision: 0, workspaceVersion: saved.value.version },
  });
  assert.equal(manual.status, 201);
  assert.equal(manual.value.revision, 1);
  assert.equal(manual.value.snapshot.complete, false);
  const first = structuredClone(manual.value.snapshot),
    id = manual.value.id;
  const repeated = await call('/api/reports', {
    actor,
    body: {
      autosaveLayout: 1,
      draft,
      id,
      baseRevision: 1,
      workspaceVersion: manual.value.workspaceVersion,
    },
  });
  assert.equal(repeated.status, 200);
  assert.equal(repeated.value.unchanged, true);
  assert.equal(repeated.value.revision, 1);
  // A retry after a lost response is content-idempotent even with the original token.
  const lost = await call('/api/reports', {
    actor,
    body: { autosaveLayout: 1, draft, baseRevision: 0, workspaceVersion: saved.value.version },
  });
  assert.equal(lost.value.unchanged, true);
  assert.equal(lost.value.revision, 1);
  draft.rows[0].end[0] = '135';
  const next = structuredClone(manual.value.workspace);
  next.drafts.JRE = draft;
  saved = await saveDrafts(actor, next, manual.value.workspaceVersion, { periods: [] });
  assert.equal(saved.status, 200);
  assert.equal(saved.value.records[0].revision, 1);
  const current = await call('/api/reports?id=' + id, { actor });
  assert.equal(current.value.snapshot.draft.rows[0].end[0], '135');
  const frozen = await call('/api/reports?id=' + id + '&revision=1', { actor });
  assert.deepEqual(frozen.value.snapshot, first);
  manual = await call('/api/reports', {
    actor,
    body: { autosaveLayout: 1, id, draft, baseRevision: 1, workspaceVersion: saved.value.version },
  });
  assert.equal(manual.status, 200);
  assert.equal(manual.value.revision, 2);
  assert.equal(
    (
      await dbRow('SELECT count(*)::int AS n FROM meter_app.report_revisions WHERE report_id=$1', [
        id,
      ])
    ).n,
    2,
  );
  assert.deepEqual(
    (await call('/api/reports?id=' + id + '&revision=1', { actor })).value.snapshot,
    first,
  );
});
test('period journal commits atomically, retries without rewriting, and rejects stale overwrites', async () => {
  const actor = await autosaveActor(),
    old = partialPeriod(),
    workspace = autosaveWorkspace(old);
  const initial = await saveDrafts(actor, workspace, 0, { periods: [] });
  old.rows[0].end[0] = '129';
  const next = partialPeriod('2026-11-11');
  next.rows[0].end[0] = '107';
  const request = {
    workspace: autosaveWorkspace(next),
    baseVersion: initial.value.version,
    periods: [old],
  };
  const saved = await call('/api/drafts', { actor, body: request });
  assert.equal(saved.status, 200);
  const retried = await call('/api/drafts', { actor, body: request });
  assert.equal(retried.status, 200);
  assert.equal(retried.value.unchanged, true);
  assert.equal(retried.value.updated_at, saved.value.updated_at);
  const graph = await call('/api/graphs?plant=JRE&start=2026-11-01&end=2026-11-30', { actor });
  assert.deepEqual(
    graph.value.records.map((r) => r.values.r0),
    [29, 7],
  );
  const conflicting = structuredClone(request);
  conflicting.periods[0].rows[0].end[0] = '999';
  assert.equal((await call('/api/drafts', { actor, body: conflicting })).status, 409);
  const after = await call('/api/graphs?plant=JRE&start=2026-11-01&end=2026-11-30', { actor });
  assert.deepEqual(
    after.value.records.map((r) => r.values.r0),
    [29, 7],
  );
  const malformed = structuredClone(request);
  malformed.baseVersion = saved.value.version;
  malformed.periods[0].rows = [];
  assert.equal((await call('/api/drafts', { actor, body: malformed })).status, 400);
  assert.equal((await call('/api/drafts', { actor })).value.version, saved.value.version);
});
test('concurrent identical manual checkpoints create one revision and older writers cannot erase adopted data', async () => {
  const actor = await autosaveActor(),
    draft = partialPeriod(),
    workspace = autosaveWorkspace(draft);
  const saved = await saveDrafts(actor, workspace, 0, { periods: [] });
  const body = { autosaveLayout: 1, draft, baseRevision: 0, workspaceVersion: saved.value.version };
  const results = await Promise.all([
    call('/api/reports', { actor, body }),
    call('/api/reports', { actor, body }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 201]);
  assert.ok(results.some((r) => r.value.unchanged));
  const id = results[0].value.id;
  assert.equal(
    (
      await dbRow('SELECT count(*)::int AS n FROM meter_app.report_revisions WHERE report_id=$1', [
        id,
      ])
    ).n,
    1,
  );
  const legacy = structuredClone(workspace);
  delete legacy.autosaveLayout;
  await assertStatus(409, saveDrafts(actor, legacy, 2));
  await assert.rejects(
    db.query('UPDATE meter_app.working_drafts SET workspace=$2 WHERE owner_id=$1', [
      actor.id,
      JSON.stringify(legacy),
    ]),
    (error) => error.code === '23514',
  );
  const changed = structuredClone(draft);
  changed.rows[0].end[0] = '140';
  await assertStatus(
    409,
    call('/api/reports', { actor, body: { id, baseRevision: 1, draft: changed } }),
  );
});

test('manual checkpoints after an active-draft tombstone require recreation instead of failing with a server error', async () => {
  const actor = await autosaveActor(),
    draft = partialPeriod();
  const deleted = await saveDrafts(actor, null, 0);
  assert.equal(deleted.status, 200);
  const body = {
    autosaveLayout: 1,
    draft,
    baseRevision: 0,
    workspaceVersion: deleted.value.version,
  };
  const blocked = await call('/api/reports', { actor, body });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.value.error, 'DRAFT_CONFLICT');
  const restored = await saveDrafts(actor, autosaveWorkspace(draft), deleted.value.version);
  assert.equal(restored.status, 200);
  const report = await call('/api/reports', {
    actor,
    body: { ...body, workspaceVersion: restored.value.version },
  });
  assert.equal(report.status, 201);
  assert.equal(report.value.revision, 1);
});

test('JRE Warehouse Lighting API uses the report-date cutoff, recalculates net usage and preserves raw history', async () => {
  const actor = await login(await seed());
  for (const date of ['2026-10-24', '2026-10-25'])
    for (const [i, draft] of reportPeriods('JRE', date).entries()) {
      draft.rows[25].start = [['1000', '1000', '1008'][i]];
      draft.rows[25].end = [['1020', '1008', '1020'][i]];
      draft.rows[31].start = [date === '2026-10-24' ? '0' : ['10', '10', '11.5'][i]];
      draft.rows[31].end = [
        date === '2026-10-24' ? (i === 1 ? '0' : '10') : ['14', '11.5', '14'][i],
      ];
      const response = await call('/api/reports', { actor, body: { draft, totalEnergy: 999999 } });
      assert.equal(response.status, 201);
      const kind = draft.periodKind || 'daily';
      const saved = (
        await call('/api/reports?id=' + response.value.id + '&kind=' + kind, { actor })
      ).value.snapshot;
      const light = date === '2026-10-24' ? 0 : [160, 60, 100][i],
        net = [800, 320, 480][i] - light;
      assert.deepEqual(saved.draft.rows[31], draft.rows[31]);
      assert.match(
        saved.output.reportText,
        new RegExp('32\\. Warehouse Lighting: ' + (light ? light.toFixed(2) : '0') + ' kWh'),
      );
      assert.match(
        saved.output.reportText,
        new RegExp('26\\. Warehouse Area: ' + net.toFixed(2) + ' kWh'),
      );
      const graphs = await call(
        '/api/graphs?plant=JRE&start=' + date + '&end=' + date + '&kind=' + kind,
        { actor },
      );
      assert.equal(graphs.status, 200);
      assert.equal(graphs.value.records[0].values.r31, light);
      assert.equal(graphs.value.records[0].values.w15, net);
    }
});

test('stale queued JRE autosaves cannot erase Warehouse Lighting outside the active period', async () => {
  const actor = await autosaveActor(),
    archived = reportPeriods('JRE', '2026-10-25')[0],
    active = createDraft('JRE', '2026-10-27', '2026-10-28');
  archived.rows[25].start = ['1000'];
  archived.rows[25].end = ['1020'];
  archived.rows[31].start = ['10'];
  archived.rows[31].end = ['14'];
  const workspace = autosaveWorkspace(active);
  const saved = await saveDrafts(actor, workspace, 0, { periods: [archived] });
  assert.equal(saved.status, 200);
  assert.equal(saved.value.records.length, 1);
  const record = saved.value.records[0],
    before = (await call('/api/reports?id=' + record.id, { actor })).value;
  assert.deepEqual(before.snapshot.draft.rows[31], archived.rows[31]);
  const blocked = await saveDrafts(actor, workspace, saved.value.version, {
    periods: [layout5JreDraft(archived)],
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.value.error, 'DRAFT_FORMAT_CHANGED');
  const after = await call('/api/reports?id=' + record.id, { actor });
  assert.deepEqual(after.value.snapshot, before.snapshot);
  assert.equal((await call('/api/drafts', { actor })).value.version, saved.value.version);
  const graph = await call('/api/graphs?plant=JRE&start=2026-10-25&end=2026-10-25', { actor });
  assert.equal(graph.status, 200);
  assert.equal(graph.value.records[0].values.r31, 160);
  assert.equal(graph.value.records[0].values.w15, 640);
});

test('monitoring can read explicit checkpoints without silently restoring or merging a cleared working copy', async () => {
  for (const kind of ['daily', 'workingHours', 'nightShift']) {
    const actor = await autosaveActor(),
      draft = partialPeriod();
    if (kind !== 'daily')
      Object.assign(draft, {
        periodKind: kind,
        utilityLayout: 1,
        startTime: kind === 'nightShift' ? '17:00' : '08:00',
        endTime: kind === 'nightShift' ? '08:00' : '17:00',
        endDate: kind === 'nightShift' ? '2026-11-11' : '2026-11-10',
      });
    let saved = await saveDrafts(actor, autosaveWorkspace(draft), 0, { periods: [] });
    const manual = await call('/api/reports', {
      actor,
      body: { autosaveLayout: 1, draft, baseRevision: 0, workspaceVersion: saved.value.version },
    });
    assert.equal(manual.status, 201);
    draft.rows[0].start[0] = '';
    saved = await saveDrafts(actor, autosaveWorkspace(draft), manual.value.workspaceVersion, {
      periods: [],
    });
    assert.equal(saved.status, 200);
    const query = '/api/graphs?plant=JRE&start=2026-11-01&end=2026-11-30&kind=' + kind;
    const working = await call(query, { actor });
    assert.equal(working.value.records[0].values.r0, null);
    assert.equal(working.value.records[0].checkpointRevision, 1);
    const checkpoint = await call(query + '&view=checkpoint', { actor });
    assert.equal(checkpoint.status, 200);
    assert.equal(checkpoint.value.view, 'checkpoint');
    assert.equal(checkpoint.value.records[0].values.r0, 25);
    assert.equal(checkpoint.value.records[0].source, 'report');
    assert.equal(checkpoint.value.records[0].autosaved, undefined);
    assert.equal((await call(query + '&view=not-a-view', { actor })).status, 400);
    const peer = await autosaveActor();
    assert.equal((await call(query + '&view=checkpoint', { actor: peer })).value.records.length, 0);
    const stillWorking = await call('/api/reports?id=' + manual.value.id + '&kind=' + kind, {
      actor,
    });
    assert.equal(stillWorking.value.snapshot.draft.rows[0].start[0], '');
    const frozen = await call(
      '/api/reports?id=' + manual.value.id + '&kind=' + kind + '&revision=1',
      { actor },
    );
    assert.deepEqual(frozen.value.snapshot, manual.value.snapshot);
  }
});

test('period navigation reads owner data before replacing an archived document and rejects unloaded blanks', async () => {
  for (const kind of ['daily', 'workingHours', 'nightShift']) {
    const actor = await autosaveActor(),
      draft = partialPeriod();
    if (kind !== 'daily')
      Object.assign(draft, {
        periodKind: kind,
        utilityLayout: 1,
        startTime: kind === 'nightShift' ? '17:00' : '08:00',
        endTime: kind === 'nightShift' ? '08:00' : '17:00',
        endDate: kind === 'nightShift' ? '2026-11-11' : '2026-11-10',
      });
    let saved = await saveDrafts(actor, autosaveWorkspace(draft), 0, { periods: [] });
    assert.equal(saved.status, 200);
    const query =
      '/api/drafts?period=' +
      encodeURIComponent(['JRE', kind, draft.startDate, draft.endDate].join(':'));
    const before = await call(query, { actor });
    assert.equal(before.status, 200);
    const elsewhere = structuredClone(draft);
    elsewhere.startDate = '2026-11-20';
    elsewhere.endDate = kind === 'workingHours' ? '2026-11-20' : '2026-11-21';
    saved = await saveDrafts(actor, autosaveWorkspace(elsewhere), saved.value.version, {
      periods: [],
    });
    assert.equal(saved.status, 200);
    const blank = structuredClone(draft);
    blank.rows[0].start[0] = '';
    const rejected = await saveDrafts(actor, autosaveWorkspace(blank), saved.value.version, {
      periods: [],
    });
    assert.equal(rejected.status, 409);
    assert.deepEqual((await call(query, { actor })).value.draft, before.value.draft);
    const key = ['JRE', kind, draft.startDate, draft.endDate].join(':');
    const deliberate = await saveDrafts(actor, autosaveWorkspace(blank), saved.value.version, {
      periods: [],
      periodVersions: { [key]: before.value.version },
    });
    assert.equal(deliberate.status, 200);
    const peer = await autosaveActor();
    assert.equal((await call(query, { actor: peer })).value.draft, null);
    await assertStatus(
      400,
      call('/api/drafts?period=JRE%3Adaily%3A2026-02-30%3A2026-03-01', { actor }),
    );
  }
});

test('working daily gas uses owner-scoped complete shift evidence while retaining canonical documents and checkpoints', async () => {
  const actor = await autosaveActor(),
    outsider = await autosaveActor();
  const workspace = autosaveWorkspace(createDraft('JRE'));
  const expected = {};
  for (const plant of ['JRE', 'UNILAND']) {
    const [daily, after, night] = utilityPeriods(plant);
    after.gas.entries[2].refills = [
      { before: { reading: '850', temperature: '' }, after: { reading: '950', temperature: '' } },
    ];
    const balanced = structuredClone(daily);
    balanced.gas.entries[2].refills = structuredClone(after.gas.entries[2].refills);
    const calculated = calculateDraft(balanced);
    expected[plant] = calculated.gasResults;
    daily.gas.entries.forEach((entry, i) => {
      entry.enabled = false;
      daily.utilities[gasCalibration(plant).gases[i].utilityIndex].value = '';
    });
    workspace.drafts[plant] = daily;
    workspace.workingHours[plant] = after;
    workspace.nightShifts[plant] = night;
  }
  await assertStatus(200, saveDrafts(actor, workspace, 0));
  const other = structuredClone(workspace);
  other.workingHours.JRE.gas.entries[2].refills[0].after.reading = '990';
  await assertStatus(200, saveDrafts(outsider, other, 0));
  const read = async () =>
    Object.fromEntries(
      await Promise.all(
        ['reports', 'report_revisions', 'period_autosaves', 'working_drafts', 'users'].map(
          async (table) => [
            table,
            await dbRows(
              'SELECT to_jsonb(t) AS row FROM meter_app.' + table + ' t ORDER BY to_jsonb(t)::text',
            ),
          ],
        ),
      ),
    );
  const before = await read();
  for (const plant of ['JRE', 'UNILAND']) {
    const url = '/api/graphs?plant=' + plant + '&start=2026-09-16&end=2026-09-16';
    const response = await call(url, { actor });
    assert.equal(response.status, 200);
    assert.equal(response.value.records.length, 1);
    const record = response.value.records[0];
    assert.equal(record.gasProjected.length, 4);
    expected[plant].forEach((result) => {
      const gas = gasCalibration(plant).gases.find((g) => g.id === result.gas);
      const key = (plant === 'JRE' ? 'u' : 'kg') + gas.utilityIndex;
      assert.equal(record.values[key], Number(result.kg.toFixed(6)));
    });
    assert.equal(JSON.stringify(response.value).includes('"draft"'), false);
    assert.equal(JSON.stringify(response.value).includes('"refills"'), false);
    assert.equal(record.sourcePeriods.length, 3);
    const otherRecord = (await call(url, { actor: outsider })).value.records[0];
    if (plant === 'JRE') assert.notEqual(otherRecord.values.u2, record.values.u2);
    assert.equal((await call(url + '&view=checkpoint', { actor })).value.records.length, 0);
    const shifts = (await call(url + '&kind=workingHours', { actor })).value.records;
    assert.equal(shifts.length, 1);
    assert.equal(shifts[0].gasProjected, undefined);
  }
  assert.deepEqual(await read(), before);
});

test('working graph reads resolve nested dates from owner-scoped raw readings without changing stored application data', async () => {
  const actor = await autosaveActor(),
    outsider = await autosaveActor();
  for (const plant of ['JRE', 'UNILAND']) {
    let version = (await call('/api/drafts', { actor })).value.version;
    for (const [i, day] of [13, 14, 15].entries()) {
      const draft = createDraft(plant, `2026-11-${day}`, '2026-11-16');
      draft.rows.forEach((row) => {
        row.start.fill(String(1000 + i * 100));
        row.end.fill('1300');
      });
      draft.water = { start: String(100 + i * 10), end: '130' };
      if (plant === 'JRE') draft.airCompressor = { start: String(1000 + i * 10), end: '1030' };
      const response = await saveDrafts(actor, autosaveWorkspace(draft), version);
      assert.equal(response.status, 200);
      version = response.value.version;
    }
  }
  const read = async () =>
    Object.fromEntries(
      await Promise.all(
        ['reports', 'report_revisions', 'period_autosaves', 'working_drafts'].map(async (table) => {
          const result = await db.query(
            'SELECT to_jsonb(t) AS row FROM meter_app.' + table + ' t ORDER BY to_jsonb(t)::text',
          );
          return [table, result.rows];
        }),
      ),
    );
  const before = await read();
  for (const plant of ['JRE', 'UNILAND']) {
    const url = '/api/graphs?plant=' + plant + '&start=2026-11-01&end=2026-11-30';
    const response = await call(url, { actor });
    assert.equal(response.status, 200);
    const plotted = response.value.records.filter((r) => !r.superseded);
    assert.deepEqual(
      plotted.map((r) => r.startDate),
      ['2026-11-13', '2026-11-14', '2026-11-15'],
    );
    assert.equal(response.value.records.filter((r) => r.overlap).length, 0);
    assert.equal(response.value.records.filter((r) => r.dailyCoverage).length, 2);
    assert.deepEqual(
      plotted.map((r) => r.values.r0),
      plant === 'JRE' ? [100, 100, 100] : [320000, 320000, 320000],
    );
    assert.equal(plotted[0].values.u4, 10);
    assert.equal(JSON.stringify(response.value).includes('"draft"'), false);
    assert.equal(JSON.stringify(response.value).includes('"gas"'), false);
    assert.equal((await call(url, { actor: outsider })).value.records.length, 0);
    assert.equal((await call(url + '&view=checkpoint', { actor })).value.records.length, 0);
  }
  assert.deepEqual(await read(), before);
});

test('one event sent over Wi-Fi and a Gateway at the same time is stored once, also after a lost commit answer', async () => {
  const owner = await login(await seed('admin'));
  const [id, gateway] = ['race-' + randomUUID(), 'race-gw-' + randomUUID()];
  const [key, bearer] = ['d'.repeat(43), 'g'.repeat(43)];
  await addDevice(id, owner, key);
  await db.query(
    'INSERT INTO meter_app.iot_gateways(gateway_id,owner_id,token_hash,token_sealed) VALUES($1,$2,$3,$4)',
    [gateway, owner.id, tokenHash(bearer), 'v1.' + 'a'.repeat(100)],
  );
  await db.query(
    `INSERT INTO meter_app.iot_gateway_bindings(gateway_id,lora_node_id,device_id,owner_id,lora_credential)
     VALUES($1,2,$2,$3,$4)`,
    [gateway, id, owner.id, 'v1.' + 'a'.repeat(100)],
  );
  // A pause after the search for the event gives the other request time to store it.
  let slow = false;
  let lose = false;
  const pool = {
    query: (...args) => runtime.query(...args),
    async connect() {
      const client = await runtime.connect();
      return {
        async query(sql, params) {
          const result = await client.query(sql, params);
          if (slow && sql.startsWith('SELECT payload_hash'))
            await new Promise((resolve) => setTimeout(resolve, 60));
          if (lose && sql === 'COMMIT') throw new Error('connection lost');
          return result;
        },
        release: () => client.release(),
      };
    },
  };
  const live = { ...env, IOT_GATEWAY_ENABLED: '1' };
  const wifi = iotIngestHandler(() => pool, live);
  const lora = iotGatewayHandler(() => pool, live);
  const post = async (handler, headers, body) => {
    const res = { setHeader() {}, end: (text) => (res.value = JSON.parse(text)) };
    await handler(
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      },
      res,
    );
    return { status: res.statusCode, value: res.value };
  };
  const send = [
    (event) => post(wifi, { 'x-device-id': id, authorization: 'Bearer ' + key }, event),
    (event) =>
      post(
        lora,
        { 'x-gateway-id': gateway, authorization: 'Bearer ' + bearer },
        { action: 'ingest', lora_node_id: 2, event },
      ),
  ];
  const event = (name, energy = '10.5') => ({
    schema_version: 1,
    event_id: name,
    device_id: id,
    meter_id: 'meter_1',
    meter_profile: 'fort',
    event_type: 'telemetry',
    captured_at: '2025-12-31T17:00:00Z',
    quality: 'valid',
    readings: { active_energy_kwh: energy },
  });
  slow = true;
  for (let round = 0; round < 4; round++) {
    const name = 'race_' + round;
    const answers = await Promise.all([
      send[round % 2](event(name)),
      send[1 - (round % 2)](event(name)),
      send[round % 2](event(name, '99')),
    ]);
    const stored = await dbRows(
      'SELECT payload FROM meter_app.iot_readings WHERE device_id=$1 AND event_id=$2',
      [id, name],
    );
    assert.equal(stored.length, 1);
    const first = stored[0].payload.readings.active_energy_kwh === '10.5';
    assert.deepEqual(
      answers.map(({ status }) => status).sort(),
      first ? [200, 201, 409] : [201, 409, 409],
    );
    for (const { status, value } of answers)
      if (status === 409) assert.equal(value.error, 'EVENT_CONFLICT');
  }
  slow = false;
  const log = console.error;
  for (const [index, request] of send.entries()) {
    const name = 'lost_' + index;
    lose = true;
    console.error = () => {};
    try {
      assert.equal((await request(event(name))).status, 503);
    } finally {
      lose = false;
      console.error = log;
    }
    assert.deepEqual(await request(event(name)), {
      status: 200,
      value: { event_id: name, duplicate: true },
    });
  }
  await db.query('DELETE FROM meter_app.iot_readings WHERE device_id=$1', [id]);
  await db.query('DELETE FROM meter_app.iot_devices WHERE device_id=$1', [id]);
  await db.query('DELETE FROM meter_app.iot_gateways WHERE gateway_id=$1', [gateway]);
});

test('Gateway administration, device actions, shared transport dedup and operator visibility', async (t) => {
  const owner = await login(await seed('admin'));
  const stranger = await login(await seed('admin'));
  const viewer = await login(await seed());
  const gatewayId = 'gateway-' + randomUUID();
  const secondId = 'gateway-' + randomUUID();
  const id = 'meter-' + randomUUID();
  const foreignId = 'meter-' + randomUUID();
  const deviceBody = (device_id) => ({
    action: 'create',
    device_id,
    plant: 'JRE',
    meter_id: 'test-meter',
    meter_profile: 'schneider-pm5560',
    display_name: 'Test card',
    location: 'Pump room',
  });
  const manage = (action, fields = {}, actor = owner, headers) =>
    call('/api/iot-gateways', {
      actor,
      headers,
      body: { action, gateway_id: gatewayId, ...fields },
    });
  const card = (body, actor = owner) => call('/api/iot-devices', { actor, body });
  const sync = {
    action: 'sync',
    firmware: '0.2.0',
    network_id: 73,
    region: 'AS923',
    frequency_khz: 923000,
    nodes: [],
  };
  const forward = (body, key, gateway = gatewayId, headers = {}) =>
    call('/api/iot-gateway', {
      body,
      headers: { 'X-Gateway-Id': gateway, Authorization: 'Bearer ' + key, ...headers },
    });

  assert.equal((await forward(sync, 'x'.repeat(43))).value.error, 'IOT_GATEWAY_NOT_CONFIGURED');
  env.IOT_GATEWAY_ENABLED = '1';
  try {
    let bearer, secondBearer, deviceKey;
    await t.test('admin CRUD, shared IDs, origin and sealed Gateway key downloads', async () => {
      assert.equal((await manage('create', {}, viewer)).status, 403);
      await assertStatus(403, manage('create', {}, owner, { Origin: 'https://other.example' }));
      const created = await manage('create', {
        display_name: 'Test Gateway',
        location: 'Utility room',
      });
      assert.equal(created.status, 201, JSON.stringify({ error: created.value.error }));
      bearer = created.value.credential;
      assert.match(bearer, /^[A-Za-z0-9_-]{43}$/);
      assert.deepEqual(created.value.gateway_credentials, {
        schema: 1,
        endpoint: 'https://iot.example.com/api/iot-gateway',
        gateway_id: gatewayId,
        bearer,
      });
      assert.equal((await manage('credential', {}, stranger)).status, 404);
      const got = await manage('credential');
      assert.deepEqual(got.value.gateway_credentials, created.value.gateway_credentials);
      assert.equal(got.value.credential, undefined);
      const stored = await db.query(
        'SELECT token_hash,token_sealed FROM meter_app.iot_gateways WHERE gateway_id=$1',
        [gatewayId],
      );
      assert.equal(stored.rows[0].token_hash, tokenHash(bearer));
      assert.notEqual(stored.rows[0].token_sealed, bearer);
      assert.equal((await card(deviceBody(gatewayId))).status, 409);
      const device = await card(deviceBody(id));
      assert.equal(device.status, 201);
      assert.equal(device.value.device.location, 'Pump room');
      deviceKey = device.value.credential;
      assert.equal((await card(deviceBody(foreignId), stranger)).status, 201);
      assert.equal((await manage('create', { gateway_id: id })).status, 409);
      secondBearer = (await manage('create', { gateway_id: secondId })).value.credential;
      const updated = await manage('update', { location: 'Workshop' });
      assert.equal(updated.value.gateway.location, 'Workshop');
      assert.equal(updated.value.gateway.display_name, 'Test Gateway');
      const moved = await card({ action: 'update', device_id: id, location: '' });
      assert.equal(moved.value.device.location, '');
      assert.equal(moved.value.device.display_name, 'Test card');
    });

    await t.test(
      'gateway auth, sync bounds, bind conflicts and restricted LoRa download',
      async () => {
        assert.equal((await forward(sync, 'x'.repeat(43))).value.error, 'GATEWAY_UNAUTHORIZED');
        await assertStatus(415, forward(sync, bearer, gatewayId, { 'Content-Type': 'text/plain' }));
        await assertStatus(413, forward({ action: 'sync', firmware: 'x'.repeat(16400) }, bearer));
        assert.equal((await forward({ ...sync, nodes: [{}] }, bearer)).status, 400);
        const first = await forward(sync, bearer);
        assert.equal(first.status, 200);
        assert.equal(first.value.poll_interval_s, 60);
        assert.deepEqual(
          first.value.candidates.map((item) => item.device_id),
          [id],
        );
        const loraFile = 'test-only,LoRa file contents\r\n';
        const pair = { action: 'bind', lora_node_id: 2, device_id: id, lora_credential: loraFile };
        assert.equal((await forward({ ...pair, lora_node_id: 1 }, bearer)).status, 400);
        assert.equal((await forward({ ...pair, device_id: foreignId }, bearer)).status, 403);
        assert.equal((await forward({ ...pair, device_id: 'missing' }, bearer)).status, 404);
        const bound = await forward(pair, bearer);
        assert.equal(bound.status, 201);
        assert.deepEqual(bound.value.binding, {
          gateway_id: gatewayId,
          lora_node_id: 2,
          device_id: id,
        });
        assert.equal((await forward(pair, bearer)).value.error, 'NODE_TAKEN');
        assert.equal((await forward(pair, secondBearer, secondId)).value.error, 'DEVICE_BOUND');
        assert.notEqual(
          (
            await dbRow(
              'SELECT lora_credential FROM meter_app.iot_gateway_bindings WHERE device_id=$1',
              [id],
            )
          ).lora_credential,
          loraFile,
        );
        const download = { action: 'lora_credential', device_id: id };
        assert.deepEqual((await card(download)).value, { lora_credential: loraFile });
        assert.equal((await card(download, viewer)).status, 403);
        assert.equal((await card(download, stranger)).status, 404);
        const node = {
          lora_node_id: 2,
          seen_age_s: 4,
          rssi: -90,
          snr: 6.5,
          status_flags: 0,
          device_fingerprint: '01234567',
        };
        const report = await forward({ ...sync, nodes: [node] }, bearer);
        assert.deepEqual(report.value.candidates, []);
        assert.match(report.value.bindings[0].device_fingerprint, /^[0-9a-f]{8}$/);
        const shared = (await call('/api/iot-readings?status_only=1', { actor: viewer })).value;
        const shown = shared.gateways.find((item) => item.gateway_id === gatewayId);
        assert.equal(shown.nodes[0].rssi, -90);
        assert.equal(shown.nodes[0].snr, 6.5);
        assert.equal(gotAge(shown.last_seen_at, shown.nodes[0].seen_at), 4000);
        assert.equal(shown.nodes[0].reported_fingerprint, node.device_fingerprint);
        assert.equal(shown.nodes[0].lora_credential, undefined);
        assert.equal(shown.token_hash, undefined);

        // Contact through the Gateway: only for the right card, an active Gateway and a fresh sync.
        const seen = async (status, message) => {
          const { devices } = (await call('/api/iot-readings?status_only=1', { actor: viewer }))
            .value;
          const device = devices.find((item) => item.device_id === id);
          assert.equal(device.connection_status, status, message);
          assert.equal(device.reported_fingerprint, undefined);
          assert.equal(device.last_received_at, null, 'contact is not a reading');
          return device.gateway_contact_at;
        };
        assert.equal(await seen('unknown', 'fingerprint of another card'), null);
        node.device_fingerprint = report.value.bindings[0].device_fingerprint;
        const heard = (nodes) => forward({ ...sync, nodes }, bearer);
        assert.equal((await heard([{ ...node, device_fingerprint: null }])).status, 200);
        assert.equal(await seen('unknown', 'fingerprint not reported'), null);
        assert.equal((await heard([node])).status, 200);
        assert.ok(await seen('gateway'));
        assert.equal((await heard([{ ...node, seen_age_s: 181 }])).status, 200);
        assert.ok(await seen('unknown', 'the Gateway syncs but has not heard the node'));
        assert.equal((await heard([{ ...node, seen_age_s: 0xffffffff }])).status, 200);
        await seen('unknown', 'largest age');
        assert.equal((await heard([node])).status, 200);
        const gatewayState = (change) =>
          db.query(`UPDATE meter_app.iot_gateways SET ${change} WHERE gateway_id=$1`, [gatewayId]);
        await gatewayState('active=false');
        assert.equal(await seen('unknown', 'disabled Gateway'), null);
        await gatewayState('active=true,last_seen_at=NULL');
        assert.equal(await seen('unknown', 'replaced Gateway key'), null);
        assert.equal((await heard([])).status, 200);
        await db.query(
          `UPDATE meter_app.iot_gateway_bindings SET seen_at=seen_at-interval '3 minutes'
           WHERE gateway_id=$1`,
          [gatewayId],
        );
        assert.ok(await seen('unknown', 'no fresh report of this node'));
        assert.equal((await heard([node])).status, 200);
        // Read now needs a heartbeat of the node itself, which a Gateway does not forward.
        assert.equal(
          (await call('/api/iot-refresh', { actor: owner, body: { device_id: id } })).status,
          409,
        );
      },
    );

    await t.test(
      'event dedup, transport receipt times, rate limits, unbind and archive lifecycle',
      async () => {
        const event = {
          schema_version: 1,
          event_id: 'shared-event',
          device_id: id,
          meter_id: 'test-meter',
          meter_profile: 'schneider-pm5560',
          event_type: 'telemetry',
          captured_at: '2026-11-02T01:00:00Z',
          quality: 'valid',
          readings: { active_energy_kwh: '123' },
        };
        const wifi = () =>
          call('/api/iot-ingest', {
            body: event,
            headers: { 'X-Device-Id': id, Authorization: 'Bearer ' + deviceKey },
          });
        const lora = (payload = event, node = 2) =>
          forward({ action: 'ingest', lora_node_id: node, event: payload }, bearer);
        assert.equal((await lora(event, 3)).status, 403);
        assert.equal((await lora({ ...event, meter_id: 'wrong-meter' })).status, 403);
        const direct = await wifi();
        assert.equal(direct.status, 201, JSON.stringify(direct.value));
        const duplicate = await lora();
        assert.equal(duplicate.status, 200);
        assert.deepEqual(duplicate.value, { event_id: event.event_id, duplicate: true });
        await assertStatus(409, lora({ ...event, readings: { active_energy_kwh: '124' } }));
        assert.equal(
          (
            await dbRow(
              'SELECT count(*)::int AS n FROM meter_app.iot_readings WHERE device_id=$1 AND event_id=$2',
              [id, event.event_id],
            )
          ).n,
          1,
        );
        const snapshot = () =>
          db
            .query(
              'SELECT last_transport,last_gateway_id,last_wifi_at,last_lora_at FROM meter_app.iot_devices WHERE device_id=$1',
              [id],
            )
            .then((result) => result.rows[0]);
        const state = await snapshot();
        assert.equal(state.last_transport, 'lora');
        assert.equal(state.last_gateway_id, gatewayId);
        assert.ok(state.last_wifi_at instanceof Date && state.last_lora_at instanceof Date);
        assert.equal((await wifi()).status, 200);
        assert.equal((await snapshot()).last_transport, 'wifi');
        assert.equal((await lora({ ...event, event_id: 'lora-first' })).status, 201);
        const projected = (
          await call('/api/iot-readings?status_only=1', { actor: owner })
        ).value.devices.find((item) => item.device_id === id);
        assert.equal(projected.lora_node_id, 2);
        assert.equal(projected.gateway_display_name, 'Test Gateway');

        await db.query(
          'UPDATE meter_app.iot_gateways SET hits=599,window_start=now() WHERE gateway_id=$1',
          [gatewayId],
        );
        assert.equal((await forward(sync, bearer)).status, 200);
        assert.equal((await forward(sync, bearer)).status, 429);
        assert.equal((await forward(sync, secondBearer, secondId)).status, 200);
        await db.query(
          "UPDATE meter_app.iot_gateways SET window_start=now()-interval '1 minute' WHERE gateway_id=$1",
          [gatewayId],
        );
        const unbound = async () =>
          (
            await dbRow(
              "SELECT count(*)::int AS n FROM meter_app.audit_events WHERE actor_id=$1 AND action='iot.gateway.unbind'",
              [owner.id],
            )
          ).n;
        const recorded = await unbound();
        assert.deepEqual(await forward({ action: 'unbind', lora_node_id: 99 }, bearer), {
          status: 200,
          value: {},
          cookie: undefined,
        });
        assert.equal((await manage('unbind', { lora_node_id: 99 })).status, 200);
        assert.equal(await unbound(), recorded, 'nothing was bound, so nothing is recorded');
        assert.equal((await forward({ action: 'unbind', lora_node_id: 2 }, bearer)).status, 200);
        assert.equal(await unbound(), recorded + 1);
        assert.equal((await lora()).status, 403);
        assert.equal((await card({ action: 'lora_credential', device_id: id })).status, 409);
        await assertStatus(
          201,
          forward(
            { action: 'bind', lora_node_id: 2, device_id: id, lora_credential: 'fixture' },
            bearer,
          ),
        );
        assert.equal((await manage('unbind', { lora_node_id: 2 })).status, 200);
        assert.equal((await lora()).status, 403);
        assert.equal((await manage('revoke')).status, 200);
        assert.equal((await forward(sync, bearer)).status, 401);
        assert.equal((await manage('credential')).status, 409);
        const rotated = await manage('rotate');
        assert.equal(rotated.status, 200);
        assert.notEqual(rotated.value.credential, bearer);
        assert.equal((await forward(sync, bearer)).status, 401);
        bearer = rotated.value.credential;
        assert.equal((await forward(sync, bearer)).status, 200);
        assert.equal((await manage('delete')).status, 200);
        assert.equal((await forward(sync, bearer)).status, 401);
        assert.equal((await manage('restore')).value.gateway.active, false);
        assert.equal((await forward(sync, bearer)).status, 401);
        await db.query('UPDATE meter_app.rate_limits SET hits=40 WHERE key_hash=$1', [
          rateKey('admin:' + owner.id, env),
        ]);
        assert.equal((await manage('rotate')).status, 429);
      },
    );
  } finally {
    delete env.IOT_GATEWAY_ENABLED;
    await db.query('DELETE FROM meter_app.iot_readings WHERE device_id=$1', [id]);
    await db.query('DELETE FROM meter_app.iot_devices WHERE device_id=ANY($1::text[])', [
      [id, foreignId],
    ]);
    await db.query('DELETE FROM meter_app.iot_gateways WHERE gateway_id=ANY($1::text[])', [
      [gatewayId, secondId],
    ]);
  }
});
function gotAge(now, then) {
  return Date.parse(now) - Date.parse(then);
}
