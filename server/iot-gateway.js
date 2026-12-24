import { iotIdentifier, validIotName } from '../iot-contract.js';
import { fail, allowMethods, endpoint, HttpError, readBody, receiveBody, send } from './http.js';
import { crc32 } from 'node:zlib';
import { openIotCredential, sealIotCredential } from './iot-credential.js';
import { timingSafeEqual } from 'node:crypto';
import { adminPost, audit, limit, lockUser, secretToken, tokenHash } from './auth.js';
import { getPool, transaction } from './db.js';
import { acceptIotEvent, iotProvisioningEndpoint } from './iot.js';

// Request validation.
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const decimal = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const nodeId = (value) => integer(value, 2, 128);
const text = (value) => validIotName(value) && value.length > 0;
const exactFields = (value, required, optional = []) =>
  value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  required.every((key) => Object.hasOwn(value, key)) &&
  Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
const u32 = (value) => integer(value, 0, 0xffffffff);
const diagnosticText = (value, max) =>
  value === null || (typeof value === 'string' && value.isWellFormed() && [...value].length <= max);
const diagnosticValidators = {
  rejected_records: u32,
  last_rejected_event_id: (value) => diagnosticText(value, 64),
  last_rejected_code: (value) => diagnosticText(value, 32),
  quarantined_records: u32,
  lost_records: u32,
  candidates_unavailable: (value) => typeof value === 'boolean',
};
const nodeCounterFields = ['quota_not_admitted', 'quarantined_records'];
const validDiagnostics = (value) =>
  exactFields(value, [], Object.keys(diagnosticValidators)) &&
  Object.entries(value).every(([key, field]) => diagnosticValidators[key](field));

const hasSyncDiagnostics = (body) =>
  body.action === 'sync' &&
  (Object.hasOwn(body, 'diagnostics') ||
    (Array.isArray(body.nodes) &&
      body.nodes.some(
        (node) => node && nodeCounterFields.some((key) => Object.hasOwn(node, key)),
      )));

export function validateGatewayAction(body) {
  const action = body.action;
  let valid = false;
  if (action === 'sync') {
    valid =
      exactFields(
        body,
        ['action', 'firmware', 'network_id', 'region', 'frequency_khz', 'nodes'],
        ['diagnostics'],
      ) &&
      (!Object.hasOwn(body, 'diagnostics') || validDiagnostics(body.diagnostics)) &&
      text(body.firmware) &&
      integer(body.network_id, 0, 0xffff) &&
      text(body.region) &&
      integer(body.frequency_khz, 1, 1000000) &&
      Array.isArray(body.nodes) &&
      body.nodes.length <= 127 &&
      new Set(body.nodes.map((node) => node?.lora_node_id)).size === body.nodes.length &&
      body.nodes.every(
        (node) =>
          exactFields(
            node,
            ['lora_node_id', 'seen_age_s', 'rssi', 'snr', 'status_flags', 'device_fingerprint'],
            nodeCounterFields,
          ) &&
          nodeCounterFields.every((key) => !Object.hasOwn(node, key) || u32(node[key])) &&
          nodeId(node.lora_node_id) &&
          integer(node.seen_age_s, 0, 0xffffffff) &&
          decimal(node.rssi, -32768, 32767) &&
          decimal(node.snr, -32768, 32767) &&
          integer(node.status_flags, 0, 255) &&
          (node.device_fingerprint === null ||
            (typeof node.device_fingerprint === 'string' &&
              /^[0-9a-f]{8}$/.test(node.device_fingerprint))),
      );
  }
  if (action === 'bind') {
    valid =
      exactFields(body, ['action', 'lora_node_id', 'device_id', 'lora_credential']) &&
      nodeId(body.lora_node_id) &&
      iotIdentifier(body.device_id) &&
      typeof body.lora_credential === 'string' &&
      body.lora_credential.isWellFormed() &&
      body.lora_credential.trim().length > 0 &&
      Buffer.byteLength(body.lora_credential) <= 8192;
  }
  if (action === 'unbind')
    valid = exactFields(body, ['action', 'lora_node_id']) && nodeId(body.lora_node_id);
  if (action === 'ingest')
    valid = exactFields(body, ['action', 'lora_node_id', 'event']) && nodeId(body.lora_node_id);
  if (!valid) fail(400, 'INVALID_INPUT');
  return body;
}

// Queries shared with the device API.
export const gatewayEnabled = (env) => env.IOT_GATEWAY_ENABLED === '1';

export async function gatewayReady(db, env) {
  if (!gatewayEnabled(env)) return false;
  const {
    rows: [schema],
  } = await db.query(`
    SELECT to_regclass('meter_app.iot_gateways') IS NOT NULL
      AND to_regclass('meter_app.iot_gateway_bindings') IS NOT NULL
      AND to_regclass('meter_app.iot_source_identifiers') IS NOT NULL
      AND to_regprocedure('meter_app.iot_unbind_gateway_node(text,integer,uuid)') IS NOT NULL
      AND (SELECT count(*) = 5 FROM pg_catalog.pg_attribute
        WHERE attrelid = to_regclass('meter_app.iot_devices') AND NOT attisdropped
          AND attname IN ('location','last_transport','last_gateway_id','last_lora_at','last_wifi_at'))
      AND (SELECT count(*) = 2 FROM pg_catalog.pg_attribute
        WHERE attrelid = to_regclass('meter_app.iot_gateways') AND NOT attisdropped
          AND attname IN ('diagnostics','node_diagnostics')) AS ready
  `);
  return schema.ready;
}

export const deviceFingerprint = (id) => crc32(id).toString(16).padStart(8, '0');
export const loraCredentialContext = (gateway, node, device) => `lora:${gateway}:${node}:${device}`;

export const transportFields = `d.location,d.last_transport,d.last_gateway_id,
  d.last_lora_at,d.last_wifi_at,b.lora_node_id,b.gateway_id AS lora_gateway_id,
  COALESCE(NULLIF(g.display_name,''),g.gateway_id) AS gateway_display_name`;
export const transportJoins = `LEFT JOIN meter_app.iot_gateway_bindings b ON b.device_id=d.device_id
  LEFT JOIN meter_app.iot_gateways g ON g.gateway_id=COALESCE(d.last_gateway_id,b.gateway_id) AND g.owner_id=d.owner_id`;

// The Gateway reports in each sync when it last heard a node. That is contact of the card only
// while the Gateway is active, has synced with its present key and names the same card.
export const gatewayContactFields = `b.reported_fingerprint,
  CASE WHEN bg.active AND bg.archived_at IS NULL AND bg.last_seen_at>=b.seen_at
    THEN b.seen_at END AS gateway_contact_at`;
export const gatewayContactJoin =
  'LEFT JOIN meter_app.iot_gateways bg ON bg.gateway_id=b.gateway_id AND bg.owner_id=d.owner_id';
export const gatewayContact = ({ reported_fingerprint, gateway_contact_at, ...device }) => ({
  ...device,
  gateway_contact_at:
    reported_fingerprint === deviceFingerprint(device.device_id) ? gateway_contact_at : null,
});

export async function publicDeviceTransport(db, id, owner) {
  return (
    await db.query(
      `SELECT ${transportFields} FROM meter_app.iot_devices d
    ${transportJoins} WHERE d.device_id=$1 AND d.owner_id=$2`,
      [id, owner],
    )
  ).rows[0];
}

export async function readLoraCredential(db, secret, id) {
  const binding = (
    await db.query(
      `SELECT gateway_id,lora_node_id,lora_credential
    FROM meter_app.iot_gateway_bindings WHERE device_id=$1`,
      [id],
    )
  ).rows[0];
  return (
    binding &&
    openIotCredential(
      secret,
      loraCredentialContext(binding.gateway_id, binding.lora_node_id, id),
      binding.lora_credential,
    )
  );
}

export async function listGateways(db, user, includeArchived) {
  const { rows: gateways } = await db.query(
    `SELECT gateway_id,display_name,location,active,
    archived_at,created_at,last_seen_at,firmware,network_id,region,frequency_khz
    ${user.role === 'admin' ? ',diagnostics,node_diagnostics' : ''}
    FROM meter_app.iot_gateways g WHERE ((g.owner_id=$1 AND ($3 OR g.archived_at IS NULL))
      OR ($2 AND g.active AND g.archived_at IS NULL AND EXISTS (
        SELECT 1 FROM meter_app.users u WHERE u.id=g.owner_id AND u.active AND u.role='admin'
      ))) ORDER BY gateway_id LIMIT 100`,
    [user.id, user.role === 'operator', includeArchived],
  );
  const { rows: bindings } = await db.query(
    `SELECT b.gateway_id,b.lora_node_id,b.device_id,
    d.display_name,d.location,b.seen_at,b.rssi,b.snr,b.status_flags,b.reported_fingerprint
    FROM meter_app.iot_gateway_bindings b JOIN meter_app.iot_devices d USING(device_id)
    WHERE b.gateway_id=ANY($1::text[]) AND ($2 OR (d.active AND d.archived_at IS NULL))
    ORDER BY b.lora_node_id`,
    [gateways.map((g) => g.gateway_id), user.role === 'admin'],
  );
  return gateways.map((gateway) => ({
    ...gateway,
    nodes: bindings
      .filter((binding) => binding.gateway_id === gateway.gateway_id)
      .map((binding) => ({
        ...binding,
        device_fingerprint: deviceFingerprint(binding.device_id),
      })),
  }));
}

// Gateway actions and handlers.
const gatewayFields =
  'gateway_id,display_name,location,active,archived_at,created_at,last_seen_at,firmware,network_id,region,frequency_khz';
const cardFields = 'd.device_id,d.plant,d.meter_id,d.meter_profile,d.display_name,d.location';
// The caller holds the Gateway row lock. Only a binding that existed is recorded.
async function unbind(client, gateway, node) {
  const { rows } = await client.query(
    'SELECT 1 FROM meter_app.iot_gateway_bindings WHERE gateway_id=$1 AND lora_node_id=$2',
    [gateway.gateway_id, node],
  );
  if (!rows.length) return;
  await client.query('SELECT meter_app.iot_unbind_gateway_node($1,$2,$3)', [
    gateway.gateway_id,
    node,
    gateway.owner_id,
  ]);
  await audit(client, gateway.owner_id, 'iot.gateway.unbind', gateway.owner_id);
}
const bearerContext = (id) => 'gateway:' + id;
const CANDIDATE_LIMIT = 16;

function bearerMatches(bearer, digest) {
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) return false;
  return timingSafeEqual(Buffer.from(tokenHash(bearer), 'hex'), Buffer.from(digest, 'hex'));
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
      ',count(*) OVER () > $2 AS truncated FROM meter_app.iot_devices d WHERE d.owner_id=$1 AND d.active AND d.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM meter_app.iot_gateway_bindings b WHERE b.device_id=d.device_id) ORDER BY d.device_id LIMIT $2',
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
    allowMethods(req, res, 'POST');
    if (env.IOT_GATEWAY_ENABLED !== '1' || env.IOT_ENABLED !== '1')
      fail(503, 'IOT_GATEWAY_NOT_CONFIGURED');
    const id = req.headers['x-gateway-id'];
    const auth = req.headers.authorization;
    if (!iotIdentifier(id) || typeof auth !== 'string' || !/^Bearer [A-Za-z0-9_-]{43}$/.test(auth))
      fail(401, 'GATEWAY_UNAUTHORIZED');
    const db = database();
    await requireGatewayFeature(db, env);
    const received = await receiveBody(req, 32768, (body) =>
      hasSyncDiagnostics(body) ? 32768 : 16384,
    );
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
      if (received.error) return { status: received.error.status, error: received.error.code };
      try {
        return await gatewayAction(client, gateway, validateGatewayAction(received.body), env);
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
    const { db, user } = await adminPost(database, req, res, env);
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
      credential || action === 'credential' ? iotProvisioningEndpoint(env) : null;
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
