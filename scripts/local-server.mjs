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
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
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
// Pages and API stay one version until the restart, also while `dist` is built again.
function loadBuild(dist, complete) {
  const build = new Map();
  for (const file of files) {
    try {
      const content = readFileSync(resolve(dist, file));
      const tag = '"' + createHash('sha256').update(content).digest('base64url') + '"';
      build.set(file, { content, tag });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      // A build that still runs. The missing files would stay away until the next restart.
      if (complete)
        throw new Error(
          'The build is incomplete: ' + file + ' is missing. Run npm run build, then start again.',
        );
    }
  }
  return build;
}
export function createLocalServer({
  built = false,
  complete = false,
  handlers = api,
  dist = resolve(root, 'dist'),
} = {}) {
  const build = built && loadBuild(dist, complete);
  const server = createServer(async (req, res) => {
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
      let content, tag;
      try {
        if (built) ({ content, tag } = build.get(file) || {});
        else
          content =
            file === 'build-info.json'
              ? JSON.stringify(await buildInfo())
              : await readFile(resolve(root, file));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (content === undefined) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      // File names stay the same in every build. The browser asks each time, so that it
      // never mixes modules of two builds.
      if (built && file !== 'index.html' && file !== 'build-info.json') {
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('ETag', tag);
        if (req.headers['if-none-match'] === tag) {
          res.writeHead(304);
          res.end();
          return;
        }
      }
      res.writeHead(200, { 'Content-Type': mime[extname(file)] });
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch {
      if (res.headersSent) res.destroy();
      else send(res, 500, { error: 'INTERNAL_SERVER_ERROR' });
    }
  });
  // Longer than the 2 minutes for which Caddy keeps an idle connection. With the 5 s of Node a
  // save could arrive just when the server closes the connection, and the proxy answers 502.
  server.keepAliveTimeout = 130000;
  return server;
}
// A stop finishes the open requests, so that a save gets its answer. Windows sends these
// signals for Ctrl+C, Ctrl+Break and a closed console; a killed process gets none.
export function stopOnSignal(
  server,
  { signals = process, exit = process.exit, limit = 10000 } = {},
) {
  let since;
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  const stop = () => {
    // The terminal and npm can both pass on the same Ctrl+C. Only a later signal ends at once.
    if (since !== undefined) return performance.now() - since > 1000 ? exit(1) : undefined;
    since = performance.now();
    setTimeout(() => exit(1), limit).unref();
    server.close(() => exit(0));
    // A browser keeps its connection open after the answer, or opens one before it needs it.
    // Node does not count the second kind as idle.
    setInterval(() => {
      server.closeIdleConnections();
      for (const socket of sockets) if (!socket.bytesRead) socket.destroy();
    }, 100).unref();
  };
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) signals.on(name, stop);
}
