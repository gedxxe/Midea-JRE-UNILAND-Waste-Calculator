import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { APP_ROUTES, routeForPath } from '../routes.js';
import { pageViewFilter } from '../analytics.js';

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
