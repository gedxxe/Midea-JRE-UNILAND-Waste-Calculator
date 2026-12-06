import { endpoint, appOrigin, checkOrigin, readBody, send, fail } from './http.js';
import { getPool, transaction } from './db.js';
import { requireUser, limit, lockUser } from './auth.js';
import { validDate } from '../numbers.js';
import {
  IOT_GAS_HOUR_MS,
  IOT_GAS_LIVE_SECONDS,
  IOT_GAS_PROFILES,
  IOT_GAS_ROLLOVER_NM3,
  IOT_GAS_TREND_MAX_AGE_SECONDS,
  IOT_GAS_TREND_RETENTION_DAYS,
  IOT_GAS_TREND_SECONDS,
  IOT_GAS_WATCH_REQUESTS_PER_WINDOW,
  IOT_GAS_WATCH_SECONDS,
  iotGasHourlyConsumption,
  iotIdentifier,
} from '../iot-contract.js';

export const gasEnabled = (env) => env.IOT_GAS_ENABLED === '1';
// Operators see their own legacy sources and the non-archived active-admin fleet.
export const visibleIotSource = `(d.owner_id=$1 OR ($2::boolean AND EXISTS (
  SELECT 1 FROM meter_app.users owner WHERE owner.id=d.owner_id AND owner.active AND owner.role='admin'
)))`;

export async function iotGasReady(db) {
  return (
    await db.query(`SELECT COALESCE(
      has_table_privilege(to_regclass('meter_app.iot_gas_live'),'SELECT') AND
      has_table_privilege(to_regclass('meter_app.iot_gas_live'),'INSERT') AND
      has_column_privilege(to_regclass('meter_app.iot_gas_live'),'captured_at','UPDATE') AND
      has_column_privilege(to_regclass('meter_app.iot_gas_live'),'received_at','UPDATE') AND
      has_column_privilege(to_regclass('meter_app.iot_gas_live'),'readings','UPDATE') AND
      has_column_privilege(to_regclass('meter_app.iot_gas_live'),'alarms','UPDATE') AND
      has_table_privilege(to_regclass('meter_app.iot_gas_watch'),'SELECT') AND
      has_table_privilege(to_regclass('meter_app.iot_gas_watch'),'INSERT') AND
      has_column_privilege(to_regclass('meter_app.iot_gas_watch'),'live_until','UPDATE'),
      false) AS ready`)
  ).rows[0].ready;
}

export async function iotGasTrendReady(db) {
  return (
    await db.query(`SELECT COALESCE(
      has_table_privilege(to_regclass('meter_app.iot_gas_trend'),'SELECT') AND
      has_table_privilege(to_regclass('meter_app.iot_gas_trend'),'INSERT') AND
      has_table_privilege(to_regclass('meter_app.iot_gas_trend'),'DELETE'),
      false) AS ready`)
  ).rows[0].ready;
}

// The caller holds the device row lock for the whole ingest transaction.
export async function recordIotGasTrend(db, payload, hash) {
  if (!(await iotGasTrendReady(db))) return { status: 503, error: 'IOT_GAS_TREND_NOT_READY' };
  const [deviceId, eventId] = [payload.device_id, payload.event_id];
  const { expired } = (
    await db.query(
      "SELECT $1::timestamptz < clock_timestamp() - $2::int * interval '1 second' AS expired",
      [payload.captured_at, IOT_GAS_TREND_MAX_AGE_SECONDS],
    )
  ).rows[0];
  if (expired) return { status: 409, error: 'TREND_EXPIRED' };
  const previous = (
    await db.query(
      'SELECT payload_hash FROM meter_app.iot_gas_trend WHERE device_id=$1 AND event_id=$2',
      [deviceId, eventId],
    )
  ).rows[0];
  if (previous) {
    if (previous.payload_hash !== hash) return { status: 409, error: 'EVENT_CONFLICT' };
    return { status: 200, event_id: eventId, duplicate: true };
  }
  await db.query(
    `INSERT INTO meter_app.iot_gas_trend(device_id,event_id,scheduled_at,captured_at,readings,payload_hash)
     VALUES($1,$2,$3,$4,$5,$6)`,
    [deviceId, eventId, payload.scheduled_at, payload.captured_at, payload.readings, hash],
  );
  await db.query(
    `DELETE FROM meter_app.iot_gas_trend
     WHERE device_id=$1 AND scheduled_at < clock_timestamp() - $2::int * interval '1 day'`,
    [deviceId, IOT_GAS_TREND_RETENTION_DAYS],
  );
  return { status: 201, event_id: eventId, duplicate: false };
}

export async function iotGasDeadline(db, id) {
  const row = (
    await db.query(
      `SELECT floor(extract(epoch FROM live_until)) AS deadline
       FROM meter_app.iot_gas_watch WHERE device_id=$1 AND live_until>clock_timestamp()`,
      [id],
    )
  ).rows[0];
  return row ? Number(row.deadline) : 0;
}

export async function saveIotGasLive(db, payload) {
  await db.query(
    `INSERT INTO meter_app.iot_gas_live(device_id,captured_at,readings,alarms)
     VALUES($1,$2,$3,$4)
     ON CONFLICT(device_id) DO UPDATE SET captured_at=EXCLUDED.captured_at,
       received_at=EXCLUDED.received_at,readings=EXCLUDED.readings,alarms=EXCLUDED.alarms
     WHERE meter_app.iot_gas_live.captured_at<=EXCLUDED.captured_at
       OR meter_app.iot_gas_live.received_at<clock_timestamp()-interval '11 seconds'`,
    [payload.device_id, payload.captured_at, payload.readings, payload.alarms || []],
  );
}

const gasSource = `FROM meter_app.iot_devices d WHERE ${visibleIotSource}
  AND d.device_id=$3 AND d.meter_profile=ANY($4::text[]) AND to_jsonb(d)->>'archived_at' IS NULL`;

const gasRollover = (env) =>
  /^(?=.*[1-9])\d+(?:\.\d{1,6})?$/.test(env.IOT_GAS_ROLLOVER_NM3 || '')
    ? env.IOT_GAS_ROLLOVER_NM3
    : IOT_GAS_ROLLOVER_NM3;

async function readGasHours(db, scope, hours, env) {
  const serverTime = (await db.query('SELECT clock_timestamp() AS time')).rows[0].time;
  const end = Math.floor(+serverTime / IOT_GAS_HOUR_MS) * IOT_GAS_HOUR_MS;
  const start = end - hours * IOT_GAS_HOUR_MS;
  const result = await db.query(
    `SELECT ARRAY(
       SELECT jsonb_build_object('hour',r.payload->>'scheduled_at',
                                 'standard_volume_nm3',r.payload->'readings'->>'standard_volume_nm3')
       FROM meter_app.iot_readings r
       WHERE r.device_id=d.device_id AND r.event_type='checkpoint'
       AND r.payload->'readings' ? 'standard_volume_nm3'
       AND r.captured_at >= $5 AND r.captured_at <= $6::timestamptz+interval '5 seconds'
       AND (r.payload->>'scheduled_at')::timestamptz BETWEEN $5 AND $6
       ORDER BY r.captured_at LIMIT $7
     ) AS checkpoints ${gasSource}`,
    [...scope, new Date(start), new Date(end), hours + 1],
  );
  if (!result.rowCount) fail(404, 'NOT_FOUND');
  const { checkpoints } = result.rows[0];
  return {
    start: new Date(start),
    hours,
    consumption_nm3: iotGasHourlyConsumption(checkpoints, start, gasRollover(env), {
      hours,
      asText: true,
    }),
    checkpoints,
  };
}

async function readGasTrend(db, scope, hours) {
  const interval_seconds = IOT_GAS_TREND_SECONDS;
  if (!(await iotGasTrendReady(db))) {
    const result = await db.query(`SELECT 1 ${gasSource}`, scope);
    if (!result.rowCount) fail(404, 'NOT_FOUND');
    return { ready: false, interval_seconds, points: [] };
  }
  const { time: end } = (await db.query('SELECT clock_timestamp() AS time')).rows[0];
  const start = new Date(+end - hours * IOT_GAS_HOUR_MS);
  const result = await db.query(
    `SELECT ARRAY(
       SELECT jsonb_strip_nulls(jsonb_build_object(
         'at',t.scheduled_at,
         'standard_flow_nm3h',t.readings->>'standard_flow_nm3h',
         'actual_flow_m3h',t.readings->>'actual_flow_m3h',
         'pressure_kpa',t.readings->>'pressure_kpa',
         'temperature_c',t.readings->>'temperature_c'))
       FROM meter_app.iot_gas_trend t
       WHERE t.device_id=d.device_id AND t.scheduled_at >= $5 AND t.scheduled_at < $6
       ORDER BY t.scheduled_at LIMIT $7
     ) AS points ${gasSource}`,
    [...scope, start, end, (hours * IOT_GAS_HOUR_MS) / (interval_seconds * 1000)],
  );
  if (!result.rowCount) fail(404, 'NOT_FOUND');
  const points = result.rows[0].points.map((point) => ({ ...point, at: new Date(point.at) }));
  return { ready: true, interval_seconds, start, end, points };
}

export function iotWatchHandler(database = getPool, env = process.env) {
  return endpoint(async (req, res) => {
    if (!['GET', 'POST'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST');
      fail(405, 'METHOD_NOT_ALLOWED');
    }
    if (env.IOT_ENABLED !== '1' || !gasEnabled(env)) fail(404, 'NOT_FOUND');
    if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32) fail(503, 'NOT_CONFIGURED');
    const origin = appOrigin(env);
    if (req.method === 'POST') checkOrigin(req, origin);
    else if (
      (req.headers.origin && req.headers.origin !== origin) ||
      req.headers['sec-fetch-site'] === 'cross-site'
    )
      fail(403, 'ORIGIN_REJECTED');
    const db = database();
    const user = await requireUser(db, req, origin);
    await limit(db, 'iot:gas:' + user.id, IOT_GAS_WATCH_REQUESTS_PER_WINDOW, env);
    const params = new URL(req.url, origin).searchParams;
    const historyRange = req.method === 'GET' && (params.has('hours') || params.has('trend'));
    if (!historyRange && !(await iotGasReady(db))) fail(503, 'IOT_GAS_NOT_READY');
    const scope = (actor, id) => [actor.id, actor.role === 'operator', id, IOT_GAS_PROFILES];
    if (req.method === 'POST') {
      const body = await readBody(req, 512);
      if ([...params].length || Object.keys(body).length !== 1 || !iotIdentifier(body.device_id))
        fail(400, 'INVALID_INPUT');
      const renewal = await transaction(db, async (client) => {
        const actor = await lockUser(client, user);
        const result = await client.query(
          `INSERT INTO meter_app.iot_gas_watch(device_id,live_until)
           SELECT d.device_id,clock_timestamp()+$5::int*interval '1 second' ${gasSource} AND d.active
           FOR SHARE OF d
           ON CONFLICT(device_id) DO UPDATE SET live_until=
             greatest(meter_app.iot_gas_watch.live_until,EXCLUDED.live_until)
           RETURNING floor(extract(epoch FROM live_until)) AS deadline`,
          [...scope(actor, body.device_id), IOT_GAS_WATCH_SECONDS],
        );
        if (!result.rowCount) fail(404, 'NOT_FOUND');
        return Number(result.rows[0].deadline);
      });
      return send(res, 200, {
        live_until_utc: renewal,
        live_interval_seconds: IOT_GAS_LIVE_SECONDS,
      });
    }
    const id = params.get('device_id');
    if (historyRange) {
      const hours = params.get('hours');
      const trend = params.get('trend');
      if (
        !iotIdentifier(id) ||
        [...params].length !== 2 ||
        (hours !== null && !['24', '168', '336'].includes(hours)) ||
        (trend !== null && !['6', '24', '168', '336'].includes(trend))
      )
        fail(400, 'INVALID_INPUT');
      return send(
        res,
        200,
        hours === null
          ? await readGasTrend(db, scope(user, id), Number(trend))
          : await readGasHours(db, scope(user, id), Number(hours), env),
      );
    }
    const day = params.get('day');
    const previous = params.get('previous');
    if (
      !iotIdentifier(id) ||
      (day !== null && !validDate(day)) ||
      (previous !== null && (previous !== '1' || day !== null)) ||
      [...params].length !== (day !== null || previous !== null ? 2 : 1)
    )
      fail(400, 'INVALID_INPUT');
    if (day !== null || previous !== null) {
      const serverTime = (await db.query('SELECT clock_timestamp() AS time')).rows[0].time;
      const start = day
        ? Date.parse(day + 'T00:00:00+07:00')
        : (Math.floor(+serverTime / IOT_GAS_HOUR_MS) - 24) * IOT_GAS_HOUR_MS;
      const result = await db.query(
        `SELECT ARRAY(
           SELECT jsonb_build_object('hour',r.payload->>'scheduled_at',
                                     'standard_volume_nm3',r.payload->'readings'->>'standard_volume_nm3')
           FROM meter_app.iot_readings r
           WHERE r.device_id=d.device_id AND r.event_type='checkpoint'
           AND r.payload->'readings' ? 'standard_volume_nm3'
           AND r.captured_at >= $5 AND r.captured_at <= $6::timestamptz+interval '5 seconds'
           ORDER BY r.captured_at LIMIT 25
         ) AS checkpoints ${gasSource}`,
        [...scope(user, id), new Date(start), new Date(start + 24 * IOT_GAS_HOUR_MS)],
      );
      if (!result.rowCount) fail(404, 'NOT_FOUND');
      return send(res, 200, {
        start: new Date(start),
        consumption_nm3: iotGasHourlyConsumption(
          result.rows[0].checkpoints,
          start,
          gasRollover(env),
        ),
      });
    }
    const result = await db.query(
      `SELECT (SELECT to_jsonb(l)-'device_id' FROM meter_app.iot_gas_live l
               WHERE l.device_id=d.device_id) AS latest,d.last_received_at AS contact_at,
              clock_timestamp() AS server_time
       ${gasSource} AND d.active`,
      scope(user, id),
    );
    if (!result.rowCount) fail(404, 'NOT_FOUND');
    send(res, 200, { ...result.rows[0], live_interval_seconds: IOT_GAS_LIVE_SECONDS });
  });
}
