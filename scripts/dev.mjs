import drafts from '../api/drafts.js';
import gatewayRoutes from '../api/iot-gateway.js';
import iotIngest from '../api/iot-ingest.js';
import iotReadings from '../api/iot-readings.js';
import iotDevices from '../api/iot-devices.js';
import iotRefresh from '../api/iot-refresh.js';
import iotWatch from '../api/iot-watch.js';
import graphs from '../api/graphs.js';
import { PUBLIC_FILES } from './assets.mjs';
import { routeForPath } from '../routes.js';
import { buildInfo } from './build-info.mjs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import time from '../api/time.js';
import auth from '../api/auth.js';
import users from '../api/users.js';
import reports from '../api/reports.js';
import { loadEnvFile } from 'node:process';
if (!process.env.CI && process.env.METER_SKIP_LOCAL_ENV !== '1') {
  try {
    loadEnvFile('.env.local');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
const api = {
  '/api/iot-gateway': gatewayRoutes,
  '/api/iot-gateways': gatewayRoutes,
  '/api/iot-ingest': iotIngest,
  '/api/iot-readings': iotReadings,
  '/api/iot-devices': iotDevices,
  '/api/iot-refresh': iotRefresh,
  '/api/iot-watch': iotWatch,
  '/api/graphs': graphs,
  '/api/drafts': drafts,
  '/api/time': time,
  '/api/auth': auth,
  '/api/users': users,
  '/api/reports': reports,
};
const root = resolve(import.meta.dirname, '..');
const built = process.argv.includes('--built');
const staticRoot = built ? resolve(root, 'dist') : root;
const files = new Set([...PUBLIC_FILES, 'build-info.json']);
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};
const config = JSON.parse(await readFile(resolve(root, 'vercel.json'), 'utf8'));
const server = createServer(async (req, res) => {
  for (const { key, value } of config.headers[0].headers) res.setHeader(key, value);
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (api[pathname]) {
    await api[pathname](req, res);
    return;
  }
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end();
    return;
  }
  const file = routeForPath(pathname) ? 'index.html' : pathname.slice(1);
  if (!files.has(file)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  try {
    const content =
      file === 'build-info.json' && !built
        ? JSON.stringify(await buildInfo())
        : await readFile(resolve(staticRoot, file));
    res.writeHead(200, { 'Content-Type': mime[extname(file)], 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : content);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
});
const port = Number(process.env.PORT || 3000);
server.listen(port, '127.0.0.1', () =>
  console.log(`Daily Energy Report: http://127.0.0.1:${port}${built ? ' (built files)' : ''}`),
);
