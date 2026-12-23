import { fail, uuid, endpoint, appOrigin, checkOrigin, readBody, send } from './http.js';
import { randomUUID } from 'node:crypto';
import { periodKind, reportLinkKey } from '../reading-period.js';
import { samePeriodContent, workspaceDrafts, periodKey } from '../storage.js';
import { audit, requireUser, lockUser, limit } from './auth.js';
import { readPeriodReferences } from './period-autosaves.js';
import { gasFormatDowngrade } from '../gas.js';
import {
  assertStoredMeterConfigVersion,
  catalogLookup,
  loadMeterConfigForWrite,
  meterConfigTransaction,
  resolveDraftConfig,
} from './meter-config-store.js';
import { getPool } from './db.js';
import { reportSnapshot } from './report-data.js';

// One document per owner/plant/mode/period. Working copies do not replace checkpoints.
export async function listReportDocuments(db, owner, plant, kind, offset) {
  return (
    await db.query(
      `SELECT * FROM (
    SELECT a.id,a.plant,a.start_date::text,a.end_date::text,a.report_kind,
     GREATEST(COALESCE(r.revision,0),1) AS revision,COALESCE(r.revision,0) AS checkpoint_revision,
     a.saved_at AS updated_at,true AS autosaved,COALESCE((a.snapshot->>'complete')::boolean,false) AS complete
    FROM meter_app.period_autosaves a LEFT JOIN meter_app.reports r
     ON r.owner_id=a.owner_id AND r.plant=a.plant AND r.report_kind=a.report_kind AND r.start_date=a.start_date AND r.end_date=a.end_date
    WHERE a.owner_id=$1 AND ($2::text IS NULL OR a.plant=$2) AND a.report_kind=$3
    UNION ALL
    SELECT r.id,r.plant,r.start_date::text,r.end_date::text,r.report_kind,r.revision,r.revision AS checkpoint_revision,r.updated_at,false AS autosaved,true AS complete
    FROM meter_app.reports r WHERE r.owner_id=$1 AND ($2::text IS NULL OR r.plant=$2) AND r.report_kind=$3
    AND NOT EXISTS(SELECT 1 FROM meter_app.period_autosaves a WHERE a.owner_id=r.owner_id AND a.plant=r.plant AND a.report_kind=r.report_kind AND a.start_date=r.start_date AND a.end_date=r.end_date)
   ) documents ORDER BY updated_at DESC,id LIMIT 21 OFFSET $4`,
      [owner, plant, kind, offset],
    )
  ).rows;
}
export async function readReportDocument(db, owner, id, kind, requested) {
  // Read working content and checkpoint metadata from one PostgreSQL statement snapshot.
  const document = (
    await db.query(
      `SELECT r.revision,a.snapshot,a.saved_at FROM (VALUES($1::uuid,$2::uuid,$3::text)) v(id,owner_id,kind)
       LEFT JOIN meter_app.reports r ON r.id=v.id AND r.owner_id=v.owner_id AND r.report_kind=v.kind
       LEFT JOIN meter_app.period_autosaves a ON a.id=v.id AND a.owner_id=v.owner_id AND a.report_kind=v.kind
       WHERE r.id IS NOT NULL OR a.id IS NOT NULL`,
      [id, owner, kind],
    )
  ).rows[0];
  if (!document) fail(404, 'NOT_FOUND');
  const saved = document.revision ? document : null;
  const working = document.snapshot ? document : null;
  const selected = requested === null ? null : Number(requested);
  if (selected !== null && (!Number.isSafeInteger(selected) || selected < 1))
    fail(400, 'INVALID_INPUT');
  const checkpointRevision = saved?.revision || 0;
  const metadata = {
    id,
    latestRevision: Math.max(1, checkpointRevision),
    checkpointRevision,
    hasAutosave: !!working,
  };
  if (working && (selected === null || (!saved && selected === 1)))
    return {
      ...metadata,
      revision: Math.max(1, checkpointRevision),
      autosaved: true,
      created_at: working.saved_at,
      snapshot: working.snapshot,
    };
  const number = selected ?? checkpointRevision;
  const revision = (
    await db.query(
      'SELECT revision,snapshot,created_at FROM meter_app.report_revisions WHERE report_id=$1 AND revision=$2',
      [id, number],
    )
  ).rows[0];
  if (!revision) fail(404, 'NOT_FOUND');
  return { ...metadata, ...revision, autosaved: false };
}

export async function saveCheckpoint(client, user, body, snapshot) {
  const modern = body.autosaveLayout === 1,
    draft = snapshot.draft,
    kind = periodKind(draft),
    editing = body.id !== undefined && body.id !== null;
  if (editing) uuid(body.id);
  if (
    (editing || modern) &&
    (!Number.isSafeInteger(body.baseRevision) || body.baseRevision < (modern ? 0 : 1))
  )
    fail(400, 'INVALID_INPUT');
  if (modern && (!Number.isSafeInteger(body.workspaceVersion) || body.workspaceVersion < 0))
    fail(400, 'INVALID_INPUT');
  if (editing) {
    const target = (
      await client.query(
        `SELECT plant,report_kind,start_date::text,end_date::text FROM meter_app.reports WHERE id=$1 AND owner_id=$2
      UNION ALL SELECT plant,report_kind,start_date::text,end_date::text FROM meter_app.period_autosaves WHERE id=$1 AND owner_id=$2 LIMIT 1`,
        [body.id, user.id],
      )
    ).rows[0];
    if (!target) fail(404, 'NOT_FOUND');
    if (
      target.plant !== draft.plantKey ||
      target.report_kind !== kind ||
      target.start_date !== draft.startDate ||
      target.end_date !== draft.endDate
    )
      fail(409, 'PERIOD_CHANGED');
  }
  const params = [user.id, draft.plantKey, kind, draft.startDate, draft.endDate];
  const report = (
    await client.query(
      'SELECT id,revision FROM meter_app.reports WHERE owner_id=$1 AND plant=$2 AND report_kind=$3 AND start_date=$4 AND end_date=$5 FOR UPDATE',
      params,
    )
  ).rows[0];
  const working = (
    await client.query(
      'SELECT id,snapshot FROM meter_app.period_autosaves WHERE owner_id=$1 AND plant=$2 AND report_kind=$3 AND start_date=$4 AND end_date=$5',
      params,
    )
  ).rows[0];
  assertStoredMeterConfigVersion(body.draft, working?.snapshot?.draft);
  if (gasFormatDowngrade(working?.snapshot?.draft?.gas, body.draft?.gas))
    fail(409, 'DRAFT_FORMAT_CHANGED');
  if (!modern && working) fail(409, 'AUTOSAVE_FORMAT_CHANGED');
  const workspace = modern
    ? (
        await client.query(
          'SELECT workspace,version,updated_at FROM meter_app.working_drafts WHERE owner_id=$1',
          [user.id],
        )
      ).rows[0]
    : null;
  const id = report?.id || working?.id || randomUUID();
  if (report) {
    const previous = (
      await client.query(
        'SELECT snapshot FROM meter_app.report_revisions WHERE report_id=$1 AND revision=$2',
        [report.id, report.revision],
      )
    ).rows[0];
    assertStoredMeterConfigVersion(body.draft, previous?.snapshot?.draft);
    if (gasFormatDowngrade(previous?.snapshot?.draft?.gas, body.draft?.gas))
      fail(409, 'DRAFT_FORMAT_CHANGED');
    if (previous && samePeriodContent(previous.snapshot, snapshot))
      return {
        id,
        revision: report.revision,
        snapshot: previous.snapshot,
        unchanged: true,
        created: false,
        ...(modern
          ? {
              workspace: workspace?.workspace || null,
              workspaceVersion: workspace?.version || 0,
              updated_at: workspace?.updated_at,
              records: await readPeriodReferences(
                client,
                user.id,
                workspaceDrafts(workspace?.workspace),
              ),
            }
          : {}),
      };
    if (!editing && !modern) fail(409, 'ALREADY_EXISTS');
    if (body.baseRevision !== report.revision) fail(409, 'REVISION_CONFLICT');
  } else if (modern && body.baseRevision !== 0) fail(409, 'REVISION_CONFLICT');
  if (modern && (!workspace?.workspace || workspace.version !== body.workspaceVersion))
    fail(409, 'DRAFT_CONFLICT');
  const revision = (report?.revision || 0) + 1;
  if (report)
    await client.query('UPDATE meter_app.reports SET revision=$2,updated_at=now() WHERE id=$1', [
      id,
      revision,
    ]);
  else
    await client.query(
      'INSERT INTO meter_app.reports(id,owner_id,plant,start_date,end_date,revision,report_kind) VALUES($1,$2,$3,$4,$5,1,$6)',
      [id, user.id, draft.plantKey, draft.startDate, draft.endDate, kind],
    );
  await client.query(
    'INSERT INTO meter_app.report_revisions(report_id,revision,actor_id,snapshot) VALUES($1,$2,$3,$4)',
    [id, revision, user.id, JSON.stringify(snapshot)],
  );
  await audit(client, user.id, report ? 'report.revised' : 'report.created', id);
  if (!modern) return { id, revision, snapshot, created: !report };
  const next = structuredClone(workspace.workspace);
  next.autosaveLayout = 1;
  next.reportLinks ??= {};
  next.reportLinks[reportLinkKey(draft)] = {
    id,
    revision,
    startDate: draft.startDate,
    endDate: draft.endDate,
  };
  await client.query(
    `INSERT INTO meter_app.period_autosaves(id,owner_id,plant,report_kind,start_date,end_date,snapshot,base_revision)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(owner_id,plant,report_kind,start_date,end_date) DO UPDATE SET
    snapshot=excluded.snapshot,base_revision=excluded.base_revision,version=period_autosaves.version+1,saved_at=now()`,
    [
      id,
      user.id,
      draft.plantKey,
      kind,
      draft.startDate,
      draft.endDate,
      JSON.stringify(snapshot),
      revision,
    ],
  );
  const version = workspace.version + 1;
  const saved = await client.query(
    'UPDATE meter_app.working_drafts SET workspace=$2,version=$3,updated_at=now() WHERE owner_id=$1 RETURNING updated_at',
    [user.id, JSON.stringify(next), version],
  );
  return {
    id,
    revision,
    snapshot,
    created: !report,
    workspace: next,
    workspaceVersion: version,
    updated_at: saved.rows[0].updated_at,
    records: await readPeriodReferences(client, user.id, workspaceDrafts(next)),
  };
}

export function reportsHandler(database = getPool, env = process.env) {
  return endpoint(async (req, res) => {
    if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32) fail(503, 'NOT_CONFIGURED');
    const origin = appOrigin(env),
      db = database();
    if (!['GET', 'POST'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST');
      fail(405, 'METHOD_NOT_ALLOWED');
    }
    if (req.method === 'POST') checkOrigin(req, origin);
    const user = await requireUser(db, req, origin),
      params = new URL(req.url, origin).searchParams;
    if (req.method === 'GET') {
      await limit(db, 'reads:' + user.id, 600, env);
      const kind = params.get('kind') || 'daily';
      if (!['daily', 'workingHours', 'nightShift'].includes(kind)) fail(400, 'INVALID_INPUT');
      const id = params.get('id');
      if (id) {
        uuid(id);
        return send(
          res,
          200,
          await readReportDocument(db, user.id, id, kind, params.get('revision')),
        );
      }
      const page = Number(params.get('page') || 0),
        plant = params.get('plant') || null;
      if (
        !Number.isSafeInteger(page) ||
        page < 0 ||
        page > 5000 ||
        (plant && !['JRE', 'UNILAND'].includes(plant))
      )
        fail(400, 'INVALID_INPUT');
      const rows = await listReportDocuments(db, user.id, plant, kind, page * 20);
      return send(res, 200, { reports: rows.slice(0, 20), hasMore: rows.length > 20 });
    }
    await limit(db, 'reports:' + user.id, 120, env);
    const body = await readBody(req),
      modern = body.autosaveLayout === 1;
    if (!modern && periodKey(body.draft)) {
      const known = await db.query(
        'SELECT 1 FROM meter_app.period_autosaves WHERE owner_id=$1 AND plant=$2 AND report_kind=$3 AND start_date=$4 AND end_date=$5',
        [
          user.id,
          body.draft.plantKey,
          body.draft.periodKind || 'daily',
          body.draft.startDate,
          body.draft.endDate,
        ],
      );
      if (known.rowCount) fail(409, 'AUTOSAVE_FORMAT_CHANGED');
    }
    const flagOff = env.METER_CONFIG_ENABLED !== 'true';
    const legacy = flagOff ? reportSnapshot(body.draft, { allowPartial: modern }) : null;
    if (legacy && modern && !periodKey(legacy.draft)) fail(422, 'PERIOD_REQUIRED');
    const result = await meterConfigTransaction(db, res, async (client) => {
      await lockUser(client, user, { exclusive: true });
      const catalog = await loadMeterConfigForWrite(client, env);
      const config = resolveDraftConfig(catalog, body.draft);
      const snapshot =
        legacy ??
        reportSnapshot(body.draft, {
          allowPartial: modern,
          config,
          lookup: catalogLookup(catalog),
        });
      if (modern && !periodKey(snapshot.draft)) fail(422, 'PERIOD_REQUIRED');
      return saveCheckpoint(client, user, body, snapshot);
    });
    if (result) send(res, result.created ? 201 : 200, result);
  });
}
