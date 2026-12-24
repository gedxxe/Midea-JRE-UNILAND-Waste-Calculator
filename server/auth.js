import { hash, verify } from '@node-rs/argon2';
import { randomBytes, createHash, createHmac, randomUUID } from 'node:crypto';
import { allowMethods, appOrigin, checkOrigin, fail, HttpError } from './http.js';
import { isIP } from 'node:net';
import { transaction } from './db.js';

export function username(value) {
  if (typeof value !== 'string') fail(400, 'INVALID_USERNAME');
  const normalized = value.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(normalized)) fail(400, 'INVALID_USERNAME');
  return normalized;
}
export function validatePassword(value) {
  if (
    typeof value !== 'string' ||
    [...value].length < 15 ||
    [...value].length > 128 ||
    Buffer.byteLength(value) > 512
  )
    fail(400, 'INVALID_PASSWORD');
  return value;
}
export const hashPassword = (value) =>
  hash(validatePassword(value), {
    algorithm: 2,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
    outputLen: 32,
  });
export const verifyPassword = (encoded, value) => verify(encoded, value);
export const secretToken = () => randomBytes(32).toString('base64url');
export const tokenHash = (token) => createHash('sha256').update(token).digest('hex');
let dummy;
// A failed hash is not kept, or sign-in would fail until a restart.
export const dummyHash = (create = () => hashPassword(secretToken())) =>
  (dummy ||= create().catch((error) => {
    dummy = undefined;
    throw error;
  }));

const SESSION_SECONDS = 8 * 60 * 60;
function cookieName(origin) {
  return origin.startsWith('https:') ? '__Host-meter_session' : 'meter_session';
}
export function sessionCookie(origin, token, age = SESSION_SECONDS) {
  return `${cookieName(origin)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${origin.startsWith('https:') ? '; Secure' : ''}`;
}
export function readToken(req, origin) {
  const matches = (req.headers.cookie || '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${cookieName(origin)}=`));
  if (matches.length !== 1) return null;
  const value = matches[0].slice(cookieName(origin).length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}
export function publicUser(row) {
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    mustChangePassword: row.must_change_password,
  };
}
export async function getSession(database, req, origin) {
  const token = readToken(req, origin);
  if (!token) return null;
  const { rows } = await database.query(
    `SELECT u.id, u.username, u.role, u.active, u.must_change_password, u.auth_version
    FROM meter_app.sessions s JOIN meter_app.users u ON u.id = s.user_id
    WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active AND u.auth_version = s.auth_version`,
    [tokenHash(token)],
  );
  return rows[0] || null;
}
export async function requireUser(
  database,
  req,
  origin,
  { admin = false, allowPasswordChange = false } = {},
) {
  const user = await getSession(database, req, origin);
  if (!user) fail(401, 'LOGIN_REQUIRED');
  if (req.headers['x-meter-user'] !== user.id) fail(409, 'ACCOUNT_CHANGED');
  if (user.must_change_password && !allowPasswordChange) fail(403, 'PASSWORD_CHANGE_REQUIRED');
  if (admin && user.role !== 'admin') fail(403, 'FORBIDDEN');
  return user;
}
// The common start of an administrator's write request.
export async function adminPost(database, req, res, env) {
  allowMethods(req, res, 'POST');
  if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32) fail(503, 'NOT_CONFIGURED');
  const origin = appOrigin(env);
  checkOrigin(req, origin);
  const db = database();
  return { db, user: await requireUser(db, req, origin, { admin: true }) };
}
// Call inside the write transaction. A reset/disable cannot race a report or user mutation.
export async function lockUser(client, user, { exclusive = false } = {}) {
  const { rows } = await client.query(
    exclusive
      ? 'SELECT * FROM meter_app.users WHERE id = $1 FOR UPDATE'
      : 'SELECT * FROM meter_app.users WHERE id = $1 FOR SHARE',
    [user.id],
  );
  const current = rows[0];
  if (!current?.active || current.auth_version !== user.auth_version) fail(401, 'LOGIN_REQUIRED');
  return current;
}
export async function issueSession(client, user) {
  const token = secretToken();
  await client.query(
    `INSERT INTO meter_app.sessions(token_hash, user_id, auth_version, expires_at)
    VALUES ($1,$2,$3,now() + interval '8 hours')`,
    [tokenHash(token), user.id, user.auth_version],
  );
  return token;
}
export function rateKey(value, env = process.env) {
  if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32) fail(503, 'NOT_CONFIGURED');
  return createHmac('sha256', env.AUTH_SECRET).update(value).digest('hex');
}
export function clientAddress(req, env = process.env) {
  let value = req.socket?.remoteAddress;
  if (env.VERCEL) {
    value = req.headers['x-vercel-forwarded-for']?.split(',')[0]?.trim();
  } else if (
    env.TRUSTED_PROXY === 'loopback' &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(value)
  ) {
    // The local proxy appends its observed client address on the right.
    const forwarded = req.headers['x-forwarded-for'];
    if (forwarded !== undefined)
      value =
        typeof forwarded === 'string'
          ? forwarded.slice(forwarded.lastIndexOf(',') + 1).trim()
          : undefined;
  }
  return value && isIP(value) ? value : 'unknown';
}
export async function limit(database, key, maximum, env = process.env) {
  const { rows } = await database.query(
    `INSERT INTO meter_app.rate_limits(key_hash, window_start, hits)
    VALUES ($1, to_timestamp(floor(extract(epoch FROM now()) / 900) * 900), 1)
    ON CONFLICT (key_hash) DO UPDATE SET
      hits = CASE WHEN meter_app.rate_limits.window_start < EXCLUDED.window_start THEN 1 ELSE meter_app.rate_limits.hits + 1 END,
      window_start = EXCLUDED.window_start RETURNING hits`,
    [rateKey(key, env)],
  );
  if (rows[0].hits > maximum) fail(429, 'RATE_LIMITED');
}
// Expired rows have no other owner: sign-ins create most of them, so each sign-in removes some.
// It never waits for a locked row, and a failure here must not stop the sign-in.
export async function removeExpired(database) {
  for (const [table, key, expired] of [
    ['sessions', 'token_hash', 'expires_at <= now()'],
    ['rate_limits', 'key_hash', "window_start < now() - interval '1 day'"],
  ])
    await database
      .query(
        `DELETE FROM meter_app.${table} WHERE ${key} IN (SELECT ${key} FROM meter_app.${table}
         WHERE ${expired} LIMIT 100 FOR UPDATE SKIP LOCKED)`,
      )
      .catch(() => {});
}
export async function audit(client, actorId, action, targetId) {
  await client.query(
    'INSERT INTO meter_app.audit_events(id, actor_id, action, target_id) VALUES ($1,$2,$3,$4)',
    [randomUUID(), actorId, action, targetId],
  );
}

const MAX_FAILURES = 5;

// Password re-entry before a sensitive change: 'ok', 'failed' or 'locked'. The client must be in
// a transaction that commits the counter and the audit even when the password is rejected.
export async function verifyStepUp(
  client,
  { userId, password, passwordHash, ip, env, limitKey, auditKey },
) {
  // Reserve both limits before Argon2. The limiter's row locks serialize concurrent attempts.
  // Undo the reservation on success or lockout so only failed verifications consume the budget.
  await client.query('SAVEPOINT password_step_up');
  let locked = false;
  try {
    await limit(client, limitKey + ':user:' + userId, MAX_FAILURES, env);
    await limit(client, limitKey + ':ip:' + ip, MAX_FAILURES, env);
  } catch (error) {
    if (!(error instanceof HttpError) || error.code !== 'RATE_LIMITED') throw error;
    locked = true;
  }
  const valid =
    !locked &&
    typeof password === 'string' &&
    password.length > 0 &&
    password.length <= 512 &&
    (await verifyPassword(passwordHash, password));
  if (locked || valid) await client.query('ROLLBACK TO SAVEPOINT password_step_up');
  await client.query('RELEASE SAVEPOINT password_step_up');
  await audit(client, userId, auditKey + (valid ? '_ok' : '_failed'), userId);
  return locked ? 'locked' : valid ? 'ok' : 'failed';
}

export function isMeterConfigEditor(account) {
  // Account creation and login trim and lowercase usernames. Compare the stored name exactly.
  return (
    account?.username === 'power-engineer' &&
    account.role === 'admin' &&
    account.active === true &&
    account.must_change_password === false
  );
}

export function assertMeterConfigEditor(session) {
  if (!isMeterConfigEditor(session)) fail(403, 'METER_CONFIG_FORBIDDEN');
}

// Pass the address from clientAddress(req, env). The client must be in a transaction.
async function verifyMeterConfigStepUp(
  client,
  session,
  password,
  { ip = 'unknown', env = process.env } = {},
) {
  assertMeterConfigEditor(session);
  const {
    rows: [current],
  } = await client.query(
    `SELECT username, role, active, must_change_password, auth_version, password_hash
     FROM meter_app.users WHERE id = $1 FOR SHARE`,
    [session.id],
  );
  assertMeterConfigEditor(current);
  if (current.auth_version !== session.auth_version) fail(403, 'METER_CONFIG_FORBIDDEN');

  const outcome = await verifyStepUp(client, {
    userId: session.id,
    password,
    passwordHash: current.password_hash,
    ip,
    env,
    limitKey: 'meter-config:step-up',
    auditKey: 'meter_config_step_up',
  });
  if (outcome === 'locked') fail(429, 'METER_CONFIG_STEP_UP_LOCKED');
  if (outcome === 'failed') fail(401, 'METER_CONFIG_STEP_UP_FAILED');
}

// validate() returns { password, change }. mutate(client, change) receives only validated data.
// Use this wrapper for publishing so a rejected password still commits its counter and audit.
export async function withMeterConfigPublish(database, session, requestMeta, { validate, mutate }) {
  const outcome = await transaction(database, async (client) => {
    assertMeterConfigEditor(session);
    const { password, change } = await validate();
    try {
      await verifyMeterConfigStepUp(client, session, password, requestMeta);
    } catch (error) {
      if (error instanceof HttpError && [401, 429].includes(error.status)) return { error };
      throw error;
    }
    // Keep the step-up audit if the publish is rejected, rolling back all mutation writes.
    await client.query('SAVEPOINT meter_config_publish');
    try {
      return { value: await mutate(client, change) };
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT meter_config_publish');
      return { error };
    }
  });
  if ('error' in outcome) throw outcome.error;
  return outcome.value;
}
