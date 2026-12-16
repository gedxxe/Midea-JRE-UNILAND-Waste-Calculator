import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  deviceFingerprint,
  gatewayReady,
  loraCredentialContext,
} from '../server/iot-gateway-data.js';
import { validateGatewayAction } from '../server/iot-gateway-validation.js';
import { openIotCredential, sealIotCredential } from '../server/iot-credential.js';

test('gateway fingerprint matches CRC-32 contract and retains leading zeroes', () => {
  assert.equal(deviceFingerprint('dev_source'), '7c98d70e');
  assert.equal(deviceFingerprint('device20'), '0d72dc71');
});

test('gateway flag off avoids gateway schema queries', async () => {
  const oldDatabase = { query: () => assert.fail('Old schema must remain usable') };
  assert.equal(await gatewayReady(oldDatabase, {}), false);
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
