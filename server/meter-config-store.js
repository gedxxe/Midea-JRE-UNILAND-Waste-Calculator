import { createHash, randomUUID } from 'node:crypto';
import { validDate } from '../numbers.js';
import { observationTime } from '../reading-period.js';
import { fail, HttpError, send } from './http.js';
import { transaction } from './db.js';
import { canonicalMeterConfig, createMeterConfigResolver } from '../meter-config.js';

export const factories = ['JRE', 'UNILAND'];
const firstMeterConfigBoundary = '2026-12-05T00:00+07:00';
const builtins = createMeterConfigResolver();
const catalogCache = new Map();

export const canonicalJSON = canonicalMeterConfig;

export const meterConfigHash = (value) =>
  createHash('sha256').update(canonicalJSON(value)).digest('hex');

export function validMeterConfigTime(value) {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d\+07:00$/.test(value) &&
    validDate(value.slice(0, 10))
  );
}

export function meterConfigTime(date = new Date()) {
  return new Date(+date + 7 * 60 * 60 * 1000).toISOString().slice(0, 16) + '+07:00';
}

function envelope(row) {
  return {
    factory: row.factory,
    version: row.version,
    effectiveFrom: meterConfigTime(row.effective_from),
    documentHash: row.document_hash,
    document: row.document,
  };
}

export async function meterConfigTablesExist(db) {
  const {
    rows: [row],
  } = await db.query(
    `SELECT to_regclass('meter_app.meter_config_versions') IS NOT NULL AND
            to_regclass('meter_app.meter_config_audit') IS NOT NULL AS present`,
  );
  return row.present;
}

export async function loadMeterConfigCatalog(db, env = process.env) {
  const enabled = env.METER_CONFIG_ENABLED === 'true' && (await meterConfigTablesExist(db));
  const versions = Object.fromEntries(
    factories.map((factory) => [factory, [builtins.get(factory, 0)]]),
  );
  if (!enabled) return { enabled, versions, resolver: builtins };
  // Published versions never change, so their hashes identify the whole catalog. Reuse the
  // parsed resolver instead of reading and hashing every document on each request.
  const {
    rows: [{ fingerprint }],
  } = await db.query(
    `SELECT COALESCE(string_agg(factory || ':' || version || ':' || document_hash, ','
       ORDER BY factory, version), '') AS fingerprint
     FROM meter_app.meter_config_versions`,
  );
  let cached = catalogCache.get(fingerprint);
  if (!cached) {
    const { rows } = await db.query(
      `SELECT factory, version, effective_from, document_hash, document
       FROM meter_app.meter_config_versions ORDER BY factory, version`,
    );
    const published = rows.map(envelope);
    cached = {
      published,
      resolver: published.length ? createMeterConfigResolver(published) : builtins,
    };
    catalogCache.clear();
    catalogCache.set(fingerprint, cached);
  }
  const { published, resolver } = cached;
  for (const { factory, version } of published)
    versions[factory].push(resolver.get(factory, version));
  return { enabled, versions, resolver };
}

export async function loadMeterConfigPublicationMetadata(db, factory, versions) {
  if (!versions.length) return new Map();
  const { rows } = await db.query(
    `SELECT v.version, u.username AS author, v.reason
     FROM meter_app.meter_config_versions v JOIN meter_app.users u ON u.id = v.author_user_id
     WHERE v.factory = $1 AND v.version = ANY($2::integer[])`,
    [factory, versions],
  );
  return new Map(rows.map(({ version, author, reason }) => [version, { author, reason }]));
}

// Restore callers need every stored version, not only the one in force today.
// Versions are append-only, so a catalog read earlier still answers identically.
export function catalogLookup(catalog) {
  const resolver = catalog?.resolver ?? builtins;
  return (factory, version) => resolver.get(factory, version);
}

export function resolveMeterConfig(catalog, factory, at) {
  return validMeterConfigTime(at)
    ? catalog.resolver.resolve(factory, at)
    : catalog.resolver.get(factory, 0);
}

export function assertMeterConfigVersion(draft, current) {
  const expected = current?.version || 0;
  const supplied = draft?.meterConfigVersion;
  if (supplied !== (expected || undefined)) {
    const error = new HttpError(409, 'METER_CONFIG_CHANGED');
    error.currentVersion = expected;
    throw error;
  }
}

export function resolveDraftConfig(catalog, draft) {
  if (!catalog || !factories.includes(draft?.plantKey)) return undefined;
  return resolveMeterConfig(
    catalog,
    draft.plantKey,
    `${draft.startDate}T${observationTime(draft, 'start')}+07:00`,
  );
}

// An earlier shift start can bring the same period back to an older version. That is not a
// stale writer, but a stored reading of a meter that the older version lacks must stay.
function movedToOlderVersion(supplied, version, stored) {
  const start = (draft) => `${draft.startDate}T${observationTime(draft, 'start')}`;
  if (!supplied || start(supplied) === start(stored)) return false;
  // Published versions never change, so any loaded catalog answers for them.
  const resolver = [...catalogCache.values()][0]?.resolver;
  const [from, to] = [stored.meterConfigVersion, version].map(
    (number) => resolver?.get(stored.plantKey, number)?.document,
  );
  if (!from || !to) return false;
  const kept = new Set(to.rows.flatMap(({ meters }) => meters.map(({ id }) => id)));
  return from.rows.every(({ meters }, row) =>
    meters.every(
      ({ id }, meter) =>
        kept.has(id) ||
        ['start', 'end'].every((side) => !String(stored.rows[row][side][meter]).trim()),
    ),
  );
}

export function assertStoredMeterConfigVersion(supplied, stored) {
  const currentVersion = stored?.meterConfigVersion ?? 0;
  const version = supplied?.meterConfigVersion ?? 0;
  if (currentVersion > version && !movedToOlderVersion(supplied, version, stored)) {
    const error = new HttpError(409, 'METER_CONFIG_CHANGED');
    error.currentVersion = currentVersion;
    throw error;
  }
}

export async function loadMeterConfigForWrite(client, env) {
  if (env.METER_CONFIG_ENABLED !== 'true' || !(await meterConfigTablesExist(client))) return null;
  await lockMeterConfig(client, true);
  return loadMeterConfigCatalog(client, env);
}

export async function lockMeterConfig(client, shared = false) {
  await client.query(
    shared
      ? 'SELECT pg_advisory_xact_lock_shared(728415, 0)'
      : 'SELECT pg_advisory_xact_lock(728415, 0)',
  );
}

export async function insertMeterConfigVersion(client, change) {
  await lockMeterConfig(client);
  const { factory, effectiveFrom, document, reason, baseVersion, authorId } = change;
  const {
    rows: [previous],
  } = await client.query(
    `SELECT version, effective_from FROM meter_app.meter_config_versions
     WHERE factory = $1 ORDER BY version DESC LIMIT 1`,
    [factory],
  );
  const currentVersion = previous?.version || 0;
  if (baseVersion !== currentVersion) {
    const error = new HttpError(409, 'METER_CONFIG_CHANGED');
    error.currentVersion = currentVersion;
    throw error;
  }
  if (!validMeterConfigTime(effectiveFrom) || effectiveFrom < firstMeterConfigBoundary)
    fail(400, 'INVALID_INPUT');
  if (previous && effectiveFrom <= meterConfigTime(previous.effective_from))
    fail(409, 'EFFECTIVE_FROM_CONFLICT');
  const json = canonicalJSON(document);
  if (Buffer.byteLength(json) > 192 * 1024) fail(422, 'METER_CONFIG_INVALID');
  const {
    rows: [row],
  } = await client.query(
    `INSERT INTO meter_app.meter_config_versions
       (factory, version, effective_from, author_user_id, reason, document, document_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING factory, version, effective_from, document, document_hash`,
    [
      factory,
      currentVersion + 1,
      effectiveFrom,
      authorId,
      reason,
      json,
      createHash('sha256').update(json).digest('hex'),
    ],
  );
  return envelope(row);
}

export async function auditMeterConfig(db, { requestId, userId, factory, action, outcome, meta }) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO meter_app.meter_config_audit
       (id, request_id, user_id, factory, action, outcome, request_meta)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, requestId, userId ?? null, factory ?? null, action, outcome, meta ?? {}],
  );
  return id;
}

export async function meterConfigTransaction(db, res, run) {
  try {
    return await transaction(db, run);
  } catch (error) {
    if (error?.code === 'P0150') fail(409, 'METER_CONFIG_CHANGED');
    if (
      error instanceof HttpError &&
      error.code === 'METER_CONFIG_CHANGED' &&
      error.currentVersion !== undefined
    ) {
      send(res, 409, {
        error: error.code,
        requestId: res.getHeader('X-Request-Id'),
        currentVersion: error.currentVersion,
      });
      return null;
    }
    throw error;
  }
}

export async function countAffectedMeterConfigPeriods(db, factory, at) {
  const { rows } = await db.query(
    `WITH working AS (
       SELECT p.kind, d.draft FROM meter_app.working_drafts w
       CROSS JOIN (VALUES ('daily', 'drafts'), ('workingHours', 'workingHours'),
                          ('nightShift', 'nightShifts')) p(kind, collection)
       CROSS JOIN LATERAL (SELECT w.workspace->p.collection->$1::text AS draft) d
       WHERE d.draft->>'startDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
         AND jsonb_path_exists(d.draft, '$ ? (
           exists(@.rows[*] ? (@.inactive == true ||
             exists(@.start[*] ? (@ like_regex "[^[:space:]]")) ||
             exists(@.end[*] ? (@ like_regex "[^[:space:]]")))) ||
           exists(@.utilities[*].value ? (@ like_regex "[^[:space:]]")) ||
           exists(@.utilities[*].note ? (@ like_regex "[^[:space:]]")) ||
           exists(@.water.* ? (@ like_regex "[^[:space:]]")) ||
           exists(@.airCompressor.* ? (@ like_regex "[^[:space:]]")) ||
           exists(@.additionalReadings[*].start ? (@ like_regex "[^[:space:]]")) ||
           exists(@.additionalReadings[*].end ? (@ like_regex "[^[:space:]]")) ||
           exists(@.gas.entries[*] ? (@.enabled == true || exists(@.refills[0]) ||
             exists(@.start.* ? (@ like_regex "[^[:space:]]")) ||
             exists(@.end.* ? (@ like_regex "[^[:space:]]"))))
         )')
     ), periods AS (
       SELECT 'drafts' AS source, kind,
              draft->>'startDate' AS day, draft->>'startTime' AS start_time FROM working
       UNION ALL
       SELECT 'autosaves', report_kind, start_date::text, snapshot->'draft'->>'startTime'
         FROM meter_app.period_autosaves WHERE plant = $1 AND start_date >= left($2, 10)::date
       UNION ALL
       SELECT 'checkpoints', r.report_kind, r.start_date::text, v.snapshot->'draft'->>'startTime'
         FROM meter_app.reports r JOIN meter_app.report_revisions v
         ON v.report_id = r.id AND v.revision = r.revision
         WHERE r.plant = $1 AND r.start_date >= left($2, 10)::date
     )
     SELECT source, kind, count(*)::integer AS count FROM periods
     WHERE day || 'T' || CASE WHEN kind = 'daily' THEN '08:00' ELSE start_time END >= left($2, 16)
       AND (kind = 'daily' OR start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
     GROUP BY source, kind`,
    [factory, at],
  );
  const empty = () => ({ daily: 0, workingHours: 0, nightShift: 0 });
  const affected = {
    from: at,
    before: null,
    drafts: empty(),
    autosaves: empty(),
    checkpoints: empty(),
  };
  for (const { source, kind, count } of rows) affected[source][kind] = count;
  return affected;
}
