import { timingSafeEqual } from 'node:crypto';
import { audit, limit, lockUser, requireUser } from './auth.js';
import { getPool, transaction } from './db.js';
import { appOrigin, checkOrigin, endpoint, fail, HttpError, readBody, send } from './http.js';
import { acceptIotEvent } from './iot.js';
import { openIotCredential, sealIotCredential } from './iot-credential.js';
import { deviceFingerprint, gatewayReady, loraCredentialContext } from './iot-gateway-data.js';
import { hasSyncDiagnostics, nodeId, validateGatewayAction } from './iot-gateway-validation.js';
import { secretToken, tokenHash } from './password.js';
import { iotCloudEndpoint, iotIdentifier, validIotName } from '../iot-contract.js';

const gatewayFields =
  'gateway_id,display_name,location,active,archived_at,created_at,last_seen_at,firmware,network_id,region,frequency_khz';
const cardFields = 'd.device_id,d.plant,d.meter_id,d.meter_profile,d.display_name,d.location';
const unbind = (client, gateway, node) =>
  client.query('SELECT meter_app.iot_unbind_gateway_node($1,$2,$3)', [
    gateway.gateway_id,
    node,
    gateway.owner_id,
  ]);
const bearerContext = (id) => 'gateway:' + id;
const CANDIDATE_LIMIT = 16;

function bearerMatches(bearer, digest) {
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) return false;
  return timingSafeEqual(Buffer.from(tokenHash(bearer), 'hex'), Buffer.from(digest, 'hex'));
}

function post(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    fail(405, 'METHOD_NOT_ALLOWED');
  }
}

async function requireGatewayFeature(db, env) {
  if (
    env.IOT_ENABLED !== '1' ||
    !env.AUTH_SECRET ||
    env.AUTH_SECRET.length < 32 ||
    !(await gatewayReady(db, env))
  )
    fail(503, 'IOT_GATEWAY_NOT_CONFIGURED');
}

async function sync(client, gateway, body) {
  const counters = body.nodes.filter(
    ({ quota_not_admitted, quarantined_records }) =>
      quota_not_admitted !== undefined || quarantined_records !== undefined,
  );
  let nodeDiagnostics = null;
  if (counters.length) {
    // The authenticated Gateway row is already locked in this transaction.
    const {
      rows: [stored],
    } = await client.query(
      'SELECT node_diagnostics FROM meter_app.iot_gateways WHERE gateway_id=$1',
      [gateway.gateway_id],
    );
    const merged = new Map(stored.node_diagnostics.map((node) => [node.lora_node_id, node]));
    for (const { lora_node_id, quota_not_admitted, quarantined_records } of counters) {
      const node = { ...merged.get(lora_node_id), lora_node_id };
      if (quota_not_admitted !== undefined) node.quota_not_admitted = quota_not_admitted;
      if (quarantined_records !== undefined) node.quarantined_records = quarantined_records;
      merged.set(lora_node_id, node);
    }
    nodeDiagnostics = JSON.stringify(
      [...merged.values()].sort((a, b) => a.lora_node_id - b.lora_node_id),
    );
  }
  const {
    rows: [current],
  } = await client.query(
    'UPDATE meter_app.iot_gateways SET last_seen_at=clock_timestamp(),firmware=$2,network_id=$3,region=$4,frequency_khz=$5,diagnostics=$6,node_diagnostics=COALESCE($7::json,node_diagnostics) WHERE gateway_id=$1 RETURNING last_seen_at',
    [
      gateway.gateway_id,
      body.firmware,
      body.network_id,
      body.region,
      body.frequency_khz,
      body.diagnostics === undefined ? null : JSON.stringify(body.diagnostics),
      nodeDiagnostics,
    ],
  );
  await client.query(
    'UPDATE meter_app.iot_gateway_bindings b SET seen_at=$2::timestamptz-make_interval(secs=>n.seen_age_s),rssi=n.rssi,snr=n.snr,status_flags=n.status_flags,reported_fingerprint=n.device_fingerprint FROM jsonb_to_recordset($3::jsonb) AS n(lora_node_id int,seen_age_s double precision,rssi real,snr real,status_flags int,device_fingerprint text) WHERE b.gateway_id=$1 AND b.lora_node_id=n.lora_node_id',
    [gateway.gateway_id, current.last_seen_at, JSON.stringify(body.nodes)],
  );
  const { rows: bindings } = await client.query(
    'SELECT b.lora_node_id,' +
      cardFields +
      ' FROM meter_app.iot_gateway_bindings b JOIN meter_app.iot_devices d USING(device_id) WHERE b.gateway_id=$1 AND d.active AND d.archived_at IS NULL ORDER BY b.lora_node_id',
    [gateway.gateway_id],
  );
  const { rows: candidates } = await client.query(
    'SELECT ' +
      cardFields +
      ',count(*) OVER () > $2 AS truncated FROM meter_app.iot_devices d WHERE d.owner_id=$1 AND d.active AND d.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM meter_app.iot_gateway_bindings b WHERE b.device_id=d.device_id) ORDER BY d.created_at DESC, d.device_id LIMIT $2',
    [gateway.owner_id, CANDIDATE_LIMIT],
  );
  return {
    status: 200,
    server_time: current.last_seen_at,
    poll_interval_s: 60,
    bindings: bindings.map((item) => ({
      ...item,
      device_fingerprint: deviceFingerprint(item.device_id),
    })),
    candidates: candidates.map(({ truncated, ...card }) => card),
    candidates_truncated: candidates[0]?.truncated ?? false,
  };
}

async function bind(client, gateway, body, env) {
  const { gateway_id, owner_id } = gateway;
  const { lora_node_id, device_id, lora_credential } = body;
  const {
    rows: [device],
  } = await client.query(
    'SELECT owner_id,active,archived_at FROM meter_app.iot_devices WHERE device_id=$1 FOR UPDATE',
    [device_id],
  );
  if (!device) fail(404, 'NOT_FOUND');
  if (device.owner_id !== owner_id) fail(403, 'FORBIDDEN');
  if (!device.active || device.archived_at) fail(409, 'DEVICE_INACTIVE');

  const { rows: conflicts } = await client.query(
    'SELECT gateway_id,lora_node_id,device_id FROM meter_app.iot_gateway_bindings WHERE (gateway_id=$1 AND lora_node_id=$2) OR device_id=$3',
    [gateway_id, lora_node_id, device_id],
  );
  if (conflicts.some((row) => row.gateway_id === gateway_id && row.lora_node_id === lora_node_id))
    fail(409, 'NODE_TAKEN');
  if (conflicts.length) fail(409, 'DEVICE_BOUND');
  await client.query(
    'INSERT INTO meter_app.iot_gateway_bindings(gateway_id,lora_node_id,device_id,owner_id,lora_credential) VALUES($1,$2,$3,$4,$5)',
    [
      gateway_id,
      lora_node_id,
      device_id,
      owner_id,
      sealIotCredential(
        env.AUTH_SECRET,
        loraCredentialContext(gateway_id, lora_node_id, device_id),
        lora_credential,
      ),
    ],
  );
  await audit(client, owner_id, 'iot.gateway.bind', owner_id);
  return { status: 201, binding: { gateway_id, lora_node_id, device_id } };
}

async function gatewayAction(client, gateway, body, env) {
  if (body.action === 'sync') return sync(client, gateway, body);
  if (body.action === 'bind') return bind(client, gateway, body, env);
  if (body.action === 'unbind') {
    await unbind(client, gateway, body.lora_node_id);
    await audit(client, gateway.owner_id, 'iot.gateway.unbind', gateway.owner_id);
    return { status: 200 };
  }
  const {
    rows: [device],
  } = await client.query(
    'SELECT d.* FROM meter_app.iot_gateway_bindings b JOIN meter_app.iot_devices d USING(device_id) WHERE b.gateway_id=$1 AND b.lora_node_id=$2 AND d.active AND d.archived_at IS NULL FOR UPDATE OF d',
    [gateway.gateway_id, body.lora_node_id],
  );
  if (!device) fail(403, 'DEVICE_BINDING_MISMATCH');
  return acceptIotEvent(client, device, body.event, env, { gatewayId: gateway.gateway_id });
}

export function iotGatewayHandler(database = getPool, env = process.env) {
  return endpoint(async (req, res) => {
    post(req, res);
    if (env.IOT_GATEWAY_ENABLED !== '1' || env.IOT_ENABLED !== '1')
      fail(503, 'IOT_GATEWAY_NOT_CONFIGURED');
    const id = req.headers['x-gateway-id'];
    const auth = req.headers.authorization;
    if (!iotIdentifier(id) || typeof auth !== 'string' || !/^Bearer [A-Za-z0-9_-]{43}$/.test(auth))
      fail(401, 'GATEWAY_UNAUTHORIZED');
    const db = database();
    await requireGatewayFeature(db, env);
    const result = await transaction(db, async (client) => {
      const {
        rows: [gateway],
      } = await client.query(
        "SELECT g.gateway_id,g.owner_id,g.token_hash FROM meter_app.iot_gateways g JOIN meter_app.users u ON u.id=g.owner_id WHERE g.gateway_id=$1 AND g.active AND g.archived_at IS NULL AND u.active AND u.role='admin' FOR UPDATE OF g FOR SHARE OF u",
        [id],
      );
      if (!bearerMatches(auth.slice(7), gateway?.token_hash)) fail(401, 'GATEWAY_UNAUTHORIZED');
      const {
        rows: [budget],
      } = await client.query(
        "UPDATE meter_app.iot_gateways SET hits=CASE WHEN window_start<=now()-interval '1 minute' THEN 1 ELSE LEAST(hits,600)+1 END,window_start=CASE WHEN window_start<=now()-interval '1 minute' THEN now() ELSE window_start END WHERE gateway_id=$1 RETURNING hits",
        [id],
      );
      if (budget.hits > 600) return { status: 429, error: 'RATE_LIMITED' };
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || ''))
        return { status: 415, error: 'INVALID_CONTENT_TYPE' };
      try {
        return await gatewayAction(
          client,
          gateway,
          validateGatewayAction(
            await readBody(req, 32768, (body) => (hasSyncDiagnostics(body) ? 32768 : 16384)),
          ),
          env,
        );
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        return { status: error.status, error: error.code };
      }
    });
    const { status, ...body } = result;
    if (status === 425 || status === 429) res.setHeader('Retry-After', '60');
    send(res, status, body);
  });
}

export function iotGatewaysHandler(database = getPool, env = process.env) {
  return endpoint(async (req, res) => {
    post(req, res);
    if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32) fail(503, 'NOT_CONFIGURED');
    const origin = appOrigin(env);
    checkOrigin(req, origin);
    const db = database();
    const user = await requireUser(db, req, origin, { admin: true });
    await requireGatewayFeature(db, env);
    await limit(db, 'admin:' + user.id, 40, env);
    const body = await readBody(req, 4096);
    const { action, gateway_id: id, location, display_name: name } = body;
    const fields = ['action', 'gateway_id'];
    if (['create', 'update'].includes(action)) fields.push('display_name', 'location');
    if (action === 'unbind') fields.push('lora_node_id');
    if (
      ![
        'create',
        'update',
        'rotate',
        'revoke',
        'delete',
        'restore',
        'credential',
        'unbind',
      ].includes(action) ||
      !iotIdentifier(id) ||
      Object.keys(body).some((key) => !fields.includes(key)) ||
      (name !== undefined && !validIotName(name)) ||
      (location !== undefined && !validIotName(location)) ||
      (action === 'update' && name === undefined && location === undefined) ||
      (action === 'unbind' && !nodeId(body.lora_node_id))
    )
      fail(400, 'INVALID_INPUT');

    const credential = ['create', 'rotate'].includes(action) ? secretToken() : null;
    const publicEndpoint =
      credential || action === 'credential'
        ? iotCloudEndpoint(env.IOT_PUBLIC_ORIGIN || env.APP_ORIGIN)
        : null;
    if ((credential || action === 'credential') && !publicEndpoint)
      fail(503, 'IOT_CLOUD_NOT_CONFIGURED');

    const result = await transaction(db, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        'iot:gateways:' + user.id,
      ]);
      if ((await lockUser(client, user)).role !== 'admin') fail(403, 'FORBIDDEN');
      if (action === 'create') {
        const {
          rows: [{ count }],
        } = await client.query(
          'SELECT count(*)::int AS count FROM meter_app.iot_gateways WHERE owner_id=$1',
          [user.id],
        );
        if (count >= 100) fail(409, 'DEVICE_LIMIT_REACHED');
        const {
          rows: [gateway],
        } = await client.query(
          'INSERT INTO meter_app.iot_gateways(gateway_id,owner_id,display_name,location,token_hash,token_sealed) VALUES($1,$2,$3,$4,$5,$6) RETURNING ' +
            gatewayFields,
          [
            id,
            user.id,
            name ?? '',
            location ?? '',
            tokenHash(credential),
            sealIotCredential(env.AUTH_SECRET, bearerContext(id), credential),
          ],
        );
        await audit(client, user.id, 'iot.gateway.create', user.id);
        return { gateway };
      }
      const {
        rows: [current],
      } = await client.query(
        'SELECT ' +
          gatewayFields +
          ',token_hash,token_sealed,owner_id FROM meter_app.iot_gateways WHERE gateway_id=$1 AND owner_id=$2 FOR UPDATE',
        [id, user.id],
      );
      if (!current) fail(404, 'NOT_FOUND');
      if (action === 'restore' && !current.archived_at) fail(409, 'DEVICE_NOT_ARCHIVED');
      if (current.archived_at && !['restore', 'delete', 'unbind'].includes(action))
        fail(409, 'DEVICE_ARCHIVED');
      if (action === 'credential' || action === 'unbind') {
        const { token_hash, token_sealed, owner_id, ...gateway } = current;
        if (action === 'unbind') {
          await unbind(client, current, body.lora_node_id);
          await audit(client, user.id, 'iot.gateway.unbind', user.id);
          return { gateway };
        }
        if (!current.active) fail(409, 'DEVICE_INACTIVE');
        const key = openIotCredential(env.AUTH_SECRET, bearerContext(id), token_sealed);
        if (!key || !bearerMatches(key, token_hash)) fail(409, 'CREDENTIAL_NOT_STORED');
        await audit(client, user.id, 'iot.gateway.credential_download', user.id);
        return { gateway, key };
      }

      const changes = {
        update: 'display_name=COALESCE($3,display_name),location=COALESCE($4,location)',
        rotate: 'token_hash=$3,token_sealed=$4,active=true,last_seen_at=NULL',
        revoke: 'active=false',
        delete: 'active=false,archived_at=COALESCE(archived_at,now())',
        restore: 'active=false,archived_at=NULL',
      };
      const values = [id, user.id];
      if (action === 'update') values.push(name ?? null, location ?? null);
      if (action === 'rotate')
        values.push(
          tokenHash(credential),
          sealIotCredential(env.AUTH_SECRET, bearerContext(id), credential),
        );
      const {
        rows: [gateway],
      } = await client.query(
        'UPDATE meter_app.iot_gateways SET ' +
          changes[action] +
          ' WHERE gateway_id=$1 AND owner_id=$2 RETURNING ' +
          gatewayFields,
        values,
      );
      await audit(client, user.id, 'iot.gateway.' + action, user.id);
      return { gateway };
    });
    const bearer = credential ?? result.key;
    const gateway_credentials = bearer && {
      schema: 1,
      endpoint: new URL('/api/iot-gateway', publicEndpoint).href,
      gateway_id: id,
      bearer,
    };
    send(res, action === 'create' ? 201 : 200, {
      gateway: result.gateway,
      ...(gateway_credentials ? { gateway_credentials } : {}),
      ...(credential ? { credential } : {}),
    });
  });
}
