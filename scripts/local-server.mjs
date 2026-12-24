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
import { buildInfo, root } from './build-info.mjs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import time from '../api/time.js';
import auth from '../api/auth.js';
import users from '../api/users.js';
import reports from '../api/reports.js';
import { send } from '../server/http.js';
import config from '../vercel.json' with { type: 'json' };

const api = new Map(
  Object.entries({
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
  }),
);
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
export function createLocalServer({ built = false, handlers = api } = {}) {
  const staticRoot = built ? resolve(root, 'dist') : root;
  return createServer(async (req, res) => {
    try {
      for (const { key, value } of config.headers[0].headers) res.setHeader(key, value);
      res.setHeader('Cache-Control', 'no-store');
      if (!URL.canParse(req.url, 'http://localhost')) {
        res.writeHead(400);
        res.end('Bad request');
        return;
      }
      const pathname = new URL(req.url, 'http://localhost').pathname;
      const handler = handlers.get(pathname);
      if (handler) {
        await handler(req, res);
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
      let content;
      try {
        content =
          file === 'build-info.json' && !built
            ? JSON.stringify(await buildInfo())
            : await readFile(resolve(staticRoot, file));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      // Built asset filenames are stable, so use a short cache lifetime.
      if (built && file !== 'index.html' && file !== 'build-info.json')
        res.setHeader('Cache-Control', 'public, max-age=300');
      res.writeHead(200, { 'Content-Type': mime[extname(file)] });
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch {
      if (res.headersSent) res.destroy();
      else send(res, 500, { error: 'INTERNAL_SERVER_ERROR' });
    }
  });
}
