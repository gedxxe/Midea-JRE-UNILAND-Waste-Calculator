import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { APP_ROUTES, routeForPath } from '../routes.js';
import { pageViewFilter, analyticsPaths } from '../analytics.js';
import { RUNTIME_FILES } from '../scripts/assets.mjs';
import { createLocalServer, stopOnSignal } from '../scripts/local-server.mjs';
import { EventEmitter, once } from 'node:events';
import { Agent, get } from 'node:http';
import { connect } from 'node:net';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from '../scripts/migrations.mjs';
import { createTimeService, timeLog } from '../server/ntp.js';
import { createDraft } from '../engine.js';
import { restoreDrafts } from '../storage.js';
import { setLanguage, t } from '../i18n/index.js';
import { catalog } from '../i18n/catalog.js';
import { Readable } from 'node:stream';
import { securityFindings } from '../scripts/security-rules.mjs';
import { readBody, endpoint } from '../server/http.js';
import { fileURLToPath } from 'node:url';
import { usersHandler } from '../server/auth-handlers.js';
import { analyticsBuildConfig, analyticsMarkup } from '../scripts/analytics-config.mjs';
import { counterSlots, counterTrend, stepBetween, nextClockSecond } from '../ui/counter.js';

test('only fixed application paths resolve; rewrites never swallow API or private files', () => {
  const expected = APP_ROUTES.filter((route) => route.path !== '/').flatMap((route) => [
    route.path,
    route.path + '/',
  ]);
  const config = JSON.parse(fs.readFileSync('vercel.json', 'utf8'));
  const pages = config.rewrites.filter((rule) => rule.destination === '/index.html');
  assert.deepEqual(pages.map((rule) => rule.source).sort(), expected.sort());
  assert.deepEqual(
    config.rewrites.filter((rule) => rule.destination !== '/index.html'),
    [{ source: '/api/iot-gateways', destination: '/api/iot-gateway?gateway_admin=1' }],
  );
  assert.ok(Object.keys(config.functions).length <= 12);
  for (const route of APP_ROUTES) {
    assert.equal(routeForPath(route.path), route);
    if (route.path !== '/') assert.equal(routeForPath(route.path + '/'), route);
  }
  assert.equal(routeForPath('/index.html').view, 'welcome');
  for (const path of [
    null,
    {},
    '/api/auth',
    '/server/auth.js',
    '/.env.local',
    '/app/unknown',
    '/app/history/report',
    '/app//',
    '/%61pp',
    '//evil.example',
    '/app?user=x',
  ])
    assert.equal(routeForPath(path), null);
});

test('application routes never expand production pageview collection', () => {
  const origin = 'https://energy.example.test';
  const filter = pageViewFilter(origin);
  for (const route of APP_ROUTES.filter((route) => route.path !== '/'))
    assert.equal(filter({ type: 'pageview', url: origin + route.path }), null);
  assert.deepEqual(filter({ type: 'pageview', url: origin + '/' }), {
    type: 'pageview',
    url: origin + '/',
  });
});

test('the local server handles unexpected throws with a sanitized 500 and stays up', async () => {
  const server = createLocalServer({
    handlers: new Map([
      [
        '/api/test',
        async (_req, res) => {
          res.setHeader('Cache-Control', 'public');
          throw new Error('synthetic private details');
        },
      ],
    ]),
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    const failure = await fetch(origin + '/api/test');
    assert.equal(failure.status, 500);
    assert.match(failure.headers.get('cache-control'), /no-store/);
    assert.ok(failure.headers.has('content-security-policy'));
    assert.deepEqual(await failure.json(), { error: 'INTERNAL_SERVER_ERROR' });
    const home = await fetch(origin + '/app');
    assert.equal(home.status, 200);
    assert.equal(home.headers.get('cache-control'), 'no-store');
    await home.text();
    const malformed = await new Promise((resolve, reject) =>
      get({ port: server.address().port, path: '//' }, resolve).on('error', reject),
    );
    malformed.resume();
    assert.equal(malformed.statusCode, 400);
    const unknown = await fetch(origin + '/.private/iot/file');
    assert.equal(unknown.status, 404);
    await unknown.text();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('the build hash and the secret scan cover every server file and migration', async () => {
  // This file runs only from the maintenance script, not in the server.
  const known = new Set([...RUNTIME_FILES, 'server/history-import.js']);
  const missing = [];
  for (const folder of ['api', 'server', 'migrations'])
    for (const name of await readdir(folder))
      if (!known.has(folder + '/' + name)) missing.push(folder + '/' + name);
  assert.deepEqual(missing, []);
});

test('the built site keeps the files of its start and lets a browser check them again', async () => {
  const dist = await mkdtemp(join(tmpdir(), 'meter-dist-'));
  await writeFile(join(dist, 'app.js'), 'first build');
  const server = createLocalServer({ built: true, dist });
  await writeFile(join(dist, 'app.js'), 'second build');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const url = 'http://127.0.0.1:' + server.address().port + '/app.js';
    const first = await fetch(url);
    assert.equal(await first.text(), 'first build');
    assert.equal(first.headers.get('cache-control'), 'no-cache');
    const again = (tag) => fetch(url, { headers: { 'If-None-Match': tag } });
    const same = await again(first.headers.get('etag'));
    assert.deepEqual([same.status, await same.text()], [304, '']);
    const other = await again('"older"');
    assert.deepEqual([other.status, await other.text()], [200, 'first build']);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dist, { recursive: true });
  }
});

test('a stop finishes the open request, takes no new one and has a limit', async () => {
  for (const hangs of [false, true]) {
    const signals = new EventEmitter();
    const arrived = new EventEmitter();
    let finish;
    const server = createLocalServer({
      handlers: new Map([
        ['/api/slow', (_req, res) => (arrived.emit('request'), (finish = () => res.end('saved')))],
      ]),
    });
    const stopped = new Promise((exit) => stopOnSignal(server, { signals, exit, limit: 200 }));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const options = { port: server.address().port, path: '/api/slow', agent: new Agent() };
    options.agent.keepAlive = true;
    const answer = new Promise((resolve) => {
      get(options, async (res) => resolve((await res.toArray()).join(''))).on('error', () =>
        resolve('cut'),
      );
    });
    await once(arrived, 'request');
    const start = performance.now();
    signals.emit('SIGTERM');
    await assert.rejects(fetch('http://127.0.0.1:' + options.port + '/app'));
    if (!hangs) finish();
    assert.equal(await stopped, hangs ? 1 : 0);
    if (!hangs) assert.equal(await answer, 'saved');
    assert.ok(performance.now() - start < 1500);
    options.agent.destroy();
    server.closeAllConnections();
  }
});

test('the same stop signal twice at once does not cut the open request, a later one does', async () => {
  for (const [wait, code, text] of [
    [5, 0, 'saved'],
    [1100, 1, 'cut'],
  ]) {
    const signals = new EventEmitter();
    let finish;
    const arrived = new Promise((resolve) => (finish = resolve));
    const server = createLocalServer({
      handlers: new Map([
        ['/api/slow', (_req, res) => (finish(), setTimeout(() => res.end('saved'), 1600))],
      ]),
    });
    const stopped = new Promise((resolve) =>
      stopOnSignal(server, {
        signals,
        exit: (value) => {
          server.closeAllConnections();
          resolve(value);
        },
      }),
    );
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const answer = fetch('http://127.0.0.1:' + server.address().port + '/api/slow').then(
      (res) => res.text(),
      () => 'cut',
    );
    await arrived;
    signals.emit('SIGINT');
    await new Promise((resolve) => setTimeout(resolve, wait));
    signals.emit('SIGINT');
    assert.deepEqual([await stopped, await answer], [code, text]);
  }
});

test('a start with half a build stops with a message instead of serving it', async () => {
  const dist = await mkdtemp(join(tmpdir(), 'meter-dist-'));
  try {
    await writeFile(join(dist, 'index.html'), 'page');
    assert.throws(
      () => createLocalServer({ built: true, complete: true, dist }),
      /The build is incomplete: .+ is missing\. Run npm run build, then start again\./,
    );
  } finally {
    await rm(dist, { recursive: true });
  }
});

test('a connection without a request does not delay the stop', async () => {
  const signals = new EventEmitter();
  const server = createLocalServer();
  const stopped = new Promise((exit) => stopOnSignal(server, { signals, exit, limit: 1500 }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const socket = connect(server.address().port, '127.0.0.1');
  socket.on('error', () => {});
  await once(server, 'connection');
  signals.emit('SIGTERM');
  try {
    assert.equal(await stopped, 0);
  } finally {
    socket.destroy();
    server.closeAllConnections();
  }
});

test('start rejects non-loopback binds without an explicit application origin', () => {
  const result = spawnSync(process.execPath, ['scripts/dev.mjs', '--start'], {
    encoding: 'utf8',
    env: { ...process.env, HOST: '192.0.2.10', APP_ORIGIN: '', METER_ENV_FILE: '' },
    timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /APP_ORIGIN is required/);
});

test('all fifty sign-in greetings have three localized lines, intact emoji and distinct copy', () => {
  const keys = Object.keys(catalog).filter((key) => /^signinGreeting\d+$/.test(key));
  assert.equal(keys.length, 50);
  for (const language of [0, 1, 2]) {
    const copies = keys.map((key) => catalog[key][language]);
    assert.equal(new Set(copies).size, 50);
    for (const copy of copies) {
      assert.equal(copy.split('\n').length, 3);
      assert.ok(copy.split('\n').every((line) => line.trim() && [...line].length <= 55));
      assert.match(copy, /👋/u);
      assert.doesNotMatch(copy, /[<>]/);
    }
  }
  assert.match(catalog.signinGreeting01[0], /ENGINEERS CAN’T BE TIRED, RIGHT\? 😂/);
  assert.match(catalog.signinGreeting02[0], /READY WHEN YOU ARE 😊/);
});

test('interface text groups never replace each other and every text is used', async () => {
  const groups = await Promise.all(
    ['accounts', 'entry', 'graphs'].map((name) => import(`../i18n/${name}.js`)),
  );
  const own = [...fs.readFileSync('i18n/catalog.js', 'utf8').matchAll(/^ {2}(\w+): \[/gm)];
  const keys = groups
    .flatMap((group) => Object.entries(group))
    .filter(([name]) => name.endsWith('Messages'))
    .flatMap(([, messages]) => Object.keys(messages))
    .concat(own.map((match) => match[1]));
  assert.deepEqual(
    keys.filter((key, index) => keys.indexOf(key) !== index),
    [],
  );
  assert.equal(new Set(keys).size, Object.keys(catalog).length);
  // t('error_' + code) and the numbered greetings are built from parts.
  const code = ['index.html', 'i18n/index.js', ...fs.readdirSync('ui').map((name) => 'ui/' + name)]
    .concat(fs.readdirSync('.').filter((name) => name.endsWith('.js')))
    .map((name) => fs.readFileSync(name, 'utf8'))
    .join('\n');
  const quoted = new Set([...code.matchAll(/['"`](\w+)['"`]/g)].map((match) => match[1]));
  // ui/utilities.js shows the Water errors with the airFlow texts for the Air Compressor.
  for (const key of ['waterIncomplete', 'waterInvalid', 'waterDecreased']) {
    const flow = key.replace('water', 'airFlow');
    assert.ok(quoted.has(key) && catalog[flow], flow);
    quoted.add(flow);
  }
  assert.deepEqual(
    keys.filter((key) => !/^(error_|signinGreeting)/.test(key) && !quoted.has(key)),
    [],
  );
});

test('unknown language falls back to English; placeholders remain plain text', () => {
  assert.equal(setLanguage('unsupported'), 'en');
  assert.equal(
    t('cleared', { plant: '<script>test</script>' }),
    '<script>test</script> readings cleared. You can undo this change.',
  );
  setLanguage('zh-CN');
  assert.equal(t('save'), '保存草稿');
  setLanguage('id');
  assert.equal(t('save'), 'Simpan draft');
  setLanguage('en');
});

test('corrupt persisted warning coordinates cannot break table navigation', () => {
  const drafts = { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND') };
  drafts.JRE.importIssues = [
    null,
    { code: 'RATIO_MISMATCH', message: 'bad', rowIndex: 999, meterIndex: 0 },
    { code: 'RATIO_MISMATCH', message: 'bad', rowIndex: 0, meterIndex: 99 },
    { code: 'RATIO_MISMATCH', message: 'valid', rowIndex: 0, meterIndex: 0 },
  ];
  const restored = restoreDrafts(JSON.stringify({ version: 4, drafts }));
  assert.equal(restored.JRE.importIssues.length, 1);
  assert.equal(restored.JRE.importIssues[0].message, 'valid');
  drafts.JRE.importIssues = { bad: true };
  assert.deepEqual(restoreDrafts(JSON.stringify({ version: 4, drafts })).JRE.importIssues, []);
});

test('NTP emits one refresh event for concurrent/cache requests and records fallback', async () => {
  const events = [];
  let now = 1000;
  const getTime = createTimeService({
    monotonic: () => now,
    onEvent: (event) => events.push(event),
    query: async (host) => {
      if (host === 'time.cloudflare.com') throw new Error('failure');
      return { unixMs: 100000, at: now, source: host, uncertaintyMs: 1, stratum: 2 };
    },
  });
  await Promise.all([getTime(), getTime()]);
  await getTime();
  assert.deepEqual(events, [
    { status: 'ok', source: 'time.google.com', attempts: 2, durationMs: 0 },
  ]);
  now += 61000;
  await getTime();
  assert.equal(events.length, 2);
});

test('NTP logs failure once during cooldown and survives logger errors', async () => {
  const events = [];
  const getTime = createTimeService({
    monotonic: () => 1000,
    onEvent: (event) => events.push(event),
    query: async () => {
      throw new Error('offline');
    },
  });
  await assert.rejects(getTime());
  await assert.rejects(getTime());
  assert.equal(events.length, 1);
  assert.equal(events[0].status, 'unavailable');
  const healthy = createTimeService({
    monotonic: () => 1,
    onEvent: () => {
      throw new Error('log failed');
    },
    query: async (source) => ({ unixMs: 100000, at: 1, source, uncertaintyMs: 1, stratum: 2 }),
  });
  assert.equal((await healthy()).protocol, 'NTP');
});

test('structured logs allow only service metadata, never readings or raw errors', () => {
  let line = '';
  timeLog(
    {
      status: 'ok',
      source: 'time.cloudflare.com',
      attempts: 1,
      durationMs: 42.3,
      readings: 'PRIVATE_DATA',
      error: 'SECRET',
    },
    (value) => {
      line = value;
    },
  );
  const log = JSON.parse(line);
  assert.equal(log.event, 'ntp.sync');
  assert.equal(log.durationMs, 42);
  assert.ok(log.version.endsWith('-alpha'));
  assert.doesNotMatch(line, /PRIVATE_DATA|SECRET|readings|error/);
});

test('the migration runner includes every SQL migration, executes it once and checks saved checksums', async () => {
  const directory = new URL('../migrations/', import.meta.url);
  const expected = (await readdir(directory)).filter((file) => file.endsWith('.sql')).sort();
  assert.ok(expected.length > 0);
  const applied = new Map(),
    statements = [],
    lifecycle = [];
  const client = {
    async query(sql, params) {
      if (sql.startsWith('SELECT checksum'))
        return { rows: applied.has(params[0]) ? [{ checksum: applied.get(params[0]) }] : [] };
      if (sql.startsWith('INSERT INTO meter_app.migrations')) applied.set(...params);
      else statements.push(sql);
      return { rows: [] };
    },
    release() {
      lifecycle.push('release');
    },
  };
  const database = { connect: async () => client };
  assert.deepEqual(await migrate(database), expected);
  for (const file of expected) {
    const sql = await readFile(new URL(file, directory), 'utf8');
    assert.equal(statements.filter((s) => s === sql).length, 1, file);
    assert.match(applied.get(file), /^[a-f0-9]{64}$/);
  }
  const count = statements.length;
  assert.deepEqual(await migrate(database), []);
  assert.equal(
    statements.slice(count).some((s) => /CREATE FUNCTION|CREATE TRIGGER/.test(s)),
    false,
  );
  assert.equal(lifecycle.length, 2);
  const changed = expected.at(-1);
  applied.set(changed, 'different-checksum');
  await assert.rejects(
    migrate(database),
    (error) => error.message === 'Applied migration changed: ' + changed,
  );
  assert.equal(statements.at(-1), 'ROLLBACK');
  assert.equal(lifecycle.length, 3);
});

test('account administration fails closed before database access when the auth secret is absent or weak', async (t) => {
  t.mock.method(console, 'error', () => {});
  for (const secret of [undefined, 'short']) {
    let accessed = false;
    const response = {
      setHeader() {},
      end(raw) {
        this.body = JSON.parse(raw);
      },
    };
    await usersHandler(
      () => {
        accessed = true;
      },
      { AUTH_SECRET: secret },
    )({ method: 'GET', headers: {} }, response);
    assert.equal(accessed, false);
    assert.equal(response.statusCode, 503);
    assert.equal(response.body.error, 'NOT_CONFIGURED');
  }
});

test('deployment secret checks work without Git and without reading local environment files', () => {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'path'),
  );
  env.PATH = '';
  const output = execFileSync(
    process.execPath,
    [fileURLToPath(new URL('../scripts/security-check.mjs', import.meta.url)), '--build'],
    { env, encoding: 'utf8' },
  );
  assert.match(output, /Secret guard passed for deployment runtime files/);
});

test('secret guard blocks private files and recognizable credentials without treating local test URLs as production', () => {
  for (const path of [
    '.env.local',
    'nested/.env.production',
    '.admin-setup.local.txt',
    '.private/iot/export.json',
    'nested\\.vercel\\iot\\export.json',
    'private.pem',
  ])
    assert.ok(securityFindings(path, '').includes('private-file'));
  for (const content of [
    'npg_' + 'a'.repeat(24),
    'AUTH_SECRET=' + 'c'.repeat(48),
    'ghp_' + 'b'.repeat(36),
    '<!-- ' + 'AKIA' + 'A'.repeat(16) + ' -->',
    '// ' + 'AIza' + 'a'.repeat(35),
    'notes: ' + 'sk-' + 'a'.repeat(48),
    'token=' + 'npm_' + 'a'.repeat(36),
    'token=' + 'vcp_' + 'a'.repeat(32),
    'API_KEY=' + '"' + 'a'.repeat(24) + '"',
    'redis' + '://user:synthetic@db.invalid/app',
    '-----BEGIN ' + 'PRIVATE KEY-----',
    'postgres' + '://user:synthetic@db.invalid/app',
  ])
    assert.ok(securityFindings('source.js', content).length);
  assert.ok(
    securityFindings('notes.md', ['10', '20', '30', '40'].join('.')).includes('intranet-address'),
  );
  assert.deepEqual(securityFindings('notes.md', 'https://192.0.2.10:8443 and 0.10.20-alpha'), []);
  assert.deepEqual(securityFindings('.env.example', 'DATABASE_URL=\nAUTH_SECRET='), []);
  assert.deepEqual(securityFindings('test.js', 'postgres://user:synthetic@127.0.0.1/app'), []);
  assert.deepEqual(securityFindings('doc.md', 'postgres://user:placeholder@db.example/app'), []);
});

test('JSON body boundary rejects oversized streamed/preparsed bodies, arrays, null and malformed input', async () => {
  for (const body of ['{', 'null', '[]', '"text"'])
    await assert.rejects(readBody({ headers: {}, body }), /INVALID_INPUT/);
  for (const body of ['x'.repeat(65537), { value: '中'.repeat(22000) }])
    await assert.rejects(readBody({ headers: {}, body }), /BODY_TOO_LARGE/);
  const stream = Readable.from([Buffer.alloc(40000), Buffer.alloc(40000)]);
  stream.headers = {};
  await assert.rejects(readBody(stream), /BODY_TOO_LARGE/);
  await assert.rejects(readBody({ headers: { 'content-length': '65537' } }), /BODY_TOO_LARGE/);
  assert.deepEqual(await readBody({ headers: {}, body: '{"valid":true}' }), { valid: true });
});

test('unexpected server errors expose only fixed codes and request IDs, never private error details', async (t) => {
  const logs = [];
  t.mock.method(console, 'error', (line) => logs.push(line));
  const headers = {};
  const res = {
    setHeader: (key, value) => {
      headers[key] = value;
    },
    end: (text) => {
      res.body = JSON.parse(text);
    },
  };
  await endpoint(async () => {
    throw new Error('SYNTHETIC_PRIVATE_DATABASE_DETAIL');
  })({}, res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error, 'SERVICE_UNAVAILABLE');
  assert.equal(headers['Cache-Control'], 'private, no-store');
  assert.equal(headers['X-Request-Id'], res.body.requestId);
  assert.doesNotMatch(JSON.stringify([res.body, logs]), /SYNTHETIC_PRIVATE_DATABASE_DETAIL/);
});

const legacy = { scriptSrc: '/_vercel/insights/script.js', viewEndpoint: '/_vercel/insights/view' };
const production = { VERCEL: '1', VERCEL_ENV: 'production' };

test('analytics is absent from local, CI and preview builds and has a production off switch', () => {
  for (const env of [
    {},
    { CI: 'true' },
    { VERCEL_ENV: 'production' },
    { VERCEL: '1', VERCEL_ENV: 'preview' },
    { VERCEL: '1', VERCEL_ENV: 'development' },
    { ...production, WEB_ANALYTICS: 'off' },
  ]) {
    assert.equal(analyticsBuildConfig(env), null);
    assert.equal(analyticsMarkup(analyticsBuildConfig(env)), '');
  }
  assert.deepEqual(analyticsBuildConfig(production), legacy);
});

test('build publishes only validated intake paths, never other observability configuration', () => {
  const paths = { scriptSrc: '/random-intake/script.js', viewEndpoint: '/random-intake/view' };
  const config = {
    analytics: {
      ...paths,
      dsn: 'PRIVATE_DSN',
      sessionEndpoint: '/private',
      extra: 'PRIVATE_VALUE',
    },
    secret: 'PRIVATE_SECRET',
  };
  const result = analyticsBuildConfig({
    ...production,
    VERCEL_OBSERVABILITY_CLIENT_CONFIG: JSON.stringify(config),
  });
  assert.deepEqual(result, paths);
  const markup = analyticsMarkup(result);
  assert.doesNotMatch(markup, /PRIVATE|sessionEndpoint|dsn|secret/);
  assert.match(markup, /random-intake/);
  for (const value of ['not JSON', '{}', '{"analytics":null}']) {
    assert.equal(
      analyticsBuildConfig({ ...production, VERCEL_OBSERVABILITY_CLIENT_CONFIG: value }),
      null,
    );
  }
});

test('intake configuration fails closed on external, encoded, mismatched and injected paths', () => {
  for (const src of [
    '//evil.example/script.js',
    'https://evil.example/script.js',
    '/a/../script.js',
    '/%2f/script.js',
    '/a/script.js?token=secret',
    '/a/script.js#secret',
    '/a/" onload="bad/script.js',
    '/a\\script.js',
    '/a/script.js/',
  ]) {
    assert.equal(analyticsPaths({ scriptSrc: src, viewEndpoint: '/a/view' }), null);
  }
  assert.equal(analyticsPaths({ ...legacy, viewEndpoint: 'https://evil.example/view' }), null);
  for (const config of [null, [], 'text', { ...legacy, viewEndpoint: '/wrong/view' }]) {
    assert.equal(analyticsPaths(config), null);
    assert.equal(analyticsMarkup(config), '');
  }
});

test('only one root pageview passes, without URL secrets, payloads or custom events', () => {
  const origin = 'https://energy.example.test';
  const filter = pageViewFilter(origin);
  for (const event of [
    null,
    {},
    { type: 'event', url: origin + '/', payload: { username: 'PRIVATE_USER' } },
    { type: 'pageview', url: 'invalid' },
    { type: 'pageview', url: 'https://evil.example/' },
    { type: 'pageview', url: origin + '/users/PRIVATE_USER' },
  ]) {
    assert.equal(filter(event), null);
  }
  const safe = filter({
    type: 'pageview',
    url: origin + '/index.html?username=PRIVATE_USER&reading=12345#PRIVATE_TOKEN',
    payload: { password: 'PRIVATE_PASSWORD' },
    __cdp: { account: 'PRIVATE_ACCOUNT' },
  });
  assert.deepEqual(safe, { type: 'pageview', url: origin + '/' });
  assert.doesNotMatch(JSON.stringify(safe), /PRIVATE|12345|payload|__cdp/);
  assert.equal(filter({ type: 'pageview', url: origin + '/' }), null);
});

test('dashboard counter preserves signed exact decimal text and units beyond Number precision', () => {
  for (const text of [
    '+999999999999999999.99999999 kWh',
    '-1870.34 kWh',
    '24081.00',
    '0.00',
    '0.00000001 MWh',
  ]) {
    assert.equal(
      counterSlots(text)
        .map((s) => s.text)
        .join(''),
      text,
    );
  }
  assert.equal(counterTrend('999999999999999999.99999998', '999999999999999999.99999999'), 'up');
  assert.equal(counterTrend('1.00000001', '1.00000000'), 'down');
  assert.equal(counterTrend('0001.00', '1.0000'), 'shortest');
});

test('counter keeps unknown, malformed and oversized labels static instead of inventing zero', () => {
  for (const text of ['-', '--:--:--', '', 'NaN', '1e9', '1,234', '1.2.3', '9'.repeat(101)])
    assert.equal(counterSlots(text), null);
});

test('clock rolls one true second through minute and midnight carry; jumps snap', () => {
  assert.ok(nextClockSecond('08:07:59', '08:08:00'));
  assert.ok(nextClockSecond('23:59:59', '00:00:00'));
  for (const pair of [
    ['08:00:00', '09:00:00'],
    ['08:00:00', '07:59:59'],
    ['24:00:00', '00:00:01'],
  ])
    assert.equal(nextClockSecond(...pair), false);
  assert.equal(
    counterSlots('08:07:33', true)
      .map((s) => s.text)
      .join(''),
    '08:07:33',
  );
});

test('digit carry travels through 9 to 0 without a long reverse spin', () => {
  assert.equal(stepBetween(9, 0, 'up'), 1);
  assert.equal(stepBetween(0, 9, 'down'), -1);
  assert.equal(stepBetween(9, 0, 'shortest'), 1);
});
test('idle connections stay open longer than in the proxy in front of the server', () => {
  // Caddy keeps them for 2 minutes. If the server closes first, a save can meet the closing
  // connection and the proxy answers 502.
  assert.ok(createLocalServer().keepAliveTimeout > 120000);
});
