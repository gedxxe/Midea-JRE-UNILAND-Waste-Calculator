import { appOrigin, checkOrigin, endpoint, fail, HttpError, readBody, send } from './http.js';
import { getPool } from './db.js';
import { clientAddress, limit, readToken, requireUser } from './auth.js';
import { tokenHash } from './password.js';
import { assertMeterConfigEditor, withMeterConfigPublish } from './meter-config-auth.js';
import { publicMeterConfigProjection, validateMeterConfig } from './meter-config-model.js';
import {
  auditMeterConfig,
  canonicalJSON,
  countAffectedMeterConfigPeriods,
  factories,
  firstMeterConfigBoundary,
  insertMeterConfigVersion,
  loadMeterConfigCatalog,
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

function versionsResponse(catalog, params) {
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
  const versions = candidates.slice(0, pageSize);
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

function reviewProposal(proposal, catalog, validate, publishing) {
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
  } = validate(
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
  const problems = [...issues];
  if (
    proposal.effectiveFrom < firstMeterConfigBoundary ||
    Number(proposal.effectiveFrom.slice(0, 4)) > Number(nowWIB.slice(0, 4)) + 5
  )
    problems.push({ code: 'INVALID_EFFECTIVE_FROM', path: 'effectiveFrom' });
  if (document && Buffer.byteLength(canonicalJSON(document)) > 192 * 1024)
    problems.push({ code: 'DOCUMENT_TOO_LARGE', path: 'document' });
  const valid = Boolean(document) && !problems.length;
  if (publishing && !valid) {
    const error = new HttpError(422, 'METER_CONFIG_INVALID');
    error.issues = problems;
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
      issues: problems,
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

export function meterConfigHandler(
  database = getPool,
  env = process.env,
  { validate = validateMeterConfig } = {},
) {
  return endpoint(async (req, res) => {
    const params = new URL(req.url, 'http://localhost').searchParams;
    const selector = params.get('meterConfig');
    if (!['GET', 'POST'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST');
      fail(405, 'METHOD_NOT_ALLOWED');
    }
    if (req.method === 'GET') {
      if (!['public', 'resolved', 'versions'].includes(selector)) fail(400, 'INVALID_INPUT');
      const anonymous = selector === 'public';
      const at = params.get('at') ?? meterConfigTime();
      if (selector !== 'versions') requireParams(params, ['meterConfig', 'at']);
      if (!validMeterConfigTime(at)) fail(400, 'INVALID_INPUT');
      const db = !anonymous || env.METER_CONFIG_ENABLED === 'true' ? database() : null;
      if (!anonymous) {
        const user = await requireUser(db, req, appOrigin(env));
        await limit(db, 'meter-config:read:' + user.id, 180, env);
      }
      const catalog = await loadMeterConfigCatalog(db, env);
      if (anonymous && catalog.enabled)
        await limit(db, 'meter-config:public:' + clientAddress(req, env), 120, env);
      const body =
        selector === 'versions'
          ? versionsResponse(catalog, params)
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
    async function attempt() {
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
      await attempt();
      assertMeterConfigEditor(user);
      const ip = clientAddress(req, env);
      const publishing = event.action === 'publish';
      await limit(db, `meter-config:${event.action}:ip:${ip}`, publishing ? 15 : 60, env);
      await limit(db, `meter-config:${event.action}:user:${user.id}`, publishing ? 5 : 30, env);
      const proposal = parseProposal(body, event.action, selector);
      const catalog = await loadMeterConfigCatalog(db, env);
      if (!catalog.enabled) fail(503, 'METER_CONFIG_UNAVAILABLE');
      if (!publishing) {
        const { review } = reviewProposal(proposal, catalog, validate, false);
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
            reviewProposal(proposal, catalog, validate, true);
            return { password: body.password, change: proposal };
          },
          async mutate(client, change) {
            await confirmPublishSession(client, req, origin, user);
            await lockMeterConfig(client);
            const current = await loadMeterConfigCatalog(client, env);
            const { document } = reviewProposal(change, current, validate, true);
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
      if (event.action) {
        if (!attempted) await attempt();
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
