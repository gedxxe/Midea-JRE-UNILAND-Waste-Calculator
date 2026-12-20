import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { APP_ROUTES, routeForPath } from '../routes.js';
import { pageViewFilter } from '../analytics.js';
import { createLocalServer } from '../scripts/local-server.mjs';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';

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
    const unknown = await fetch(origin + '/.private/iot/file');
    assert.equal(unknown.status, 404);
    await unknown.text();
  } finally {
    await new Promise((resolve) => server.close(resolve));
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
