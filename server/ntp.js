import dgram from 'node:dgram';
import { randomBytes } from 'node:crypto';
import { isIPv4 } from 'node:net';
import pkg from '../package.json' with { type: 'json' };

const EPOCH = 2208988800;
const ERA = 2 ** 32;
const DEFAULT_SERVERS = ['time.cloudflare.com', 'time.google.com'];

export function ntpServers(value) {
  if (!value) return [...DEFAULT_SERVERS];
  const servers = value.split(',').map((host) => host.trim());
  if (servers.length > 1 && servers.at(-1) === '') servers.pop();
  const valid = (host) =>
    isIPv4(host) ||
    (host.length <= 253 &&
      !/^[\d.]+$/.test(host) &&
      host
        .replace(/\.$/, '')
        .split('.')
        .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)));
  return servers.length <= 4 && servers.every(valid) ? servers : [];
}

export function writeTimestamp(buffer, offset, unixMs) {
  const seconds = unixMs / 1000 + EPOCH;
  buffer.writeUInt32BE(Math.floor(seconds) % ERA, offset);
  buffer.writeUInt32BE(Math.floor((seconds - Math.floor(seconds)) * ERA), offset + 4);
}
export function readTimestamp(buffer, offset, referenceMs) {
  const seconds = buffer.readUInt32BE(offset);
  const fraction = buffer.readUInt32BE(offset + 4) / ERA;
  const reference = referenceMs / 1000 + EPOCH;
  const era = Math.round((reference - seconds) / ERA);
  return (seconds + era * ERA + fraction - EPOCH) * 1000;
}
export function decodeReply(reply, request, elapsedMs, referenceMs = Date.now()) {
  if (reply.length < 48 || !reply.subarray(24, 32).equals(request.subarray(40, 48)))
    throw new Error('NTP response does not match the request.');
  const leap = reply[0] >> 6;
  const version = (reply[0] >> 3) & 7;
  const mode = reply[0] & 7;
  if (leap === 3 || ![3, 4].includes(version) || mode !== 4 || reply[1] < 1 || reply[1] > 15)
    throw new Error('NTP server is not synchronized.');
  if (reply.subarray(32, 40).every((b) => b === 0) || reply.subarray(40, 48).every((b) => b === 0))
    throw new Error('NTP timestamps missing.');
  const received = readTimestamp(reply, 32, referenceMs);
  const transmitted = readTimestamp(reply, 40, referenceMs);
  const processing = transmitted - received;
  const dispersionMs = (reply.readUInt32BE(8) / 65536) * 1000;
  const rootDelayMs = Math.max(0, (reply.readInt32BE(4) / 65536) * 1000);
  if (
    processing < -1 ||
    processing > elapsedMs + 2 ||
    elapsedMs < 0 ||
    elapsedMs > 2000 ||
    dispersionMs > 10000
  )
    throw new Error('NTP sample quality is insufficient.');
  const networkDelay = Math.max(0, elapsedMs - processing);
  return {
    unixMs: transmitted + networkDelay / 2,
    uncertaintyMs: networkDelay / 2 + rootDelayMs / 2 + dispersionMs + 1,
    stratum: reply[1],
  };
}
export function queryNtp(host, { timeoutMs = 1600, port = 123 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    const request = Buffer.alloc(48);
    request[0] = 0x23; // NTP v4, client mode
    let done = false;
    let sentAt;
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        /* socket may not have bound after a DNS failure */
      }
      error ? reject(error) : resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('NTP timeout.')), timeoutMs);
    socket.once('error', (error) => finish(error));
    socket.once('message', (message) => {
      const at = performance.now();
      try {
        finish(null, { ...decodeReply(message, request, at - sentAt), at, source: host });
      } catch (error) {
        finish(error);
      }
    });
    socket.connect(port, host, (error) => {
      if (done) return;
      // A failed name lookup arrives here, not as an 'error' event.
      if (error) return finish(error);
      writeTimestamp(request, 40, Date.now());
      randomBytes(2).copy(request, 46);
      sentAt = performance.now();
      socket.send(request, (error) => {
        if (error) finish(error);
      });
    });
  });
}

export function createTimeService({
  query = queryNtp,
  monotonic = () => performance.now(),
  onEvent = () => {},
  env = process.env,
} = {}) {
  let cached;
  let pending;
  let failedAt = -Infinity;
  let reportedMisconfiguration = false;
  return async function getTime() {
    if ((!cached || monotonic() - cached.at >= 60000) && !pending) {
      if (monotonic() - failedAt < 10000) throw new Error('Time source unavailable.');
      pending = (async () => {
        const started = monotonic();
        let attempts = 0;
        const emit = (event) => {
          try {
            onEvent(event);
          } catch {
            /* Logging must not break time synchronization. */
          }
        };
        const servers = ntpServers(env.NTP_SERVERS);
        const misconfigured = servers.length === 0;
        const reportFailure = !misconfigured || !reportedMisconfiguration;
        reportedMisconfiguration = misconfigured;
        for (const host of servers) {
          try {
            attempts++;
            cached = await query(host);
            emit({ status: 'ok', source: host, attempts, durationMs: monotonic() - started });
            return;
          } catch {
            /* try the next configured source */
          }
        }
        failedAt = monotonic();
        if (reportFailure)
          emit({
            status: misconfigured ? 'misconfigured' : 'unavailable',
            attempts,
            durationMs: failedAt - started,
          });
        throw new Error('Time source unavailable.');
      })().finally(() => {
        pending = null;
      });
    }
    if (pending) await pending;
    const age = monotonic() - cached.at;
    return {
      unixMs: cached.unixMs + age,
      source: cached.source,
      protocol: 'NTP',
      sampleAgeMs: age,
      uncertaintyMs: cached.uncertaintyMs + age * 0.00005,
      stratum: cached.stratum,
    };
  };
}

// Log only service diagnostics. Never include request bodies, headers, or readings.
export function timeLog(event, write = (line) => console.info(line), env = process.env) {
  const record = {
    event: 'ntp.sync',
    timestamp: new Date().toISOString(),
    version: pkg.version,
    commit: process.env.VERCEL_GIT_COMMIT_SHA || null,
    status: ['ok', 'misconfigured'].includes(event.status) ? event.status : 'unavailable',
    source: ntpServers(env.NTP_SERVERS).includes(event.source) ? event.source : null,
    attempts: Number.isInteger(event.attempts) ? event.attempts : null,
    durationMs: Number.isFinite(event.durationMs) ? Math.round(event.durationMs) : null,
  };
  write(JSON.stringify(record));
}
