import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hashPassword,
  verifyPassword,
  username,
  tokenHash,
  secretToken,
  sessionCookie,
  readToken,
  clientAddress,
} from '../server/auth.js';
import { appOrigin, checkOrigin } from '../server/http.js';
import { reportSnapshot } from '../server/report-data.js';
import { exampleDraft } from '../examples.js';
import { createDraft } from '../engine.js';
import { createPool, transaction } from '../server/db.js';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateHistory } from '../server/history-import.js';
import { graphRecords, graphSegments } from '../graph-data.js';
import dgram from 'node:dgram';
import dns from 'node:dns';
import {
  decodeReply,
  writeTimestamp,
  readTimestamp,
  queryNtp,
  createTimeService,
  ntpServers,
  timeLog,
} from '../server/ntp.js';
import { NetworkClock, wibDate } from '../clock.js';
import time from '../api/time.js';

test('password hashing uses salted Argon2id and accepts long passphrases without trimming', async () => {
  const password = '  fifteen character passphrase 中文  ';
  const a = await hashPassword(password);
  const b = await hashPassword(password);
  assert.match(a, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.notEqual(a, b);
  assert.equal(await verifyPassword(a, password), true);
  assert.equal(await verifyPassword(a, password.trim()), false);
  assert.throws(() => hashPassword('short'), /INVALID_PASSWORD/);
  assert.equal(username(' POWER-ENGINEER '), 'power-engineer');
  assert.throws(() => username('../admin'), /INVALID_USERNAME/);
});
test('sign-in works again after the comparison hash failed once', async () => {
  const { dummyHash } = await import('../server/auth.js?fresh');
  await assert.rejects(
    dummyHash(() => Promise.reject(Error('out of memory'))),
    /out of memory/,
  );
  const encoded = await dummyHash();
  assert.match(encoded, /^\$argon2id\$/);
  assert.equal(await dummyHash(), encoded);
});
test('production sessions are secure host-only cookies and duplicate or malformed cookies are rejected', () => {
  const token = secretToken();
  const cookie = sessionCookie('https://meter.example', token);
  assert.match(cookie, /^__Host-meter_session=/);
  assert.match(cookie, /HttpOnly; SameSite=Strict; Max-Age=28800; Secure/);
  assert.doesNotMatch(cookie, /Domain=/);
  assert.notEqual(tokenHash(token), token);
  assert.equal(readToken({ headers: { cookie } }, 'https://meter.example'), token);
  assert.equal(
    readToken(
      { headers: { cookie: cookie + '; __Host-meter_session=' + token } },
      'https://meter.example',
    ),
    null,
  );
  assert.equal(
    readToken({ headers: { cookie: '__Host-meter_session=bad' } }, 'https://meter.example'),
    null,
  );
});
test('origin and proxy handling cannot be overridden by request Host or X-Forwarded-For', () => {
  assert.equal(appOrigin({ APP_ORIGIN: 'https://meter.example' }), 'https://meter.example');
  assert.throws(() => appOrigin({ APP_ORIGIN: 'http://public.example' }), /NOT_CONFIGURED/);
  assert.throws(
    () =>
      checkOrigin(
        { headers: { origin: 'https://evil.example', 'content-type': 'application/json' } },
        'https://meter.example',
      ),
    /ORIGIN_REJECTED/,
  );
  assert.throws(
    () =>
      checkOrigin(
        { headers: { origin: 'https://meter.example', 'content-type': 'text/plain' } },
        'https://meter.example',
      ),
    /JSON_REQUIRED/,
  );
  assert.equal(
    clientAddress(
      { headers: { 'x-forwarded-for': '1.2.3.4' }, socket: { remoteAddress: '127.0.0.1' } },
      {},
    ),
    '127.0.0.1',
  );
  assert.equal(
    clientAddress(
      { headers: { 'x-forwarded-for': '1.2.3.4', 'x-vercel-forwarded-for': '203.0.113.1' } },
      { VERCEL: '1' },
    ),
    '203.0.113.1',
  );
});
test('only an opted-in loopback peer can supply the last forwarded address', () => {
  const env = { TRUSTED_PROXY: 'loopback' };
  const req = (remoteAddress, forwarded) => ({
    socket: { remoteAddress },
    headers: {
      'x-forwarded-for': forwarded,
      'x-vercel-forwarded-for': '203.0.113.10, 203.0.113.11',
    },
  });
  const chain = '192.0.2.10, invalid, 198.51.100.20';
  for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    assert.equal(clientAddress(req(address, chain), env), '198.51.100.20');
    assert.equal(clientAddress(req(address, chain), {}), address);
    assert.equal(clientAddress(req(address, undefined), env), address);
  }
  assert.equal(clientAddress(req('192.0.2.30', chain), env), '192.0.2.30');
  for (const forwarded of ['invalid', '203.0.113.9, garbage', '203.0.113.9,'])
    assert.equal(clientAddress(req('127.0.0.1', forwarded), env), 'unknown');
  assert.equal(clientAddress(req('invalid', chain), env), 'unknown');
  assert.equal(clientAddress(req('127.0.0.1', chain), { ...env, VERCEL: '1' }), '203.0.113.10');
});

test('a transaction destroys a connection that cannot roll back and keeps the first error', async () => {
  for (const answers of [true, false]) {
    let released;
    const client = {
      query: async (sql) => {
        if (sql === 'ROLLBACK' && !answers) throw new Error('Query read timeout');
      },
      release: (destroy) => (released = destroy),
    };
    const run = async () => {
      throw new Error('first');
    };
    await assert.rejects(transaction({ connect: async () => client }, run), /^Error: first$/);
    assert.equal(released, !answers);
  }
});

test('database TLS verifies remote peers and requires explicit consent for plaintext off loopback', async () => {
  const local = 'postgres://127.0.0.1/app';
  const remote = 'postgres://db.example/app';
  const verified = { rejectUnauthorized: true };
  async function ssl(url, env) {
    const pool = createPool(url, env);
    try {
      return pool.options.ssl;
    } finally {
      await pool.end();
    }
  }
  assert.equal(await ssl(local, {}), false);
  assert.deepEqual(await ssl(remote, {}), verified);
  assert.deepEqual(await ssl(local, { DATABASE_SSL: 'require' }), verified);
  assert.equal(await ssl(local, { DATABASE_SSL: 'disable' }), false);
  assert.throws(() => createPool(remote, { DATABASE_SSL: 'disable' }), /ALLOW_INSECURE_LAN/);
  assert.throws(() => createPool(remote, { DATABASE_SSL: 'prefer' }), /require or disable/);
  assert.throws(
    () => createPool(local + '?host=localhost&host=db.example', { DATABASE_SSL: 'disable' }),
    /ALLOW_INSECURE_LAN/,
  );
  assert.equal(
    await ssl(remote, { DATABASE_SSL: 'disable', DATABASE_SSL_ALLOW_INSECURE_LAN: '1' }),
    false,
  );
  const pool = createPool(
    remote + '?ssl=0&sslmode=disable&sslrootcert=example.pem&sslnegotiation=direct',
    {},
  );
  try {
    assert.deepEqual(pool.options.ssl, verified);
    assert.equal(new URL(pool.options.connectionString).search, '');
  } finally {
    await pool.end();
  }
});

test('database private CA file is read only for verified TLS', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'meter-ca-test-'));
  const file = join(temp, 'ca.fixture');
  try {
    const ca = 'synthetic CA bytes';
    await writeFile(file, ca);
    const env = { DATABASE_SSL_CA_FILE: file };
    const pool = createPool('postgres://127.0.0.1/app', env);
    try {
      assert.deepEqual(pool.options.ssl, { rejectUnauthorized: true, ca });
    } finally {
      await pool.end();
    }
    assert.throws(
      () => createPool('postgres://127.0.0.1/app', { ...env, DATABASE_SSL: 'disable' }),
      /requires database TLS/,
    );
    assert.throws(
      () =>
        createPool('postgres://db.example/app', { DATABASE_SSL_CA_FILE: join(temp, 'missing') }),
      /CA_FILE could not be read/,
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('server snapshots recalculate official factors, preserve exact raw readings, and reject malformed reports', () => {
  const draft = exampleDraft('UNILAND');
  draft.rows[0].factor = 999999;
  draft.reportText = 'FORGED';
  const snapshot = reportSnapshot(draft);
  assert.doesNotMatch(snapshot.output.reportText, /FORGED/);
  assert.equal(snapshot.draft.rows[1].start[0], draft.rows[1].start[0]);
  assert.equal(snapshot.draft.rows[0].factor, undefined);
  draft.rows[0].end[0] = '';
  assert.throws(() => reportSnapshot(draft), /INCOMPLETE_REPORT/);
  draft.rows = [];
  assert.throws(() => reportSnapshot(draft), /INVALID_REPORT/);
});

const input = () => ({
  version: 1,
  sourceName: 'synthetic.xlsx',
  sourceSha256: 'a'.repeat(64),
  records: [
    {
      plant: 'JRE',
      startDate: '2026-09-01',
      endDate: '2026-09-03',
      values: { w0: 12, w1: 0, w5: null, w6: null, w7: 4 },
      sheet: 'JRE',
      row: 4,
      range: 'C4:T4',
    },
  ],
});
test('history preserves period totals, zero and missing components without manufacturing meter readings', () => {
  const result = validateHistory(input());
  assert.equal(result.records[0].values.w0, 12);
  assert.equal(result.records[0].values.w1, 0);
  assert.equal(result.records[0].values.w5, null);
  assert.equal(result.records[0].endDate, '2026-09-03');
  assert.equal(result.records[0].draft, undefined);
});
test('history rejects invalid values, foreign metrics, overlapping rows and incomplete group totals before import', () => {
  for (const patch of [
    { w0: -1 },
    { w0: Infinity },
    { w0: '12' },
    { r0: 12 },
    { w5: 0, w6: null, w7: 0 },
  ]) {
    const data = input();
    data.records[0].values = patch;
    assert.throws(() => validateHistory(data));
  }
  const data = input();
  data.records.push({ ...data.records[0], startDate: '2026-09-02' });
  assert.throws(() => validateHistory(data), /OVERLAPPING_IMPORT_ROWS/);
});
test('saved reports take precedence over imported periods without hiding the saved report', () => {
  const h = (id, start, end) => ({
    id,
    start_date: start,
    end_date: end,
    metric_values: { w0: 12 },
    source_name: 'synthetic.xlsx',
    source_sheet: 'JRE',
    source_range: 'C4:T4',
  });
  const rows = graphRecords(
    [
      {
        id: 'r',
        revision: 2,
        start_date: '2026-09-02',
        end_date: '2026-09-03',
        snapshot: reportSnapshot(exampleDraft('JRE')),
      },
    ],
    'JRE',
    [h('h', '2026-09-01', '2026-09-03'), h('next', '2026-09-03', '2026-09-04')],
  );
  assert.equal(rows.find((r) => r.id === 'h').superseded, true);
  assert.equal(rows.find((r) => r.id === 'r').overlap, false);
  assert.equal(rows.find((r) => r.id === 'next').superseded, false);
  assert.deepEqual(
    graphSegments(rows, 'w0')
      .flat()
      .map((r) => r.id),
    ['r', 'next'],
  );
  assert.equal(rows.find((r) => r.id === 'next').values.r0, null);
});

function packet(unixMs = 1790000000000) {
  const request = Buffer.alloc(48);
  writeTimestamp(request, 40, unixMs);
  const reply = Buffer.alloc(48);
  reply[0] = 0x24;
  reply[1] = 2;
  request.copy(reply, 24, 40, 48);
  writeTimestamp(reply, 32, unixMs + 10);
  writeTimestamp(reply, 40, unixMs + 12);
  return { request, reply, unixMs };
}
test('NTP timestamp eras work before and after the 2036 wraparound', () => {
  for (const date of ['2026-09-16T01:00:00.125Z', '2037-09-16T01:00:00.125Z']) {
    const value = Date.parse(date);
    const buf = Buffer.alloc(8);
    writeTimestamp(buf, 0, value);
    assert.ok(Math.abs(readTimestamp(buf, 0, value) - value) < 0.001);
  }
});
test('NTP reply applies delay compensation and rejects invalid origin, mode and leap states', () => {
  const { request, reply, unixMs } = packet();
  assert.ok(Math.abs(decodeReply(reply, request, 22, unixMs).unixMs - (unixMs + 22)) < 0.001);
  for (const alter of [
    (r) => (r[24] ^= 1),
    (r) => (r[0] = 0xe4),
    (r) => (r[0] = 0x23),
    (r) => (r[1] = 0),
    (r) => (r[1] = 16),
    (r) => r.fill(0, 40, 48),
  ]) {
    const bad = Buffer.from(reply);
    alter(bad);
    assert.throws(() => decodeReply(bad, request, 22, unixMs));
  }
  assert.throws(() => decodeReply(reply.subarray(0, 40), request, 22, unixMs));
});
test('real UDP exchange closes its socket and reads the response', async () => {
  const server = dgram.createSocket('udp4');
  await new Promise((resolve) => server.bind(0, '127.0.0.1', resolve));
  server.on('message', (request, remote) => {
    const reply = Buffer.alloc(48);
    reply[0] = 0x24;
    reply[1] = 2;
    request.copy(reply, 24, 40, 48);
    const now = Date.now();
    writeTimestamp(reply, 32, now);
    writeTimestamp(reply, 40, now);
    server.send(reply, remote.port, remote.address);
  });
  try {
    const sample = await queryNtp('127.0.0.1', { port: server.address().port });
    assert.ok(Math.abs(sample.unixMs - Date.now()) < 100);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
test('NTP timeout rejects and does not leave an open socket', async () => {
  const server = dgram.createSocket('udp4');
  await new Promise((resolve) => server.bind(0, '127.0.0.1', resolve));
  try {
    await assert.rejects(
      queryNtp('127.0.0.1', { port: server.address().port, timeoutMs: 20 }),
      /timeout/,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
test('an NTP host name that cannot be resolved is a refused sample, not an uncaught error', async (t) => {
  const failure = Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
  const lookup = dns.lookup;
  // The socket also looks up its own address; only the server name fails.
  t.mock.method(dns, 'lookup', (host, family, callback) =>
    host === 'ntp.example'
      ? process.nextTick(callback, failure, null, 0)
      : lookup(host, family, callback),
  );
  await assert.rejects(queryNtp('ntp.example'), { code: 'ENOTFOUND' });
});
test('time service deduplicates requests, uses fresh projected cache, and falls back to second provider', async () => {
  let now = 0,
    calls = [];
  const get = createTimeService({
    monotonic: () => now,
    query: async (host) => {
      calls.push(host);
      if (host === 'time.cloudflare.com') throw new Error('offline');
      return { unixMs: 1790000000000, at: now, source: host, uncertaintyMs: 5, stratum: 2 };
    },
  });
  const [a, b] = await Promise.all([get(), get()]);
  assert.equal(a.unixMs, b.unixMs);
  assert.equal(calls.length, 2);
  now = 12000;
  const c = await get();
  assert.equal(c.unixMs, a.unixMs + 12000);
  assert.equal(c.sampleAgeMs, 12000);
  assert.equal(calls.length, 2);
  now = 61000;
  await get();
  assert.equal(calls.length, 4);
});
test('NTP overrides validate the whole list and query at most four sources in order', async () => {
  const hosts = ['ntp.example', '192.0.2.10', 'clock', 'time.example.net'];
  const calls = [];
  const env = { NTP_SERVERS: ' ' + hosts.join(', ') + ', ' };
  const getTime = createTimeService({
    env,
    monotonic: () => 0,
    query: async (source) => {
      calls.push(source);
      if (source !== hosts.at(-1)) throw new Error('offline');
      return { unixMs: 1790000000000, at: 0, source, uncertaintyMs: 1, stratum: 2 };
    },
  });
  assert.equal((await getTime()).source, hosts.at(-1));
  assert.deepEqual(calls, hosts);
  assert.deepEqual(ntpServers(), ['time.cloudflare.com', 'time.google.com']);
  for (const invalid of [
    hosts.join(',') + ',extra',
    'http://ntp.example',
    'ntp.example:123',
    'ntp.example,, 192.0.2.10',
    'ntp.example,,',
    ',',
    ' ',
    'ntp .example',
    '192.0.2.999',
    'ntp_service',
    '-ntp.example',
    '::1',
  ])
    assert.deepEqual(ntpServers(invalid), [], invalid);
});

test('an invalid NTP override makes no queries and logs misconfiguration once without the value', async () => {
  const lines = [];
  const env = { NTP_SERVERS: 'ntp.example:123' };
  let now = 0;
  let queries = 0;
  const getTime = createTimeService({
    env,
    monotonic: () => now,
    query: async () => {
      queries++;
    },
    onEvent: (event) => timeLog(event, (line) => lines.push(line), env),
  });
  await Promise.all([
    assert.rejects(getTime(), /unavailable/i),
    assert.rejects(getTime(), /unavailable/i),
  ]);
  now = 11000;
  await assert.rejects(getTime(), /unavailable/i);
  assert.equal(queries, 0);
  assert.equal(lines.length, 1);
  const log = JSON.parse(lines[0]);
  assert.equal(log.status, 'misconfigured');
  assert.equal(log.attempts, 0);
  assert.equal(log.source, null);
  assert.ok(!lines[0].includes(env.NTP_SERVERS));
});

test('NTP logs only validated sources in the configured list', () => {
  const logSource = (source, NTP_SERVERS) => {
    let recorded;
    timeLog(
      { status: 'ok', source },
      (line) => {
        recorded = JSON.parse(line).source;
      },
      { NTP_SERVERS },
    );
    return recorded;
  };
  assert.equal(logSource('ntp.example', 'ntp.example,192.0.2.10'), 'ntp.example');
  assert.equal(logSource('192.0.2.10', '192.0.2.10'), '192.0.2.10');
  assert.equal(logSource('other.example', 'ntp.example'), null);
  assert.equal(logSource('ntp.example:123', 'ntp.example:123'), null);
});

test('failed time source is never labelled as synchronized', async () => {
  let now = 0;
  const get = createTimeService({
    monotonic: () => now,
    query: async () => {
      throw new Error('unreachable');
    },
  });
  await assert.rejects(get());
  await assert.rejects(get());
  now = 11000;
  await assert.rejects(get());
});
test('browser time chooses minimum RTT, ignores device clock jumps, and expires', async () => {
  let mono = 0,
    wall = 0,
    index = 0;
  const rtts = [100, 20, 60];
  const clock = new NetworkClock({
    monotonic: () => mono,
    wall: () => wall,
    fetcher: async () => {
      const rtt = rtts[index++];
      mono += rtt;
      return {
        ok: true,
        json: async () => ({
          protocol: 'NTP',
          source: 'time.cloudflare.com',
          unixMs: 1790000000000 + mono - rtt / 2,
          sampleAgeMs: 0,
          uncertaintyMs: 1,
        }),
      };
    },
  });
  assert.equal(await clock.sync(), true);
  assert.equal(clock.anchor.rtt, 20);
  assert.equal(clock.synchronized, true);
  const initial = clock.now();
  wall += 864000000;
  mono += 1000;
  assert.equal(clock.now(), initial + 1000);
  mono += 900000;
  assert.equal(clock.synchronized, false);
});
test('failed and malformed API responses cannot silently use the device clock as NTP', async () => {
  const unavailable = new NetworkClock({ fetcher: async () => ({ ok: false }), wall: () => 1234 });
  assert.equal(await unavailable.sync(), false);
  assert.equal(unavailable.synchronized, false);
  assert.equal(unavailable.now(), 1234);
  const malformed = new NetworkClock({
    fetcher: async () => ({ ok: true, json: async () => ({ protocol: 'NTP', unixMs: 'bad' }) }),
  });
  assert.equal(await malformed.sync(), false);
});
test('the browser accepts any NTP host name of the server, but no missing or oversized name', async () => {
  const synchronizes = (source) =>
    new NetworkClock({
      fetcher: async () => ({
        ok: true,
        json: async () => ({
          protocol: 'NTP',
          source,
          unixMs: 1790000000000,
          sampleAgeMs: 0,
          uncertaintyMs: 1,
        }),
      }),
    }).sync();
  for (const source of ['time.google.com', 'ntp.example.test', '192.0.2.1', 'a'.repeat(253)])
    assert.equal(await synchronizes(source), true, source);
  for (const source of [undefined, null, 1, {}, '', '  ', 'a'.repeat(254)])
    assert.equal(await synchronizes(source), false, String(source));
});
test('time endpoint rejects POST and disables all response caches', async () => {
  const headers = {};
  let body = '';
  const response = { setHeader: (k, v) => (headers[k] = v), end: (text) => (body = text) };
  await time({ method: 'POST' }, response);
  assert.equal(response.statusCode, 405);
  assert.equal(headers.Allow, 'GET');
  assert.match(headers['Cache-Control'], /no-store/);
  assert.match(body, /Method not allowed/);
});
test('WIB calendar crosses midnight independently of device timezone', () => {
  assert.equal(wibDate(Date.parse('2026-09-16T16:59:59Z')), '2026-09-16');
  assert.equal(wibDate(Date.parse('2026-09-16T17:00:00Z')), '2026-09-17');
});
// Runs a maintenance script in an empty folder, without the environment of this computer.
async function runScript(name, args, env, files = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'meter-script-'));
  try {
    for (const [file, text] of Object.entries(files)) await writeFile(join(cwd, file), text);
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [join(import.meta.dirname, '../scripts', name), ...args],
      {
        cwd,
        env: { SystemRoot: process.env.SystemRoot, ...env },
        encoding: 'utf8',
        timeout: 20000,
      },
    );
    return { status, output: stdout + stderr, files: await readdir(cwd) };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
test('the device script never prints a connection string that it cannot read', async () => {
  const url = 'postgresql://user:synthetic-word@host:port/db';
  const { status, output } = await runScript(
    'iot-device.mjs',
    ['revoke', '11111111-1111-4111-8111-111111111111', 'd-1'],
    { DATABASE_MIGRATION_URL: url },
  );
  assert.equal(status, 1);
  assert.doesNotMatch(output, /synthetic-word/);
});
test('a failed admin command leaves no empty credentials file that blocks the next one', async () => {
  const { status, files } = await runScript('database.mjs', ['bootstrap', 'example-admin'], {
    DATABASE_URL: 'postgresql://user@127.0.0.1:1/db',
  });
  assert.equal(status, 1);
  assert.deepEqual(files, []);
});
test('a stored period without any value hides neither imported history nor another period', () => {
  // Before 25 October the report of an incomplete period still has Warehouse Lighting: 0.
  const draft = createDraft('JRE', '2026-09-02', '2026-09-05');
  draft.rows[1].start[0] = '5';
  const filled = exampleDraft('JRE');
  Object.assign(filled, { startDate: '2026-09-04', endDate: '2026-09-05' });
  const stored = (id, input) => ({
    id,
    revision: 1,
    start_date: input.startDate,
    end_date: input.endDate,
    autosaved: true,
    snapshot: reportSnapshot(input, { allowPartial: true }),
  });
  const records = graphRecords([stored('r', draft), stored('day', filled)], 'JRE', [
    {
      id: 'h',
      start_date: '2026-09-02',
      end_date: '2026-09-03',
      metric_values: { w0: 12 },
      source_name: 'synthetic.xlsx',
      source_sheet: 'JRE',
      source_range: 'C4:T4',
    },
  ]);
  assert.equal(records.find((r) => r.id === 'r').noValues, true);
  assert.equal(records.find((r) => r.id === 'h').superseded, false);
  assert.deepEqual(
    graphSegments(records, 'w0')
      .flat()
      .map((r) => [r.id, r.value]),
    [
      ['h', 12],
      ['day', 145],
    ],
  );
});
test('a maintenance command uses the database of the shell, not another one from .env.local', async () => {
  // Nothing listens on both ports. The trace shows which one the command tried.
  const contacted = async (env) => {
    const { output } = await runScript('database.mjs', ['cleanup'], env, {
      '.env.local': 'DATABASE_MIGRATION_URL="postgresql://user@127.0.0.1:1/file"\n',
      'trace.cjs': `const net = require('node:net'); const connect = net.Socket.prototype.connect;
        net.Socket.prototype.connect = function (...a) { console.log('port ' + a[0]); return connect.apply(this, a); };`,
    });
    return output.match(/port \d+/)?.[0];
  };
  const trace = { NODE_OPTIONS: '--require ./trace.cjs' };
  const shell = 'postgresql://user@127.0.0.1:2/shell';
  assert.equal(await contacted(trace), 'port 1');
  assert.equal(await contacted({ ...trace, DATABASE_URL: shell }), 'port 2');
  assert.equal(await contacted({ ...trace, DATABASE_MIGRATION_URL: shell }), 'port 2');
});
