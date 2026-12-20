import pkg from '../package.json' with { type: 'json' };
import { ntpServers } from './ntp.js';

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
