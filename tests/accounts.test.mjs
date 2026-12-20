import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hashPassword,
  verifyPassword,
  username,
  tokenHash,
  secretToken,
} from '../server/password.js';
import { sessionCookie, readToken, clientAddress } from '../server/auth.js';
import { appOrigin, checkOrigin } from '../server/http.js';
import { reportSnapshot } from '../server/report-data.js';
import { exampleDraft } from '../examples.js';
import { createPool } from '../server/db.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
