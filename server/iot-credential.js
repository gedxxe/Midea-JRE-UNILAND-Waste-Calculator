// Sealed storage for device keys, so an admin can download the same firmware header again.
// AES-256-GCM with a key derived from AUTH_SECRET (never stored in the database) and the
// device id as associated data, so a sealed value cannot be moved to another card.
// Rotating AUTH_SECRET makes stored keys unreadable; the card then needs Replace key.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const PREFIX = 'v1.';
const keyFor = (secret) =>
  Buffer.from(hkdfSync('sha256', secret, 'meter-app', 'iot-device-credential-v1', 32));
const aad = (deviceId) => Buffer.from('iot-device:' + deviceId, 'utf8');

export function sealIotCredential(secret, deviceId, credential) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFor(secret), iv);
  cipher.setAAD(aad(deviceId));
  const body = Buffer.concat([cipher.update(credential, 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

// Returns null for anything that does not decrypt and authenticate.
export function openIotCredential(secret, deviceId, sealed) {
  if (typeof sealed !== 'string' || !sealed.startsWith(PREFIX)) return null;
  try {
    const raw = Buffer.from(sealed.slice(PREFIX.length), 'base64url');
    if (raw.length <= 28) return null;
    const decipher = createDecipheriv('aes-256-gcm', keyFor(secret), raw.subarray(0, 12));
    decipher.setAAD(aad(deviceId));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
