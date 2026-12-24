import { loadEnvFile } from 'node:process';

const start = process.argv.includes('--start');
const built = start || process.argv.includes('--built');
if (start) {
  if (process.env.METER_ENV_FILE) {
    try {
      loadEnvFile(process.env.METER_ENV_FILE);
    } catch {
      throw new Error('METER_ENV_FILE could not be loaded.');
    }
  }
} else if (!process.env.CI && process.env.METER_SKIP_LOCAL_ENV !== '1') {
  try {
    loadEnvFile('.env.local');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

const host = (start && process.env.HOST) || '127.0.0.1';
const port = Number(process.env.PORT || 3000);
if (
  !['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1'].includes(host) &&
  !process.env.APP_ORIGIN
)
  throw new Error('APP_ORIGIN is required when HOST is not loopback.');

const { createLocalServer, stopOnSignal } = await import('./local-server.mjs');
const server = createLocalServer({ built, complete: start });
if (start) stopOnSignal(server);
server.listen(port, host, () => {
  const address = host.includes(':') ? '[' + host + ']' : host;
  console.log(
    `Daily Energy Report: http://${address}:${server.address().port}${built ? ' (built files)' : ''}`,
  );
});
