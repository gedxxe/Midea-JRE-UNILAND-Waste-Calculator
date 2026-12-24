import { randomUUID } from 'node:crypto';
import { storableText } from '../storage.js';

export class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
export function fail(status, code) {
  throw new HttpError(status, code);
}
export function appOrigin(env = process.env) {
  const value = env.APP_ORIGIN || (env.VERCEL_ENV === 'preview' && `https://${env.VERCEL_URL}`);
  if (!value) fail(503, 'NOT_CONFIGURED');
  const url = new URL(value);
  if (
    url.origin !== value ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))
  )
    fail(503, 'NOT_CONFIGURED');
  return url.origin;
}
export function allowMethods(req, res, ...methods) {
  if (methods.includes(req.method)) return;
  res.setHeader('Allow', methods.join(', '));
  fail(405, 'METHOD_NOT_ALLOWED');
}
export function checkOrigin(req, origin) {
  if (req.headers.origin !== origin || req.headers['sec-fetch-site'] === 'cross-site')
    fail(403, 'ORIGIN_REJECTED');
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || ''))
    fail(415, 'JSON_REQUIRED');
}
export async function readBody(req, max = 65536, limitForBody) {
  if (Number(req.headers['content-length']) > max) fail(413, 'BODY_TOO_LARGE');
  let raw;
  if (req.body !== undefined) {
    raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
  } else {
    const parts = [];
    let size = 0;
    for await (const chunk of req) {
      size += Buffer.byteLength(chunk);
      if (size > max) fail(413, 'BODY_TOO_LARGE');
      parts.push(Buffer.from(chunk));
    }
    raw = Buffer.concat(parts).toString('utf8');
  }
  if (Buffer.byteLength(raw) > max) fail(413, 'BODY_TOO_LARGE');
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    fail(400, 'INVALID_INPUT');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'INVALID_INPUT');
  if (limitForBody) {
    const limit = limitForBody(body);
    if (Number(req.headers['content-length']) > limit || Buffer.byteLength(raw) > limit)
      fail(413, 'BODY_TOO_LARGE');
  }
  return body;
}
// PostgreSQL refuses NUL and half of a surrogate pair in JSON. Say so instead of a server error.
export function checkText(body) {
  let storable = true;
  const check = (text) => {
    if (storableText(text) !== text) storable = false;
  };
  try {
    JSON.stringify(body, (key, value) => {
      check(key);
      if (typeof value === 'string') check(value);
      return value;
    });
  } catch {
    // Nested too deeply to be a draft.
    fail(400, 'INVALID_INPUT');
  }
  if (!storable) fail(400, 'INVALID_TEXT');
}
// Device handlers read the body before their transaction, so that a stalled upload holds no
// connection or row lock. They report a body error only after the key check and the budget.
export async function receiveBody(req, max, limitForBody) {
  try {
    return { body: await readBody(req, max, limitForBody) };
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return { error };
  }
}
export function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Vary', 'Cookie');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}
export function endpoint(handler) {
  return async (req, res) => {
    const requestId = randomUUID();
    res.setHeader('X-Request-Id', requestId);
    try {
      await handler(req, res);
    } catch (error) {
      const known = error instanceof HttpError;
      const status = known ? error.status : error?.code === '23505' ? 409 : 503;
      const code = known ? error.code : status === 409 ? 'ALREADY_EXISTS' : 'SERVICE_UNAVAILABLE';
      if (status >= 500)
        console.error(JSON.stringify({ event: 'api.error', requestId, status, code }));
      if (status === 429) res.setHeader('Retry-After', '900');
      send(res, status, { error: code, requestId });
    }
  };
}
export function uuid(value) {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  )
    fail(400, 'INVALID_INPUT');
  return value;
}
