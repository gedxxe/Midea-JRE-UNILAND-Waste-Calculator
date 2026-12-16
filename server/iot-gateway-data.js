import { crc32 } from 'node:zlib';
import { openIotCredential } from './iot-credential.js';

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
