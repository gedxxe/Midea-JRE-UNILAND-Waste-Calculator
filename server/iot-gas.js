import { endpoint, appOrigin, checkOrigin, readBody, send, fail } from './http.js';
import { getPool, transaction } from './db.js';
import { requireUser, limit, lockUser } from './auth.js';
import { validDate } from '../numbers.js';
import {
  IOT_GAS_HOUR_MS,
  IOT_GAS_LIVE_SECONDS,
  IOT_GAS_PROFILES,
  IOT_GAS_ROLLOVER_NM3,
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
     WHERE meter_app.iot_gas_live.captured_at<=EXCLUDED.captured_at`,
    [payload.device_id, payload.captured_at, payload.readings, payload.alarms || []],
  );
}

const gasSource = `FROM meter_app.iot_devices d WHERE ${visibleIotSource}
  AND d.device_id=$3 AND d.meter_profile=ANY($4::text[]) AND to_jsonb(d)->>'archived_at' IS NULL`;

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
    if (!(await iotGasReady(db))) fail(503, 'IOT_GAS_NOT_READY');
    const params = new URL(req.url, origin).searchParams;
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
      const configuredModulus = env.IOT_GAS_ROLLOVER_NM3;
      const modulus = /^(?=.*[1-9])\d+(?:\.\d{1,6})?$/.test(configuredModulus || '')
        ? configuredModulus
        : IOT_GAS_ROLLOVER_NM3;
      return send(res, 200, {
        start: new Date(start),
        consumption_nm3: iotGasHourlyConsumption(result.rows[0].checkpoints, start, modulus),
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
