import {
  allowMethods,
  appOrigin,
  checkOrigin,
  endpoint,
  fail,
  HttpError,
  readBody,
  send,
} from './http.js';
import { getPool } from './db.js';
import {
  clientAddress,
  getSession,
  limit,
  readToken,
  requireUser,
  tokenHash,
  assertMeterConfigEditor,
  isMeterConfigEditor,
  withMeterConfigPublish,
} from './auth.js';
import { publicMeterConfigProjection, validateMeterConfig } from '../meter-config.js';
import {
  auditMeterConfig,
  canonicalJSON,
  countAffectedMeterConfigPeriods,
  factories,
  insertMeterConfigVersion,
  loadMeterConfigCatalog,
  loadMeterConfigPublicationMetadata,
  lockMeterConfig,
  meterConfigHash,
  meterConfigTablesExist,
  meterConfigTime,
  resolveMeterConfig,
  validMeterConfigTime,
} from './meter-config-store.js';

export const METER_CONFIG_BODY_MAX = 256 * 1024;
const hashPattern = /^[0-9a-f]{64}$/;
const actions = new Map([
  ['meterConfigValidate', 'validate'],
  ['meterConfigPublish', 'publish'],
]);
export const meterConfigAction = (value) => actions.get(value);

const bothFactories = (map) =>
  Object.fromEntries(factories.map((factory) => [factory, map(factory)]));

function requireParams(params, allowed) {
  for (const name of params.keys()) {
    if (!allowed.includes(name) || params.getAll(name).length !== 1) fail(400, 'INVALID_INPUT');
  }
}

function cached(req, res, body, anonymous) {
  const json = canonicalJSON(body);
  const tag = `"${meterConfigHash(body)}"`;
  res.setHeader('ETag', tag);
  res.setHeader(
    'Cache-Control',
    anonymous ? 'public, max-age=0, must-revalidate' : 'private, no-cache',
  );
  if (!anonymous) res.setHeader('Vary', 'Cookie, X-Meter-User');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const matches = req.headers['if-none-match']?.split(',').map((value) => value.trim());
  if (matches?.some((value) => value === '*' || value.replace(/^W\//, '') === tag)) {
    res.statusCode = 304;
    return res.end();
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(json);
}

async function versionsResponse(catalog, params, editorDb) {
  requireParams(params, ['meterConfig', 'factory', 'after', 'limit', 'catalog']);
  const heads = bothFactories((factory) => catalog.versions[factory].at(-1));
  const tag = meterConfigHash([
    catalog.enabled,
    ...factories.map((factory) => [heads[factory].version, heads[factory].documentHash]),
  ]);
  if (!params.has('factory')) {
    requireParams(params, ['meterConfig']);
    return {
      enabled: catalog.enabled,
      catalog: tag,
      heads: bothFactories((factory) => heads[factory].version),
    };
  }
  const factory = params.get('factory');
  const afterValue = params.get('after') ?? '-1';
  const limitValue = params.get('limit') ?? '10';
  const requestedTag = params.get('catalog');
  if (
    !factories.includes(factory) ||
    !/^(-1|\d{1,10})$/.test(afterValue) ||
    !/^\d{1,2}$/.test(limitValue) ||
    (requestedTag !== null && !hashPattern.test(requestedTag))
  )
    fail(400, 'INVALID_INPUT');
  const after = Number(afterValue),
    pageSize = Number(limitValue);
  if (after > 2147483647 || pageSize < 1 || pageSize > 20) fail(400, 'INVALID_INPUT');
  if (requestedTag !== null && requestedTag !== tag) fail(409, 'METER_CONFIG_CHANGED');
  const candidates = catalog.versions[factory].filter((config) => config.version > after);
  let versions = candidates.slice(0, pageSize);
  if (editorDb) {
    const metadata = await loadMeterConfigPublicationMetadata(
      editorDb,
      factory,
      versions.filter((config) => config.version > 0).map((config) => config.version),
    );
    versions = versions.map((config) => ({ ...config, ...metadata.get(config.version) }));
  }
  return {
    enabled: catalog.enabled,
    catalog: tag,
    factory,
    versions,
    nextAfter: candidates.length > pageSize ? versions.at(-1).version : null,
  };
}

function parseProposal(body, action, selector) {
  const allowed = [
    'action',
    'factory',
    'candidate',
    'document',
    'effectiveFrom',
    'reason',
    'baseVersion',
  ];
  if (action === 'publish') allowed.push('password', 'planHash', 'confirmed');
  if (
    Object.keys(body).some((key) => !allowed.includes(key)) ||
    (body.action !== undefined && meterConfigAction(body.action) !== action) ||
    (body.candidate !== undefined && body.document !== undefined)
  )
    fail(400, 'INVALID_INPUT');
  const { factory, effectiveFrom, baseVersion, password, planHash, confirmed } = body;
  const document = body.candidate ?? body.document;
  const reason = typeof body.reason === 'string' ? body.reason.trim() : body.reason;
  if (
    !factories.includes(factory) ||
    !validMeterConfigTime(effectiveFrom) ||
    !document ||
    typeof document !== 'object' ||
    Array.isArray(document) ||
    (baseVersion !== undefined &&
      (!Number.isInteger(baseVersion) || baseVersion < 0 || baseVersion >= 2147483647)) ||
    (reason !== undefined &&
      (typeof reason !== 'string' ||
        [...reason].length > 500 ||
        !reason ||
        reason.includes('\0'))) ||
    (action === 'publish' &&
      (baseVersion === undefined ||
        !reason ||
        typeof password !== 'string' ||
        password.length > 512)) ||
    (planHash !== undefined && (typeof planHash !== 'string' || !hashPattern.test(planHash)))
  )
    fail(400, 'INVALID_INPUT');
  if (
    action === 'publish' &&
    ((selector && confirmed !== true) || (confirmed !== undefined && confirmed !== true))
  )
    fail(422, 'CONFIRM_REQUIRED');
  if (action === 'publish' && selector && !planHash) fail(400, 'INVALID_INPUT');
  return { factory, effectiveFrom, baseVersion, document, reason, planHash };
}

function reviewProposal(proposal, catalog, publishing) {
  const history = catalog.versions[proposal.factory];
  const head = history.at(-1);
  if (proposal.baseVersion !== undefined && proposal.baseVersion !== head.version) {
    const error = new HttpError(409, 'METER_CONFIG_CHANGED');
    error.currentVersion = head.version;
    throw error;
  }
  if (head.effectiveFrom && proposal.effectiveFrom <= head.effectiveFrom)
    fail(409, 'EFFECTIVE_FROM_CONFLICT');
  const nowWIB = meterConfigTime();
  const {
    document,
    issues = [],
    warnings = [],
    diff,
  } = validateMeterConfig(
    {
      factory: proposal.factory,
      document: proposal.document,
      effectiveFrom: proposal.effectiveFrom,
      baseVersion: head.version,
      // The action-based preview can be requested before entering a publish reason.
      reason: proposal.reason ?? 'Preview',
    },
    { head, history, nowWIB },
  );
  const valid = Boolean(document) && !issues.length;
  if (publishing && !valid) {
    const error = new HttpError(422, 'METER_CONFIG_INVALID');
    error.issues = issues;
    throw error;
  }
  const documentHash = valid ? meterConfigHash(document) : null;
  const planHash = valid
    ? meterConfigHash({
        factory: proposal.factory,
        effectiveFrom: proposal.effectiveFrom,
        reason: proposal.reason ?? null,
        documentHash,
        head: head.documentHash,
        baseVersion: head.version,
      })
    : null;
  if (publishing && proposal.planHash && proposal.planHash !== planHash) fail(409, 'PLAN_CHANGED');
  return {
    document,
    review: {
      valid,
      baseVersion: head.version,
      documentHash,
      ...(valid ? { planHash } : {}),
      diff,
      warnings,
      issues,
    },
  };
}

async function confirmPublishSession(client, req, origin, user) {
  const token = readToken(req, origin);
  if (!token) fail(401, 'LOGIN_REQUIRED');
  const { rowCount } = await client.query(
    `SELECT 1 FROM meter_app.sessions WHERE token_hash = $1 AND user_id = $2
      AND auth_version = $3 AND expires_at > clock_timestamp() FOR SHARE`,
    [tokenHash(token), user.id, user.auth_version],
  );
  if (!rowCount) fail(401, 'LOGIN_REQUIRED');
}

export function meterConfigHandler(database = getPool, env = process.env) {
  return endpoint(async (req, res) => {
    const params = new URL(req.url, 'http://localhost').searchParams;
    const selector = params.get('meterConfig');
    allowMethods(req, res, 'GET', 'POST');
    if (req.method === 'GET') {
      if (!['public', 'resolved', 'versions'].includes(selector)) fail(400, 'INVALID_INPUT');
      const anonymous = selector === 'public';
      const at = params.get('at') ?? meterConfigTime();
      if (selector !== 'versions') requireParams(params, ['meterConfig', 'at']);
      if (!validMeterConfigTime(at)) fail(400, 'INVALID_INPUT');
      const db = !anonymous || env.METER_CONFIG_ENABLED === 'true' ? database() : null;
      let editorDb;
      if (!anonymous) {
        const user = await requireUser(db, req, appOrigin(env));
        await limit(db, 'meter-config:read:' + user.id, 180, env);
        if (selector === 'versions' && isMeterConfigEditor(user)) editorDb = db;
      }
      const catalog = await loadMeterConfigCatalog(db, env);
      if (anonymous && catalog.enabled)
        await limit(db, 'meter-config:public:' + clientAddress(req, env), 120, env);
      const body =
        selector === 'versions'
          ? await versionsResponse(catalog, params, editorDb)
          : {
              enabled: catalog.enabled,
              configs: bothFactories((factory) => {
                const config = resolveMeterConfig(catalog, factory, at);
                if (!anonymous) return config;
                const { version, effectiveFrom, document } = config;
                return { ...publicMeterConfigProjection(document), version, effectiveFrom };
              }),
            };
      return cached(req, res, body, anonymous);
    }

    requireParams(params, ['meterConfig']);
    if (selector !== null && !['validate', 'publish'].includes(selector))
      fail(400, 'INVALID_INPUT');
    const origin = appOrigin(env);
    const db = env.METER_CONFIG_ENABLED === 'true' ? database() : null;
    if (!db || !(await meterConfigTablesExist(db))) fail(503, 'METER_CONFIG_UNAVAILABLE');
    const requestId = res.getHeader('X-Request-Id');
    const event = { requestId, action: selector };
    let attempted = false;
    let unbudgeted = false;
    // Audit rows are permanent. Without an admin session, the address needs budget for them.
    async function attempt(user) {
      if (user?.role !== 'admin') {
        unbudgeted = true;
        await limit(db, 'meter-config:audit:ip:' + clientAddress(req, env), 60, env);
        unbudgeted = false;
      }
      await auditMeterConfig(db, { ...event, outcome: 'attempt' });
      attempted = true;
    }
    try {
      checkOrigin(req, origin);
      const body = await readBody(req, METER_CONFIG_BODY_MAX);
      event.action ??= meterConfigAction(body.action);
      if (!event.action) fail(400, 'INVALID_INPUT');
      if (factories.includes(body.factory)) event.factory = body.factory;
      const user = await requireUser(db, req, origin, { allowPasswordChange: true });
      event.userId = user.id;
      await attempt(user);
      assertMeterConfigEditor(user);
      const ip = clientAddress(req, env);
      const publishing = event.action === 'publish';
      await limit(db, `meter-config:${event.action}:ip:${ip}`, publishing ? 15 : 60, env);
      await limit(db, `meter-config:${event.action}:user:${user.id}`, publishing ? 5 : 30, env);
      const proposal = parseProposal(body, event.action, selector);
      const catalog = await loadMeterConfigCatalog(db, env);
      if (!catalog.enabled) fail(503, 'METER_CONFIG_UNAVAILABLE');
      if (!publishing) {
        const { review } = reviewProposal(proposal, catalog, false);
        const affected = await countAffectedMeterConfigPeriods(
          db,
          proposal.factory,
          proposal.effectiveFrom,
        );
        await auditMeterConfig(db, {
          ...event,
          outcome: 'accepted',
          meta: { baseVersion: review.baseVersion },
        });
        return send(res, 200, { ...review, affected });
      }
      const reply = await withMeterConfigPublish(
        db,
        user,
        { ip, env },
        {
          validate() {
            reviewProposal(proposal, catalog, true);
            return { password: body.password, change: proposal };
          },
          async mutate(client, change) {
            await confirmPublishSession(client, req, origin, user);
            await lockMeterConfig(client);
            const current = await loadMeterConfigCatalog(client, env);
            const { document } = reviewProposal(change, current, true);
            const config = await insertMeterConfigVersion(client, {
              ...change,
              document,
              authorId: user.id,
            });
            const auditId = await auditMeterConfig(client, {
              ...event,
              outcome: 'accepted',
              meta: {
                baseVersion: change.baseVersion,
                publishedVersion: config.version,
                documentHash: config.documentHash,
                stepUp: 'accepted',
              },
            });
            return { config, reason: change.reason, auditId };
          },
        },
      );
      return send(res, 201, reply);
    } catch (error) {
      const known = error instanceof HttpError;
      if (event.action && !unbudgeted) {
        if (!attempted) await attempt(await getSession(db, req, origin));
        await auditMeterConfig(db, {
          ...event,
          outcome: known ? 'rejected' : 'failed',
          meta: { code: known ? error.code : 'SERVICE_UNAVAILABLE' },
        });
      }
      if (known && (error.currentVersion !== undefined || error.issues))
        return send(res, error.status, {
          error: error.code,
          requestId,
          currentVersion: error.currentVersion,
          issues: error.issues,
        });
      throw error;
    }
  });
}
