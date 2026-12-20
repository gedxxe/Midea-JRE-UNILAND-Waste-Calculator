import { createHash } from 'node:crypto';
import { endpoint, appOrigin, checkOrigin, readBody, send, fail, HttpError } from './http.js';
import { getPool, transaction } from './db.js';
import { requireUser, limit, lockUser, audit, clientAddress } from './auth.js';
import { tokenHash, secretToken, verifyPassword } from './password.js';
import {
  gatewayEnabled,
  gatewayReady,
  listGateways,
  publicDeviceTransport,
  readLoraCredential,
  transportFields,
  transportJoins,
} from './iot-gateway-data.js';
import { sealIotCredential, openIotCredential } from './iot-credential.js';
import {
  gasEnabled,
  iotGasReady,
  iotGasTrendReady,
  iotGasDeadline,
  saveIotGasLive,
  recordIotGasTrend,
  visibleIotSource,
} from './iot-gas.js';
import {
  validateIotEvent,
  IOT_MAX_FUTURE_MS,
  validateIotGasEvent,
  validateIotHeartbeat,
  iotIdentifier,
  validIotName,
  iotCloudEndpoint,
  iotPresence,
  IOT_HEARTBEAT_INTERVAL_SECONDS,
  IOT_PRESENCE_TIMEOUT_SECONDS,
  IOT_TELEMETRY_INTERVAL_SECONDS,
  IOT_MANUAL_COOLDOWN_SECONDS,
  IOT_MANUAL_TIMEOUT_SECONDS,
  IOT_GAS_PROFILES,
  IOT_GAS_HEARTBEAT_SECONDS,
  IOT_GAS_LIVE_SECONDS,
  isIotGasProfile,
} from '../iot-contract.js';

// Staged rollout: old databases and production remain usable until migration 010
// is explicitly applied and the optional cloud command channel is enabled.
const manualEnabled = (env) => env.IOT_MANUAL_REFRESH_ENABLED === '1';
async function cardManagementReady(db) {
  return (
    await db.query(`SELECT count(*)=2 AND bool_and(has_column_privilege(current_user,'meter_app.iot_devices',attname,'UPDATE')) AS ready
    FROM pg_attribute WHERE attrelid='meter_app.iot_devices'::regclass
    AND attname IN ('display_name','archived_at') AND attnum>0 AND NOT attisdropped`)
  ).rows[0].ready;
}
// Migration 016 adds the owner-checked purge function. Without it, permanent deletion is
// unavailable and the archive (Remove) path keeps working.
async function purgeReady(db) {
  return (
    await db.query(`SELECT to_regprocedure('meter_app.iot_purge_device(text,uuid)') IS NOT NULL
      AND has_function_privilege(current_user,'meter_app.iot_purge_device(text,uuid)','EXECUTE') AS ready`)
  ).rows[0].ready;
}
// Migration 017 stores each new key sealed, so its firmware header can be downloaded again.
// Without it, create and Replace key keep working and the header is shown once, as before.
async function credentialStoreReady(db) {
  return (
    await db.query(`SELECT count(*)=1 AND bool_and(has_column_privilege(current_user,'meter_app.iot_devices',attname,'UPDATE')) AS ready
    FROM pg_attribute WHERE attrelid='meter_app.iot_devices'::regclass
    AND attname='token_sealed' AND attnum>0 AND NOT attisdropped`)
  ).rows[0].ready;
}
const PURGE_MAX_FAILURES = 5;
// Permanent deletion asks for the admin's current password. Only failed attempts consume
// the budget; the counter and audit commit even when the password is rejected.
async function verifyPurgePassword(client, user, password, ip, env) {
  const {
    rows: [current],
  } = await client.query(
    'SELECT password_hash, auth_version FROM meter_app.users WHERE id=$1 FOR SHARE',
    [user.id],
  );
  if (!current || current.auth_version !== user.auth_version) fail(401, 'LOGIN_REQUIRED');
  await client.query('SAVEPOINT iot_purge_step_up');
  let locked = false;
  try {
    await limit(client, 'iot:purge:user:' + user.id, PURGE_MAX_FAILURES, env);
    await limit(client, 'iot:purge:ip:' + ip, PURGE_MAX_FAILURES, env);
  } catch (error) {
    if (!(error instanceof HttpError) || error.code !== 'RATE_LIMITED') throw error;
    locked = true;
  }
  const valid =
    !locked &&
    typeof password === 'string' &&
    password.length > 0 &&
    password.length <= 512 &&
    (await verifyPassword(current.password_hash, password));
  if (locked || valid) await client.query('ROLLBACK TO SAVEPOINT iot_purge_step_up');
  await client.query('RELEASE SAVEPOINT iot_purge_step_up');
  await audit(
    client,
    user.id,
    valid ? 'iot.device.purge_step_up_ok' : 'iot.device.purge_step_up_failed',
    user.id,
  );
  if (locked) return new HttpError(429, 'IOT_PURGE_LOCKED');
  if (!valid) return new HttpError(401, 'IOT_PURGE_PASSWORD_FAILED');
  return null;
}
const publicDevice = `device_id,plant,meter_id,meter_profile,active,
  to_jsonb(iot_devices)->>'display_name' AS display_name,
  to_jsonb(iot_devices)->>'archived_at' AS archived_at`;
export function iotProvisioningEndpoint(env) {
  return iotCloudEndpoint(env.IOT_PUBLIC_ORIGIN || env.APP_ORIGIN, {
    allowPrivate: Boolean(env.IOT_PUBLIC_ORIGIN),
  });
}
const connection = (env) => ({
  schema_version: 1,
  endpoint: iotProvisioningEndpoint(env),
  telemetry_interval_seconds: IOT_TELEMETRY_INTERVAL_SECONDS,
  manual_cooldown_seconds: IOT_MANUAL_COOLDOWN_SECONDS,
  manual_refresh_enabled: manualEnabled(env),
  heartbeat_interval_seconds: IOT_HEARTBEAT_INTERVAL_SECONDS,
  presence_timeout_seconds: IOT_PRESENCE_TIMEOUT_SECONDS,
});

export function iotIngestHandler(database = getPool, env = process.env) {
  return endpoint(async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      fail(405, 'METHOD_NOT_ALLOWED');
    }
    if (env.IOT_ENABLED !== '1') fail(503, 'IOT_NOT_CONFIGURED');
    // Device credentials are separate from browser cookies. No URL keys or CORS bypass.
    const id = req.headers['x-device-id'],
      auth = req.headers.authorization;
    if (!iotIdentifier(id) || typeof auth !== 'string' || !/^Bearer [A-Za-z0-9_-]{43}$/.test(auth))
      fail(401, 'DEVICE_UNAUTHORIZED');
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || ''))
      fail(415, 'INVALID_CONTENT_TYPE');
    const db = database();
    const result = await transaction(db, async (client) => {
      const device = (
        await client.query(
          `SELECT d.* FROM meter_app.iot_devices d JOIN meter_app.users u ON u.id=d.owner_id WHERE device_id=$1 AND token_hash=$2 AND d.active AND u.active FOR UPDATE OF d FOR SHARE OF u`,
          [id, tokenHash(auth.slice(7))],
        )
      ).rows[0];
      if (!device) fail(401, 'DEVICE_UNAUTHORIZED');
      // Commit the budget independently of input validation by returning rejections.
      const budget = (
        await client.query(
          `UPDATE meter_app.iot_devices SET hits=CASE WHEN window_start<=now()-interval '1 minute' THEN 1 ELSE hits+1 END, window_start=CASE WHEN window_start<=now()-interval '1 minute' THEN now() ELSE window_start END WHERE device_id=$1 RETURNING hits`,
          [id],
        )
      ).rows[0];
      if (budget.hits > 120) return { status: 429, error: 'RATE_LIMITED' };
      if (isIotGasProfile(device.meter_profile) && !gasEnabled(env))
        return { status: 503, error: 'IOT_GAS_NOT_READY' };
      let value;
      try {
        value = await readBody(req, 16384);
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        return { status: error.status, error: error.code };
      }
      return acceptIotEvent(client, device, value, env, {
        wifiTracking: await gatewayReady(client, env),
      });
    });
    if (result.status === 429) res.setHeader('Retry-After', '60');
    const { status, ...body } = result;
    send(res, status, body);
  });
}
// Both transports hold the same device row lock, so retries share validation and deduplication.
export async function acceptIotEvent(client, device, value, env, { gatewayId, wifiTracking } = {}) {
  const id = device.device_id;
  const gas = isIotGasProfile(device.meter_profile);
  if (gas && !gasEnabled(env)) return { status: 503, error: 'IOT_GAS_NOT_READY' };
  const now = Date.now();
  // Validate all fields before classifying a Gateway event as early.
  const validationTime = gatewayId ? Infinity : now;
  let payload;
  try {
    payload =
      value?.event_type === 'heartbeat'
        ? validateIotHeartbeat(value)
        : gas
          ? validateIotGasEvent(value, validationTime)
          : validateIotEvent(value, validationTime);
  } catch (error) {
    return {
      status: error instanceof HttpError ? error.status : 400,
      error: error instanceof HttpError ? error.code : 'INVALID_IOT_EVENT',
    };
  }
  if (
    payload.device_id !== id ||
    payload.meter_id !== device.meter_id ||
    payload.meter_profile !== device.meter_profile
  )
    return { status: 403, error: 'DEVICE_BINDING_MISMATCH' };
  // Event validators require scheduled_at and started_at to precede captured_at.
  if (gatewayId && Date.parse(payload.captured_at) > now + IOT_MAX_FUTURE_MS)
    return { status: 425, error: 'IOT_EVENT_TOO_EARLY' };
  const transportUpdate = gatewayId
    ? ",last_transport='lora',last_gateway_id=$2,last_lora_at=statement_timestamp()"
    : wifiTracking
      ? ",last_transport='wifi',last_wifi_at=statement_timestamp()"
      : '';
  // Legacy Wi-Fi heartbeats return the transaction clock. The transport columns
  // independently use the write time after acquiring the device lock.
  const legacyHeartbeat = !gatewayId && payload.event_type === 'heartbeat';
  const receiptTime = transportUpdate && !legacyHeartbeat ? 'statement_timestamp()' : 'now()';
  const touch = async () =>
    (
      await client.query(
        'UPDATE meter_app.iot_devices SET last_received_at=' +
          receiptTime +
          transportUpdate +
          ' WHERE device_id=$1 RETURNING last_received_at',
        gatewayId ? [id, gatewayId] : [id],
      )
    ).rows[0].last_received_at;
  if (payload.event_type === 'trend') {
    const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const receipt = await recordIotGasTrend(client, payload, hash);
    if (receipt.status === 200 || receipt.status === 201) await touch();
    return receipt;
  }
  if (gas && !(await iotGasReady(client))) return { status: 503, error: 'IOT_GAS_NOT_READY' };
  if (gas && payload.event_type === 'heartbeat') {
    const deadline = await iotGasDeadline(client, id);
    return {
      status: 200,
      event_type: 'heartbeat',
      device_id: id,
      server_time: await touch(),
      heartbeat_interval_seconds: IOT_GAS_HEARTBEAT_SECONDS,
      ...(deadline
        ? { live_until_utc: deadline, live_interval_seconds: IOT_GAS_LIVE_SECONDS }
        : {}),
    };
  }
  if (gas && payload.event_type === 'live') {
    await saveIotGasLive(client, payload);
    await touch();
    return {
      status: 200,
      event_type: 'live',
      device_id: id,
      live_until_utc: await iotGasDeadline(client, id),
      live_interval_seconds: IOT_GAS_LIVE_SECONDS,
    };
  }
  if (payload.event_type === 'heartbeat') {
    const requested = manualEnabled(env)
      ? (
          await client.query(
            `SELECT floor(extract(epoch FROM requested_at))::bigint AS refresh_after_utc
             FROM meter_app.iot_refresh_requests
             WHERE device_id=$1 AND requested_at>clock_timestamp()-interval '120 seconds'
             AND (completed_at IS NULL OR completed_at<requested_at)`,
            [id],
          )
        ).rows[0]
      : null;
    return {
      status: 200,
      event_type: 'heartbeat',
      device_id: id,
      server_time: await touch(),
      heartbeat_interval_seconds: IOT_HEARTBEAT_INTERVAL_SECONDS,
      ...(requested ? { refresh_after_utc: Number(requested.refresh_after_utc) } : {}),
    };
  }
  const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const previous = (
    await client.query(
      'SELECT payload_hash FROM meter_app.iot_readings WHERE device_id=$1 AND event_id=$2',
      [id, payload.event_id],
    )
  ).rows[0];
  if (previous) {
    if (previous.payload_hash !== hash) return { status: 409, error: 'EVENT_CONFLICT' };
    await touch();
    return { status: 200, event_id: payload.event_id, duplicate: true };
  }
  await client.query(
    'INSERT INTO meter_app.iot_readings(device_id,event_id,captured_at,event_type,payload,payload_hash) VALUES($1,$2,$3,$4,$5,$6)',
    [id, payload.event_id, payload.captured_at, payload.event_type, payload, hash],
  );
  if (manualEnabled(env) && payload.event_type === 'telemetry')
    await client.query(
      `UPDATE meter_app.iot_refresh_requests SET completed_at=clock_timestamp()
       WHERE device_id=$1 AND requested_at<$2::timestamptz
       AND $2::timestamptz<=clock_timestamp()
       AND requested_at>clock_timestamp()-interval '120 seconds'
       AND (completed_at IS NULL OR completed_at<requested_at)`,
      [id, payload.captured_at],
    );
  await touch();
  return { status: 201, event_id: payload.event_id, duplicate: false };
}

export function iotReadingsHandler(database = getPool, env = process.env) {
  return endpoint(async (req, res) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      fail(405, 'METHOD_NOT_ALLOWED');
    }
    if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32) fail(503, 'NOT_CONFIGURED');
    const db = database(),
      user = await requireUser(db, req, appOrigin(env));
    await limit(db, 'reads:' + user.id, 600, env);
    if (env.IOT_ENABLED !== '1')
      return send(res, 200, { enabled: false, devices: [], readings: [] });
    const params = new URL(req.url, appOrigin(env)).searchParams;
    if (
      [...params.keys()].some(
        (k) => !['device_id', 'event_type', 'status_only', 'include_archived'].includes(k),
      )
    )
      fail(400, 'INVALID_INPUT');
    if (params.has('include_archived') && params.get('include_archived') !== '1')
      fail(400, 'INVALID_INPUT');
    const includeArchived = params.has('include_archived');
    if (includeArchived && user.role !== 'admin') fail(403, 'FORBIDDEN');
    if (params.has('status_only') && params.get('status_only') !== '1') fail(400, 'INVALID_INPUT');
    const statusOnly = params.get('status_only') === '1';
    // Operators can monitor the admin fleet, but never manage its sources or commands.
    // Keep legacy personal sources and all non-IoT account data owner-scoped.
    const gas = gasEnabled(env);
    const gateways = await gatewayReady(db, env);
    const id = params.get('device_id'),
      kind = params.get('event_type');
    if ((id && !iotIdentifier(id)) || (kind && !['telemetry', 'checkpoint'].includes(kind)))
      fail(400, 'INVALID_INPUT');
    const refreshFields = manualEnabled(env)
      ? `q.requested_at AS refresh_requested_at, q.completed_at AS refresh_completed_at,
         (q.requested_at>clock_timestamp()-interval '120 seconds' AND
          (q.completed_at IS NULL OR q.completed_at<q.requested_at)) AS refresh_pending`
      : `NULL::timestamptz AS refresh_requested_at,
         NULL::timestamptz AS refresh_completed_at,FALSE AS refresh_pending`;
    const refreshJoin = manualEnabled(env)
      ? 'LEFT JOIN meter_app.iot_refresh_requests q ON q.device_id=d.device_id'
      : '';
    const latestField = statusOnly
      ? ''
      : `CASE WHEN latest.event_id IS NULL THEN NULL ELSE jsonb_build_object('captured_at',latest.captured_at,'received_at',latest.received_at,'readings',latest.payload->'readings') END AS latest_reading,`;
    const latestJoin = statusOnly
      ? ''
      : `LEFT JOIN LATERAL (
           SELECT event_id,captured_at,received_at,payload FROM meter_app.iot_readings
           WHERE device_id=d.device_id ORDER BY captured_at DESC,received_at DESC,event_id DESC LIMIT 1
         ) latest ON true`;
    const devices = (
      await db.query(
        `SELECT d.device_id,d.plant,d.meter_id,d.meter_profile,d.active,d.last_received_at,
         to_jsonb(d)->>'display_name' AS display_name, to_jsonb(d)->>'archived_at' AS archived_at,
         CASE WHEN d.owner_id=$1 THEN to_jsonb(d)->>'token_sealed' IS NOT NULL END AS credential_stored,
         ${gateways ? transportFields + ',' : ''}
         ${latestField}
         ${refreshFields}
         FROM meter_app.iot_devices d
         ${gateways ? transportJoins : ''}
         ${refreshJoin}
         ${latestJoin} WHERE ${visibleIotSource} AND ($3::boolean OR to_jsonb(d)->>'archived_at' IS NULL)
         AND ($4::boolean OR d.meter_profile<>ALL($5::text[])) ORDER BY d.device_id LIMIT 100`,
        [user.id, user.role === 'operator', includeArchived, gas, IOT_GAS_PROFILES],
      )
    ).rows;
    const readings = statusOnly
      ? []
      : (
          await db.query(
            `SELECT r.event_id,r.device_id,r.captured_at,r.received_at,r.event_type,r.payload FROM meter_app.iot_readings r JOIN meter_app.iot_devices d USING(device_id) WHERE ${visibleIotSource} AND ($3::text IS NULL OR d.device_id=$3) AND ($4::text IS NULL OR r.event_type=$4) AND ($5::boolean OR to_jsonb(d)->>'archived_at' IS NULL)
             AND d.meter_profile<>ALL($6::text[]) ORDER BY r.captured_at DESC,r.received_at DESC LIMIT 100`,
            [user.id, user.role === 'operator', id, kind, includeArchived, IOT_GAS_PROFILES],
          )
        ).rows;
    const serverTime = (await db.query('SELECT clock_timestamp() AS time')).rows[0].time;
    send(res, 200, {
      enabled: true,
      status_only: statusOnly,
      devices: devices.map((device) => ({
        ...device,
        connection_status: iotPresence(device, new Date(serverTime).getTime()),
      })),
      readings,
      ...(gateways ? { gateways: await listGateways(db, user, includeArchived) } : {}),
      server_time: serverTime,
      connection: {
        ...connection(env),
        ...(gateways ? { gateway_ready: true } : {}),
        manual_refresh_enabled: user.role === 'admin' && manualEnabled(env),
        card_management_ready: user.role === 'admin' && (await cardManagementReady(db)),
        purge_ready: user.role === 'admin' && (await purgeReady(db)),
        credential_download_ready: user.role === 'admin' && (await credentialStoreReady(db)),
        ...(gas
          ? { gas_ready: await iotGasReady(db), trend_ready: await iotGasTrendReady(db) }
          : {}),
      },
    });
  });
}

export function iotDevicesHandler(database = getPool, env = process.env) {
  return endpoint(async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      fail(405, 'METHOD_NOT_ALLOWED');
    }
    if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32) fail(503, 'NOT_CONFIGURED');
    const origin = appOrigin(env);
    checkOrigin(req, origin);
    const db = database();
    const user = await requireUser(db, req, origin, { admin: true });
    if (env.IOT_ENABLED !== '1') fail(503, 'IOT_NOT_CONFIGURED');
    await limit(db, 'admin:' + user.id, 40, env);
    const body = await readBody(req, 4096);
    const fields =
      body.action === 'create'
        ? ['action', 'device_id', 'plant', 'meter_id', 'meter_profile', 'display_name']
        : body.action === 'update'
          ? ['action', 'device_id', 'display_name']
          : body.action === 'purge'
            ? ['action', 'device_id', 'confirm_device_id', 'password']
            : ['action', 'device_id'];
    const gateways = await gatewayReady(db, env);
    if ((body.location !== undefined || body.action === 'lora_credential') && !gateways)
      fail(
        gatewayEnabled(env) ? 503 : 400,
        gatewayEnabled(env) ? 'IOT_GATEWAY_NOT_CONFIGURED' : 'INVALID_INPUT',
      );
    if (gateways && ['create', 'update'].includes(body.action)) fields.push('location');
    if (body.location !== undefined && !validIotName(body.location)) fail(400, 'INVALID_INPUT');
    // 'credential' returns the stored key of an active card so its header can be rebuilt.
    if (
      ![
        'create',
        'rotate',
        'revoke',
        'update',
        'delete',
        'restore',
        'purge',
        'credential',
        'lora_credential',
      ].includes(body.action) ||
      !iotIdentifier(body.device_id) ||
      Object.keys(body).some((key) => !fields.includes(key))
    )
      fail(400, 'INVALID_INPUT');
    if (
      ((body.action === 'update' && body.location === undefined) ||
        body.display_name !== undefined) &&
      !validIotName(body.display_name)
    )
      fail(400, 'INVALID_INPUT');
    if (
      body.action === 'create' &&
      (!['JRE', 'UNILAND'].includes(body.plant) ||
        !iotIdentifier(body.meter_id) ||
        !iotIdentifier(body.meter_profile))
    )
      fail(400, 'INVALID_INPUT');
    if (body.action === 'create' && !connection(env).endpoint)
      fail(503, 'IOT_CLOUD_NOT_CONFIGURED');
    // The typed device id must match exactly; it is a deliberate second confirmation.
    if (body.action === 'purge' && body.confirm_device_id !== body.device_id)
      fail(400, 'IOT_PURGE_CONFIRMATION');
    const ip = clientAddress(req, env);
    const credential = ['create', 'rotate'].includes(body.action) ? secretToken() : null;
    const result = await transaction(db, async (client) => {
      // Serialize this owner's registry changes, including the 100-source quota.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        'iot:devices:' + user.id,
      ]);
      if ((await lockUser(client, user)).role !== 'admin') fail(403, 'FORBIDDEN');
      const ready = await cardManagementReady(client);
      if ((['update', 'delete', 'restore'].includes(body.action) || body.display_name) && !ready)
        fail(503, 'IOT_MANAGEMENT_NOT_READY');
      if (body.action === 'purge') {
        if (!(await purgeReady(client))) fail(503, 'IOT_PURGE_NOT_READY');
        const rejected = await verifyPurgePassword(client, user, body.password, ip, env);
        if (rejected) return { rejected };
        const target = (
          await client.query(
            'SELECT archived_at FROM meter_app.iot_devices WHERE device_id=$1 AND owner_id=$2 FOR UPDATE',
            [body.device_id, user.id],
          )
        ).rows[0];
        if (!target) fail(404, 'NOT_FOUND');
        if (!target.archived_at) fail(409, 'DEVICE_NOT_ARCHIVED');
        const readings = (
          await client.query('SELECT meter_app.iot_purge_device($1,$2) AS readings', [
            body.device_id,
            user.id,
          ])
        ).rows[0].readings;
        await audit(client, user.id, 'iot.device.purge', user.id);
        return { purged: { device_id: body.device_id, readings } };
      }
      if (body.action === 'create') {
        // Name the reason when the id is held by one of this admin's removed cards.
        const taken = (
          await client.query(
            // to_jsonb keeps this read working on schemas before migration 011.
            `SELECT owner_id, to_jsonb(d)->>'archived_at' AS archived_at
             FROM meter_app.iot_devices d WHERE device_id=$1`,
            [body.device_id],
          )
        ).rows[0];
        if (taken)
          fail(
            409,
            taken.owner_id === user.id && taken.archived_at
              ? 'DEVICE_ID_ARCHIVED'
              : 'ALREADY_EXISTS',
          );
        if (isIotGasProfile(body.meter_profile)) {
          if (!gasEnabled(env)) fail(400, 'INVALID_INPUT');
          if (!(await iotGasReady(client))) fail(503, 'IOT_GAS_NOT_READY');
        }
        const count = (
          await client.query(
            'SELECT count(*)::int AS count FROM meter_app.iot_devices WHERE owner_id=$1',
            [user.id],
          )
        ).rows[0].count;
        if (count >= 100) fail(409, 'DEVICE_LIMIT_REACHED');
        const device = (
          await client.query(
            `INSERT INTO meter_app.iot_devices(device_id,owner_id,plant,meter_id,meter_profile,token_hash) VALUES($1,$2,$3,$4,$5,$6) RETURNING ${publicDevice}`,
            [
              body.device_id,
              user.id,
              body.plant,
              body.meter_id,
              body.meter_profile,
              tokenHash(credential),
            ],
          )
        ).rows[0];
        if (await credentialStoreReady(client))
          await client.query(
            'UPDATE meter_app.iot_devices SET token_sealed=$2 WHERE device_id=$1',
            [body.device_id, sealIotCredential(env.AUTH_SECRET, body.device_id, credential)],
          );
        if (body.display_name) {
          await client.query(
            'UPDATE meter_app.iot_devices SET display_name=$2 WHERE device_id=$1',
            [body.device_id, body.display_name],
          );
          device.display_name = body.display_name;
        }
        if (gateways && body.location !== undefined)
          await client.query('UPDATE meter_app.iot_devices SET location=$2 WHERE device_id=$1', [
            body.device_id,
            body.location,
          ]);
        await audit(client, user.id, 'iot.device.create', user.id);
        return device;
      }
      const existing = (
        await client.query(
          'SELECT * FROM meter_app.iot_devices WHERE device_id=$1 AND owner_id=$2 FOR UPDATE',
          [body.device_id, user.id],
        )
      ).rows[0];
      if (!existing) fail(404, 'NOT_FOUND');
      if (body.action === 'restore' && !existing.archived_at) fail(409, 'DEVICE_NOT_ARCHIVED');
      if (existing.archived_at && !['restore', 'delete'].includes(body.action))
        fail(409, 'DEVICE_ARCHIVED');
      if (body.action === 'lora_credential') {
        if (!existing.active) fail(409, 'DEVICE_INACTIVE');
        const stored = await readLoraCredential(client, env.AUTH_SECRET, existing.device_id);
        if (!stored) fail(409, 'CREDENTIAL_NOT_STORED');
        await audit(client, user.id, 'iot.device.lora_credential_download', user.id);
        return { loraOut: stored };
      }
      if (body.action === 'credential') {
        if (!(await credentialStoreReady(client))) fail(503, 'IOT_CREDENTIAL_STORE_NOT_READY');
        if (!existing.active) fail(409, 'DEVICE_INACTIVE');
        const stored = openIotCredential(
          env.AUTH_SECRET,
          existing.device_id,
          existing.token_sealed,
        );
        // Only the key that uploads actually use: a stale or unreadable copy is refused.
        if (!stored || tokenHash(stored) !== existing.token_hash)
          fail(409, 'CREDENTIAL_NOT_STORED');
        await audit(client, user.id, 'iot.device.credential_download', user.id);
        const device = (
          await client.query(
            `SELECT ${publicDevice} FROM meter_app.iot_devices WHERE device_id=$1 AND owner_id=$2`,
            [body.device_id, user.id],
          )
        ).rows[0];
        return { ...device, credentialOut: stored };
      }
      if (['update', 'delete', 'restore'].includes(body.action)) {
        const sql = {
          update: gateways
            ? 'display_name=COALESCE($3,display_name),location=COALESCE($4,location)'
            : 'display_name=$3',
          delete: 'active=false,archived_at=COALESCE(archived_at,now())',
          restore: 'active=false,archived_at=NULL',
        }[body.action];
        const values = [body.device_id, user.id];
        if (body.action === 'update') {
          values.push(body.display_name ?? null);
          if (gateways) values.push(body.location ?? null);
        }
        const changed = await client.query(
          `UPDATE meter_app.iot_devices SET ${sql} WHERE device_id=$1 AND owner_id=$2 RETURNING ${publicDevice}`,
          values,
        );
        await audit(client, user.id, 'iot.device.' + body.action, user.id);
        return changed.rows[0];
      }
      const sealing = body.action === 'rotate' && (await credentialStoreReady(client));
      const changed =
        body.action === 'rotate'
          ? await client.query(
              sealing
                ? `UPDATE meter_app.iot_devices SET token_hash=$3,active=true,last_received_at=NULL,token_sealed=$4 WHERE device_id=$1 AND owner_id=$2 RETURNING ${publicDevice}`
                : `UPDATE meter_app.iot_devices SET token_hash=$3,active=true,last_received_at=NULL WHERE device_id=$1 AND owner_id=$2 RETURNING ${publicDevice}`,
              sealing
                ? [
                    body.device_id,
                    user.id,
                    tokenHash(credential),
                    sealIotCredential(env.AUTH_SECRET, body.device_id, credential),
                  ]
                : [body.device_id, user.id, tokenHash(credential)],
            )
          : await client.query(
              `UPDATE meter_app.iot_devices SET active=false WHERE device_id=$1 AND owner_id=$2 RETURNING ${publicDevice}`,
              [body.device_id, user.id],
            );
      if (!changed.rowCount) fail(404, 'NOT_FOUND');
      await audit(client, user.id, 'iot.device.' + body.action, user.id);
      return changed.rows[0];
    });
    if (result.rejected) throw result.rejected;
    if (result.purged) return send(res, 200, { purged: result.purged });
    if (result.loraOut) return send(res, 200, { lora_credential: result.loraOut });
    const { credentialOut, ...device } = result;
    if (gateways) Object.assign(device, await publicDeviceTransport(db, body.device_id, user.id));
    const key = credential ?? credentialOut;
    send(res, body.action === 'create' ? 201 : 200, {
      device,
      connection: connection(env),
      ...(key ? { credential: key } : {}),
    });
  });
}

// A browser cannot directly GET a private ESP32 behind factory NAT. This authenticated
// write queues one command; the next signed heartbeat delivers it, and a *new*
// Modbus telemetry event (not a cached GET) completes it.
export function iotRefreshHandler(database = getPool, env = process.env) {
  return endpoint(async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      fail(405, 'METHOD_NOT_ALLOWED');
    }
    if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32) fail(503, 'NOT_CONFIGURED');
    const origin = appOrigin(env);
    checkOrigin(req, origin);
    const db = database();
    const user = await requireUser(db, req, origin, { admin: true });
    if (env.IOT_ENABLED !== '1' || !manualEnabled(env)) fail(503, 'IOT_NOT_CONFIGURED');
    await limit(db, 'iot:manual:' + user.id, 300, env);
    const body = await readBody(req, 512);
    if (Object.keys(body).length !== 1 || !iotIdentifier(body.device_id))
      fail(400, 'INVALID_INPUT');
    const result = await transaction(db, async (client) => {
      // Serialize per-device changes even when multiple tabs/users request together.
      const device = (
        await client.query(
          'SELECT active,last_received_at,meter_profile,clock_timestamp() AS server_time FROM meter_app.iot_devices WHERE device_id=$1 AND owner_id=$2 FOR UPDATE',
          [body.device_id, user.id],
        )
      ).rows[0];
      if (!device || isIotGasProfile(device.meter_profile)) fail(404, 'NOT_FOUND');
      if ((await lockUser(client, user)).role !== 'admin') fail(403, 'FORBIDDEN');
      if (iotPresence(device, new Date(device.server_time).getTime()) !== 'connected')
        return { status: 409, error: 'DEVICE_OFFLINE' };
      const queued = await client.query(
        `INSERT INTO meter_app.iot_refresh_requests(device_id,requested_at)
         VALUES($1,clock_timestamp())
         ON CONFLICT(device_id) DO UPDATE SET requested_at=clock_timestamp(),completed_at=NULL
         WHERE meter_app.iot_refresh_requests.requested_at <=
               clock_timestamp()-interval '10 seconds'
           AND (meter_app.iot_refresh_requests.completed_at >=
                  meter_app.iot_refresh_requests.requested_at
                OR meter_app.iot_refresh_requests.requested_at <=
                  clock_timestamp()-interval '120 seconds')
         RETURNING requested_at,clock_timestamp() AS server_time`,
        [body.device_id],
      );
      if (queued.rowCount) return { status: 202, queued: true, ...queued.rows[0] };
      const state = (
        await client.query(
          `SELECT requested_at,completed_at,
            greatest(1,ceil(extract(epoch FROM (requested_at + interval '10 seconds' - clock_timestamp()))))::int AS retry_after_seconds
           FROM meter_app.iot_refresh_requests WHERE device_id=$1`,
          [body.device_id],
        )
      ).rows[0];
      return state.completed_at === null ||
        new Date(state.completed_at) < new Date(state.requested_at)
        ? { status: 409, error: 'REFRESH_PENDING', requested_at: state.requested_at }
        : {
            status: 429,
            error: 'REFRESH_COOLDOWN',
            retry_after_seconds: state.retry_after_seconds,
          };
    });
    if (result.status === 429) res.setHeader('Retry-After', String(result.retry_after_seconds));
    const { status, ...value } = result;
    send(res, status, value);
  });
}
