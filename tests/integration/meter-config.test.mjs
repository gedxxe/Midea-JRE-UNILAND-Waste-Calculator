import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { usersApiHandler } from '../../api/users.js';
import { createDraft, createNightShiftDraft, createWorkingHoursDraft } from '../../engine.js';
import { migrate } from '../../scripts/migrations.mjs';
import { issueSession, rateKey, sessionCookie, hashPassword } from '../../server/auth.js';
import { createPool, transaction } from '../../server/db.js';
import { draftsHandler } from '../../server/drafts.js';
import { graphsHandler } from '../../server/graphs.js';
import { reportSnapshot } from '../../server/report-data.js';
import {
  insertMeterConfigVersion,
  loadMeterConfigCatalog,
} from '../../server/meter-config-store.js';
import { buildBuiltinMeterConfig, remapMeterDraft } from '../../meter-config.js';
import { emptyWorkingHours } from '../../storage.js';
import { emptyNightShifts } from '../../observations.js';

if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL must be disposable.');
const admin = createPool(process.env.TEST_DATABASE_URL);
const name = 'meter_config_test_' + randomBytes(6).toString('hex');
const url = new URL(process.env.TEST_DATABASE_URL);
url.pathname = '/' + name;
const env = { AUTH_SECRET: randomBytes(32).toString('hex'), METER_CONFIG_ENABLED: 'true' };
const password = 'Synthetic meter configuration password';
const note = 'Synthetic equipment note visible only while signed in';
const factory = 'JRE';
const at = '2026-12-05T08:00+07:00';
let created, db, server, editor, otherAdmin, operator, initial, saved;

async function actor(username, role, encoded) {
  const id = randomUUID();
  const token = await transaction(db, async (client) => {
    const {
      rows: [user],
    } = await client.query(
      `INSERT INTO meter_app.users(id,username,password_hash,role,must_change_password)
       VALUES($1,$2,$3,$4,false) RETURNING *`,
      [id, username, encoded, role],
    );
    return issueSession(client, user);
  });
  return { Cookie: sessionCookie(env.APP_ORIGIN, token).split(';')[0], 'X-Meter-User': id };
}

async function call(path, { auth, body, headers } = {}) {
  const response = await fetch(env.APP_ORIGIN + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { Origin: env.APP_ORIGIN, 'Content-Type': 'application/json' }),
      ...auth,
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: response.status,
    headers: response.headers,
    value: response.status === 304 ? null : await response.json(),
  };
}

const candidate = (plant = factory) => {
  const document = buildBuiltinMeterConfig(plant);
  document.rows[0].notes = note;
  return document;
};
const proposal = (extra = {}) => ({
  action: 'meterConfigPublish',
  factory,
  candidate: candidate(),
  effectiveFrom: at,
  baseVersion: 0,
  reason: 'Synthetic configuration',
  password,
  ...extra,
});
const publish = (body = proposal(), auth = editor) => call('/api/users', { auth, body });

async function contents() {
  const { rows } = await db.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'meter_app'
      AND tablename NOT IN ('meter_config_versions', 'meter_config_audit', 'rate_limits', 'audit_events')
      ORDER BY tablename`);
  const snapshots = {};
  for (const { tablename } of rows) {
    assert.match(tablename, /^[a-z_]+$/);
    const {
      rows: [row],
    } = await db.query(
      `SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text)::text,'[]') AS bytes FROM meter_app.${tablename} t`,
    );
    snapshots[tablename] = row.bytes;
  }
  return snapshots;
}

function noNotes(value) {
  if (value && typeof value === 'object') {
    assert.equal(Object.hasOwn(value, 'notes'), false);
    for (const child of Object.values(value)) noNotes(child);
  }
}

before(async () => {
  // Separate databases prevent append-only fixtures and the fixed editor name
  // from interfering with the ordinary account suite running in parallel.
  await admin.query(`CREATE DATABASE ${name}`);
  created = true;
  db = createPool(url.toString());
  const beforeMigration = await loadMeterConfigCatalog(db, env);
  assert.equal(beforeMigration.enabled, false);
  assert.deepEqual(
    beforeMigration.versions.JRE.map(({ version }) => version),
    [0],
  );
});

after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  try {
    await db?.end();
    if (created) await admin.query(`DROP DATABASE ${name}`);
  } finally {
    await admin.end();
  }
});

test('migration 015 grants only select and insert and rejects owner rewrites', async () => {
  const dir = new URL('../../migrations/', import.meta.url);
  const files = (await readdir(dir)).filter((file) => /^\d+_[a-z0-9_]+\.sql$/.test(file)).sort();
  const client = await db.connect();
  try {
    // Provision the exact runtime role inside a rolled-back migration rehearsal,
    // so it is confined to this test even when the cluster hosts other test DBs.
    await client.query('BEGIN');
    await client.query(`DO $$BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='meter_app_runtime')
      THEN CREATE ROLE meter_app_runtime NOLOGIN NOINHERIT; END IF; END$$`);
    await client.query('CREATE SCHEMA meter_app');
    await client.query('GRANT USAGE ON SCHEMA meter_app TO meter_app_runtime');
    for (const file of files) await client.query(await readFile(new URL(file, dir), 'utf8'));
    for (const table of ['meter_config_versions', 'meter_config_audit']) {
      for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
        const {
          rows: [row],
        } = await client.query('SELECT has_table_privilege($1,$2,$3) AS granted', [
          'meter_app_runtime',
          'meter_app.' + table,
          privilege,
        ]);
        assert.equal(row.granted, ['SELECT', 'INSERT'].includes(privilege));
      }
      for (const sql of [
        `UPDATE meter_app.${table} SET created_at=now()`,
        `DELETE FROM meter_app.${table}`,
        `TRUNCATE meter_app.${table}`,
      ]) {
        await client.query('SAVEPOINT append_only');
        await assert.rejects(client.query(sql), { code: '23514' });
        await client.query('ROLLBACK TO SAVEPOINT append_only');
        await client.query('RELEASE SAVEPOINT append_only');
      }
      await client.query('SET LOCAL ROLE meter_app_runtime');
      for (const sql of [
        `UPDATE meter_app.${table} SET created_at=now()`,
        `DELETE FROM meter_app.${table}`,
        `TRUNCATE meter_app.${table}`,
      ]) {
        await client.query('SAVEPOINT runtime_denied');
        await assert.rejects(client.query(sql), { code: '42501' });
        await client.query('ROLLBACK TO SAVEPOINT runtime_denied');
        await client.query('RELEASE SAVEPOINT runtime_denied');
      }
      await client.query('RESET ROLE');
    }
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
  assert.deepEqual(await migrate(db), files);
  assert.deepEqual(await migrate(db), []);
  const applied = (await db.query('SELECT name,checksum FROM meter_app.migrations ORDER BY name'))
    .rows;
  for (const { name: file, checksum } of applied) {
    const sql = (await readFile(new URL(file, dir), 'utf8')).replaceAll('\r\n', '\n');
    assert.equal(checksum, createHash('sha256').update(sql).digest('hex'));
  }
  const enabled = usersApiHandler(() => db, env);
  const off = usersApiHandler(() => assert.fail('Flag-off public route constructed a pool'), {
    ...env,
    METER_CONFIG_ENABLED: 'TRUE',
  });
  const drafts = draftsHandler(() => db, env);
  server = createServer((req, res) => {
    if (req.url.startsWith('/api/drafts')) return void drafts(req, res);
    if (req.url.startsWith('/off')) return void off(req, res);
    return void enabled(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  env.APP_ORIGIN = 'http://127.0.0.1:' + server.address().port;
  const encoded = await hashPassword(password);
  editor = await actor('power-engineer', 'admin', encoded);
  otherAdmin = await actor('other-admin', 'admin', encoded);
  operator = await actor('operator', 'operator', encoded);
  const jre = createDraft(factory, '2026-12-05', '2026-12-06');
  jre.rows[0].start[0] = '101';
  initial = {
    version: 4,
    autosaveLayout: 1,
    drafts: { JRE: jre, UNILAND: createDraft('UNILAND') },
    workingHours: emptyWorkingHours(),
    nightShifts: emptyNightShifts(),
  };
  saved = await call('/api/drafts', {
    auth: operator,
    body: { workspace: initial, baseVersion: 0 },
  });
  assert.equal(saved.status, 200);
});

test('anonymous flag-off returns both v0 public templates without opening a database', async () => {
  const off = await call('/off?meterConfig=public', { auth: editor });
  assert.equal(off.status, 200);
  assert.equal(off.value.enabled, false);
  for (const plant of ['JRE', 'UNILAND']) assert.equal(off.value.configs[plant].version, 0);
  assert.equal(off.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
  assert.equal(off.headers.get('set-cookie'), null);
  noNotes(off.value);
  const after = await call('/off?meterConfig=public', {
    headers: { 'If-None-Match': off.headers.get('etag') },
  });
  assert.equal(after.status, 304);
});

test('preview shows counts and publishing appends without changing existing application rows', async () => {
  const snapshot = await contents();
  const { action, password: omitted, ...body } = proposal();
  const preview = await call('/api/users', {
    auth: editor,
    body: { ...body, action: 'meterConfigValidate' },
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.value.valid, true);
  assert.equal(preview.value.affected.drafts.daily, 1);
  assert.equal(preview.value.affected.autosaves.daily, 1);
  const invalid = await call('/api/users', {
    auth: editor,
    body: { ...body, action: 'meterConfigValidate', effectiveFrom: '2026-12-04T23:59+07:00' },
  });
  assert.equal(invalid.status, 200);
  assert.equal(invalid.value.valid, false);
  assert.ok(invalid.value.issues.some(({ code }) => code === 'EFFECTIVE_BEFORE_FLOOR'));
  assert.deepEqual(await contents(), snapshot);
  const result = await publish();
  assert.equal(result.status, 201);
  assert.equal(result.value.config.version, 1);
  assert.equal(result.value.config.effectiveFrom, at);
  assert.match(result.value.config.documentHash, /^[0-9a-f]{64}$/);
  assert.ok(result.value.auditId);
  assert.deepEqual(await contents(), snapshot);
  const response = await call('/api/users?meterConfig=versions');
  assert.equal(response.status, 401);
});

test('public projections omit seeded notes while authenticated catalog pages include them', async () => {
  const publicResponse = await call('/api/users?meterConfig=public&at=' + encodeURIComponent(at), {
    auth: editor,
  });
  assert.equal(publicResponse.status, 200);
  assert.equal(publicResponse.value.configs.JRE.version, 1);
  assert.equal(publicResponse.value.configs.UNILAND.version, 0);
  noNotes(publicResponse.value);
  assert.doesNotMatch(JSON.stringify(publicResponse.value), /Synthetic equipment note/);
  const index = await call('/api/users?meterConfig=versions', { auth: operator });
  assert.deepEqual(index.value.heads, { JRE: 1, UNILAND: 0 });
  const path = '/api/users?meterConfig=versions&factory=JRE&catalog=' + index.value.catalog;
  const signedIn = await call(path, { auth: operator });
  assert.equal(signedIn.status, 200);
  assert.equal(signedIn.headers.get('cache-control'), 'private, no-cache');
  assert.equal(signedIn.headers.get('vary'), 'Cookie, X-Meter-User');
  assert.equal(signedIn.value.versions[0].version, 0);
  assert.equal(signedIn.value.versions[1].document.rows[0].notes, note);
  const headers = { 'If-None-Match': signedIn.headers.get('etag') };
  assert.equal((await call(path, { headers, auth: operator })).status, 304);
  assert.equal((await call(path, { headers })).status, 401);
});

test('only the editor versions page includes publication metadata', async () => {
  const path = '/api/users?meterConfig=versions&factory=JRE';
  const privileged = await call(path, { auth: editor });
  assert.equal(privileged.status, 200);
  const [builtin, published] = privileged.value.versions;
  assert.equal(builtin.version, 0);
  assert.equal(Object.hasOwn(builtin, 'author'), false);
  assert.equal(Object.hasOwn(builtin, 'reason'), false);
  const { author, reason, ...ordinaryVersion } = published;
  assert.equal(author, 'power-engineer');
  assert.equal(reason, proposal().reason);
  assert.equal(ordinaryVersion.version, 1);

  const headers = { 'If-None-Match': privileged.headers.get('etag') };
  assert.equal((await call(path, { auth: editor, headers })).status, 304);
  for (const auth of [operator, otherAdmin]) {
    const ordinary = await call(path, { auth, headers });
    assert.equal(ordinary.status, 200);
    assert.notEqual(ordinary.headers.get('etag'), privileged.headers.get('etag'));
    assert.deepEqual(ordinary.value.versions, [builtin, ordinaryVersion]);
    assert.deepEqual(Object.keys(ordinary.value.versions[1]).sort(), [
      'document',
      'documentHash',
      'effectiveFrom',
      'factory',
      'version',
    ]);
  }

  const effective = '&at=' + encodeURIComponent(at);
  const resolved = await call('/api/users?meterConfig=resolved' + effective, { auth: editor });
  assert.equal(resolved.status, 200);
  assert.deepEqual(resolved.value.configs.JRE, ordinaryVersion);
  const publicPath = '/api/users?meterConfig=public' + effective;
  const anonymous = await call(publicPath);
  const withSession = await call(publicPath, { auth: editor });
  assert.equal(anonymous.status, 200);
  assert.equal(withSession.status, 200);
  assert.deepEqual(withSession.value, anonymous.value);
  assert.equal(withSession.headers.get('etag'), anonymous.headers.get('etag'));
  noNotes(anonymous.value);
  for (const config of Object.values(anonymous.value.configs)) {
    assert.equal(Object.hasOwn(config, 'author'), false);
    assert.equal(Object.hasOwn(config, 'reason'), false);
  }
});

test('an unauthorized editor, wrong password and stale base get audited and do not publish', async () => {
  for (const actor of [otherAdmin, operator])
    assert.equal((await publish(proposal(), actor)).status, 403);
  const wrong = await publish(
    proposal({
      password: 'wrong synthetic password',
      baseVersion: 1,
      effectiveFrom: '2026-12-05T09:00+07:00',
    }),
  );
  assert.equal(wrong.status, 401);
  assert.equal(wrong.value.error, 'METER_CONFIG_STEP_UP_FAILED');
  const {
    rows: [counter],
  } = await db.query('SELECT hits FROM meter_app.rate_limits WHERE key_hash=$1', [
    rateKey('meter-config:step-up:user:' + editor['X-Meter-User'], env),
  ]);
  assert.equal(counter.hits, 1);
  const rows = (
    await db.query(
      'SELECT outcome,request_meta FROM meter_app.meter_config_audit WHERE request_id=$1 ORDER BY outcome',
      [wrong.value.requestId],
    )
  ).rows;
  assert.deepEqual(rows, [
    { outcome: 'attempt', request_meta: {} },
    { outcome: 'rejected', request_meta: { code: 'METER_CONFIG_STEP_UP_FAILED' } },
  ]);
  const stale = await publish();
  assert.equal(stale.status, 409);
  assert.equal(stale.value.currentVersion, 1);
  assert.equal((await db.query('SELECT version FROM meter_app.meter_config_versions')).rowCount, 1);
});

test('concurrent edits to the same base serialize into one publish and one conflict', async () => {
  const before = await contents();
  const sameBase = proposal({ baseVersion: 1, effectiveFrom: '2026-12-05T11:00+07:00' });
  const replies = await Promise.all([publish(sameBase), publish(sameBase)]);
  assert.deepEqual(replies.map((result) => result.status).sort(), [201, 409]);
  const rows = (
    await db.query('SELECT version FROM meter_app.meter_config_versions ORDER BY version')
  ).rows;
  assert.deepEqual(rows, [{ version: 1 }, { version: 2 }]);
  assert.deepEqual(await contents(), before);
});

test('stale API drafts and direct rollback writers are fenced, including both shift markers', async () => {
  const before = await contents();
  const auth = operator;
  const changed = structuredClone(initial);
  changed.drafts.JRE.rows[0].start[0] = '102';
  const stale = await call('/api/drafts', {
    auth,
    body: { workspace: changed, baseVersion: saved.value.version },
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.value.error, 'METER_CONFIG_CHANGED');
  assert.equal(stale.value.currentVersion, 1);
  const owner = operator['X-Meter-User'];
  await assert.rejects(
    db.query('UPDATE meter_app.working_drafts SET workspace=$2 WHERE owner_id=$1', [
      owner,
      changed,
    ]),
    { code: 'P0150' },
  );
  for (const draft of [
    createWorkingHoursDraft('JRE', '2026-12-05', '10:00', '12:00'),
    createNightShiftDraft('JRE', '2026-12-05', '16:00', '07:00'),
  ]) {
    await assert.rejects(
      db.query(
        `INSERT INTO meter_app.period_autosaves
      (id,owner_id,plant,report_kind,start_date,end_date,snapshot) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [
          randomUUID(),
          owner,
          factory,
          draft.periodKind,
          draft.startDate,
          draft.endDate,
          reportSnapshot(draft, { allowPartial: true }),
        ],
      ),
      { code: 'P0150' },
    );
  }
  await assert.rejects(
    transaction(db, async (client) => {
      const id = randomUUID();
      const draft = initial.drafts.JRE;
      await client.query(
        `INSERT INTO meter_app.reports(id,owner_id,plant,start_date,end_date,revision)
      VALUES($1,$2,$3,$4,$5,1)`,
        [id, owner, factory, draft.startDate, draft.endDate],
      );
      await client.query(
        `INSERT INTO meter_app.report_revisions(report_id,revision,actor_id,snapshot)
      VALUES($1,1,$2,$3)`,
        [id, owner, reportSnapshot(draft, { allowPartial: true })],
      );
    }),
    { code: 'P0150' },
  );
  assert.deepEqual(await contents(), before);
});

test('the public route removes notes for positive versions from both factories', async () => {
  await transaction(db, (client) =>
    insertMeterConfigVersion(client, {
      factory: 'UNILAND',
      document: candidate('UNILAND'),
      effectiveFrom: at,
      baseVersion: 0,
      reason: 'Synthetic configuration',
      authorId: otherAdmin['X-Meter-User'],
    }),
  );
  const publicResponse = await call('/api/users?meterConfig=public&at=' + encodeURIComponent(at));
  assert.equal(publicResponse.status, 200);
  assert.equal(publicResponse.value.configs.JRE.version, 1);
  assert.equal(publicResponse.value.configs.UNILAND.version, 1);
  noNotes(publicResponse.value);
  const signedIn = await call('/api/users?meterConfig=versions&factory=UNILAND', {
    auth: operator,
  });
  assert.equal(signedIn.value.versions.at(-1).document.rows[0].notes, note);
  const editorPage = await call('/api/users?meterConfig=versions&factory=UNILAND', {
    auth: editor,
  });
  assert.equal(editorPage.status, 200);
  assert.equal(editorPage.value.versions.at(-1).author, 'other-admin');
  assert.equal(editorPage.value.versions.at(-1).reason, 'Synthetic configuration');
});

test('a published version with a renamed row and an added x40 meter saves, autosaves and graphs end to end', async () => {
  const head = await call('/api/users?meterConfig=versions&factory=JRE', { auth: editor });
  assert.equal(head.status, 200);
  const latest = head.value.versions.at(-1);
  const document = structuredClone(latest.document);
  const indoor = document.rows.find(({ id }) => id === 'JRE:r1');
  indoor.name = 'Indoor North';
  const added = 'meter:' + randomUUID();
  indoor.meters.push({
    id: added,
    label: 'Meter 3',
    explicitLabel: true,
    factor: { kind: 'multiply', value: '40' },
    archived: false,
  });
  const effectiveFrom = '2026-12-20T08:00+07:00';
  // Earlier cases spend the editor's step-up budget; the publish route itself is covered above.
  const inserted = await transaction(db, (client) =>
    insertMeterConfigVersion(client, {
      factory,
      document,
      effectiveFrom,
      baseVersion: latest.version,
      reason: 'Synthetic rename and added meter',
      authorId: editor['X-Meter-User'],
    }),
  );
  const catalog = await loadMeterConfigCatalog(db, env);
  const version = inserted?.version ?? latest.version + 1;
  const config = catalog.resolver.get(factory, version);
  assert.equal(config.document.rows.find(({ id }) => id === 'JRE:r1').name, 'Indoor North');

  // The client creates the period with the version in force at its start.
  const draft = createDraft(factory, '2026-12-20', '2026-12-21', config);
  assert.equal(draft.meterConfigVersion, version);
  const slot = draft.rows.findIndex((_, index) => document.rows[index]?.id === 'JRE:r1');
  assert.equal(draft.rows[slot].start.length, 3);
  draft.rows[0].start[0] = '1000';
  draft.rows[0].end[0] = '1100';
  draft.rows[slot].start = ['10', '20', '30'];
  draft.rows[slot].end = ['11', '21', '32'];

  const current = await call('/api/drafts', { auth: operator });
  const workspace = { ...structuredClone(initial), drafts: { ...initial.drafts, JRE: draft } };
  const write = await call('/api/drafts', {
    auth: operator,
    body: { workspace, baseVersion: current.value.version },
  });
  assert.equal(write.status, 200, JSON.stringify(write.value));

  const {
    rows: [stored],
  } = await db.query(
    `SELECT snapshot FROM meter_app.period_autosaves
     WHERE owner_id=$1 AND plant='JRE' AND start_date='2026-12-20' AND end_date='2026-12-21'`,
    [operator['X-Meter-User']],
  );
  assert.equal(stored.snapshot.draft.meterConfigVersion, version);
  // Indoor North = 1*250 + 1*40 + 2*40 = 370 kWh with the configured factors.
  assert.match(stored.snapshot.output.reportText, /Indoor North: 370(\.00)? kWh/);
  assert.doesNotMatch(stored.snapshot.output.reportText, /\bIndoor: /);

  const graphs = graphsHandler(() => db, env);
  const graphServer = createServer((req, res) => void graphs(req, res));
  await new Promise((resolve) => graphServer.listen(0, '127.0.0.1', resolve));
  try {
    const origin = 'http://127.0.0.1:' + graphServer.address().port;
    const response = await fetch(
      `${origin}/api/graphs?plant=JRE&start=2026-12-20&end=2026-12-20&kind=daily&view=working`,
      { headers: { ...operator, Origin: env.APP_ORIGIN } },
    );
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    const record = body.records.find(({ startDate }) => startDate === '2026-12-20');
    assert.ok(record, 'the configured period is plotted');
    assert.ok(
      Object.values(record.values ?? {}).includes(370),
      'the renamed row keeps its stable series with the configured total',
    );
  } finally {
    graphServer.closeAllConnections();
    await new Promise((resolve) => graphServer.close(resolve));
  }
});

test('a shift that starts earlier than the effective time moves to the older version', async () => {
  const catalog = await loadMeterConfigCatalog(db, env);
  const config = catalog.resolver.resolve(factory, '2026-12-20T08:00+07:00');
  const older = catalog.resolver.resolve(factory, '2026-12-20T07:30+07:00');
  assert.ok(older.version < config.version);
  const draft = createWorkingHoursDraft(factory, '2026-12-20', '08:00', '17:00', config);
  draft.rows[0].start[0] = '1000';
  const save = async (JRE, version) => {
    const current = await call('/api/drafts', { auth: operator });
    const workspace = {
      ...initial,
      ...current.value.workspace,
      workingHours: { ...initial.workingHours, JRE },
    };
    return call('/api/drafts', {
      auth: operator,
      body: { workspace, baseVersion: version ?? current.value.version },
    });
  };
  const first = await save(draft);
  assert.equal(first.status, 200, JSON.stringify(first.value));

  const earlier = remapMeterDraft({ ...draft, startTime: '07:30' }, config, older);
  // The same start with the older version is a stale writer.
  const stale = await save({ ...earlier, startTime: '08:00' });
  assert.equal(stale.value.error, 'METER_CONFIG_CHANGED');
  const moved = await save(earlier);
  assert.equal(moved.status, 200, JSON.stringify(moved.value));
  assert.equal((await save(draft)).status, 200);
  // A cleared start time has no version of its own; typing it again must work as well.
  const undated = remapMeterDraft(
    { ...draft, startTime: '' },
    config,
    catalog.resolver.get(factory, 0),
  );
  const cleared = await save(undated);
  assert.equal(cleared.status, 200, JSON.stringify(cleared.value));
  assert.equal((await save(draft)).status, 200);

  // The older version has no place for a reading of the added meter, so it stays stored.
  const slot = config.document.rows.findIndex(({ id }) => id === 'JRE:r1');
  const filled = structuredClone(draft);
  filled.rows[slot].start[2] = '30';
  assert.equal((await save(filled)).status, 200);
  const lossy = await save(earlier);
  assert.equal(lossy.status, 409);
  assert.equal(lossy.value.error, 'METER_CONFIG_CHANGED');
});
