import pg from 'pg';
import { readFileSync } from 'node:fs';

let pool;
export function createPool(connectionString, env = process.env, options = {}) {
  if (!connectionString) throw new Error('Database is not configured.');
  const url = new URL(connectionString);
  // pg gives the last host query parameter priority over the URL authority.
  const host = url.searchParams.getAll('host').at(-1) || url.hostname.replace(/^\[(.+)\]$/, '$1');
  const local = ['localhost', '127.0.0.1', '::1'].includes(host);
  // Never let URL parameters weaken certificate verification for a remote database.
  for (const key of [...url.searchParams.keys()]) {
    if (/^ssl/i.test(key)) url.searchParams.delete(key);
  }
  const mode = env.DATABASE_SSL || (local && !env.DATABASE_SSL_CA_FILE ? 'disable' : 'require');
  if (mode !== 'require' && mode !== 'disable')
    throw new Error('DATABASE_SSL must be require or disable.');
  if (mode === 'disable' && !local && env.DATABASE_SSL_ALLOW_INSECURE_LAN !== '1')
    throw new Error(
      'Disabling database TLS off loopback requires DATABASE_SSL_ALLOW_INSECURE_LAN=1.',
    );
  if (mode === 'disable' && env.DATABASE_SSL_CA_FILE)
    throw new Error('DATABASE_SSL_CA_FILE requires database TLS.');
  const ssl = mode === 'require' ? { rejectUnauthorized: true } : false;
  if (ssl && env.DATABASE_SSL_CA_FILE) {
    try {
      ssl.ca = readFileSync(env.DATABASE_SSL_CA_FILE, 'utf8');
    } catch {
      throw new Error('DATABASE_SSL_CA_FILE could not be read.');
    }
  }
  const result = new pg.Pool({
    connectionString: url.toString(),
    ssl,
    max: 3,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 1000,
    allowExitOnIdle: true,
    statement_timeout: 15000,
    application_name: 'midea-meter',
    ...options,
  });
  // The pool listens for errors of idle clients only. Without a listener of its own, a client that
  // loses its connection inside a transaction would end the whole process.
  result.on('connect', (client) => client.on('error', () => {}));
  result.on('error', () => console.error(JSON.stringify({ event: 'database.connection_error' })));
  return result;
}

export function getPool() {
  // The database ends a statement after 15 s. This longer limit frees the connection when no answer
  // comes at all, for example after a network failure without a reset.
  return (pool ||= createPool(process.env.DATABASE_URL, process.env, { query_timeout: 20000 }));
}

export async function transaction(database, run) {
  const client = await database.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {
      broken = true;
    });
    throw error;
  } finally {
    client.release(broken);
  }
}
