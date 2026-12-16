import { iotIdentifier, validIotName } from '../iot-contract.js';
import { fail } from './http.js';

const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const decimal = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
export const nodeId = (value) => integer(value, 2, 128);
const text = (value) => validIotName(value) && value.length > 0;
const exactFields = (value, keys) =>
  value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

export function validateGatewayAction(body) {
  const action = body.action;
  let valid = false;
  if (action === 'sync') {
    valid =
      exactFields(body, ['action', 'firmware', 'network_id', 'region', 'frequency_khz', 'nodes']) &&
      text(body.firmware) &&
      integer(body.network_id, 0, 0xffff) &&
      text(body.region) &&
      integer(body.frequency_khz, 1, 1000000) &&
      Array.isArray(body.nodes) &&
      body.nodes.length <= 127 &&
      new Set(body.nodes.map((node) => node?.lora_node_id)).size === body.nodes.length &&
      body.nodes.every(
        (node) =>
          exactFields(node, [
            'lora_node_id',
            'seen_age_s',
            'rssi',
            'snr',
            'status_flags',
            'device_fingerprint',
          ]) &&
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
