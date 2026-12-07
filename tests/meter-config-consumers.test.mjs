import assert from 'node:assert/strict';
import test from 'node:test';
import { createDraft, calculateDraft } from '../engine.js';
import { buildExcelRow } from '../excel-row.js';
import { exportRawReading, formatBlankReadingTemplate } from '../raw-export.js';
import { exportAllRawReadings, parseRawReading } from '../raw-meter-export.js';
import { graphRecords, graphValues } from '../graph-data.js';
import { graphMetrics } from '../graph-schema.js';
import { monthlyPeriods } from '../graph-month.js';
import { prepareMeterDraftEdit, mergePeriodEdits } from '../period-document.js';
import { shareElectricityEdits } from '../observations.js';
import { restorePeriodDraft } from '../draft-records.js';
import { createDraftBackup, restoreDraftBackup } from '../draft-backup.js';
import { positiveMeterConfig } from './fixtures/meter-config-positive.mjs';
import { createMeterConfigClient } from '../ui/meter-config-client.js';

const date = '2026-12-06';
const endDate = '2026-12-07';
const filled = (draft) => {
  for (const row of draft.rows) {
    row.start.fill('1000');
    row.end.fill('1000');
  }
  return draft;
};
const outputOf = (report) => ({
  output: { reportText: report.reportSectionText, worksheetText: report.worksheetText },
});

for (const factory of ['JRE', 'UNILAND']) {
  test(`${factory} positive configuration binds reports, Excel, raw copies and templates to durable readings`, () => {
    const { config, resolver, archivedId, originalName, renamed, addedId, name, notes, column } =
      positiveMeterConfig(factory);
    const input = filled(createDraft(factory, date, endDate, config));
    const newIndex = config.document.rows.findIndex(({ id }) => id === addedId);
    const oldIndex = config.document.rows.findIndex(({ id }) => id === archivedId);
    input.rows[newIndex].start[0] = '0010,00';
    input.rows[newIndex].end[0] = '12.000';
    input.rows[oldIndex].start[0] = 'malformed archived string';
    const before = structuredClone(input);
    const report = calculateDraft(input, config);
    assert.ok(report.success);
    assert.equal(report.calculatedRows[0].id, addedId);
    assert.equal(report.calculatedRows[0].totalEnergy, 80);
    if (factory === 'JRE') assert.match(report.crossCheckText, /Sub-meter total:/);
    assert.match(report.reportSectionText, new RegExp(`1\\. ${name}: 80(?:\\.00)? kWh`));
    assert.ok(report.reportSectionText.includes(renamed + ':'));
    assert.ok(!report.reportSectionText.includes(originalName + ':'));
    assert.ok(!report.calculatedRows.some(({ id }) => id === archivedId));
    const excel = buildExcelRow(input, report, config);
    assert.equal(excel.values[excel.columns.findIndex((item) => item.column === column)], '80');
    const raw = exportRawReading(input, 'start', config);
    assert.deepEqual(raw.issues, []);
    assert.ok(raw.text.includes(`${name}: 0010,00 (Ratio 40)`));
    assert.ok(raw.text.includes('Meter config version: 1'));
    assert.ok(!raw.text.includes(notes));
    const full = exportAllRawReadings(input, 'start', config);
    assert.deepEqual(full.issues, []);
    assert.ok(full.text.includes('Gas readings:'));
    const parsed = parseRawReading(full.text, input, 'start', undefined, { lookup: resolver.get });
    assert.ok(parsed.success, JSON.stringify(parsed.issues));
    assert.equal(parsed.values[newIndex][0], '0010,00');
    assert.ok(!parsed.suppliedMeters[oldIndex][0]);
    assert.ok(!formatBlankReadingTemplate(factory, false, config).includes(notes));
    const signed = formatBlankReadingTemplate(factory, true, config, { includeNotes: true });
    assert.ok(signed.includes(notes));
    assert.ok(signed.includes(renamed + ': ____'));
    assert.ok(!signed.includes('0010,00'));
    const snapshot = { ...outputOf(report), meterConfigVersion: 1 };
    const graph = graphValues(snapshot, factory, { config });
    assert.equal(graph[addedId], 80);
    assert.equal(graph[archivedId], null);
    const old = filled(createDraft(factory, '2026-12-04', '2026-12-05'));
    const records = graphRecords(
      [
        {
          id: 'historical',
          start_date: old.startDate,
          end_date: old.endDate,
          snapshot: outputOf(calculateDraft(old)),
        },
        { id: 'configured', start_date: input.startDate, end_date: input.endDate, snapshot },
      ],
      factory,
      [],
      { lookup: resolver.get },
    );
    const historical = records.find(({ id }) => id === 'historical');
    assert.equal(historical.values[archivedId], 0);
    assert.ok(graphMetrics(factory, config, { records }).some(({ id }) => id === archivedId));
    assert.ok(
      !graphMetrics(factory, config, { records: [records.at(-1)] }).some(
        ({ id }) => id === archivedId,
      ),
    );
    assert.ok(
      graphMetrics(factory, config, { records: [], selected: [archivedId] }).some(
        ({ id }) => id === archivedId,
      ),
    );
    assert.ok(monthlyPeriods('2026-12', records));
    assert.deepEqual(input, before);
  });

  test(`${factory} adoption preserves stored readings and recovery retains source markers`, () => {
    const { config, resolver, archivedId, renamedId } = positiveMeterConfig(factory);
    const before = filled(createDraft(factory, date, endDate));
    const baseline = structuredClone(before);
    const oldConfig = resolver.get(factory, 0);
    const oldPosition = oldConfig.document.rows.findIndex(({ id }) => id === archivedId);
    before.rows[oldPosition].start[0] = '410,0550';
    const prior = structuredClone(before);
    const review = prepareMeterDraftEdit(before, resolver);
    assert.ok(review.changed);
    assert.deepEqual(before, prior);
    const hidden = config.document.rows.findIndex(({ id }) => id === archivedId);
    assert.equal(review.draft.rows[hidden].start[0], '410,0550');
    assert.equal(review.draft.meterConfigVersion, 1);
    assert.ok(
      !Object.hasOwn(
        mergePeriodEdits(before, baseline, baseline, resolver.get),
        'meterConfigVersion',
      ),
    );
    const index = config.document.rows.findIndex(({ id }) => id === renamedId);
    review.draft.rows[index].end[0] = '1111.000';
    const merged = mergePeriodEdits(before, baseline, review.draft, resolver.get);
    assert.equal(merged.rows[hidden].start[0], '410,0550');
    assert.equal(merged.rows[index].end[0], '1111.000');
    const next = createDraft(factory, endDate, '2026-12-08');
    const [, shared] = shareElectricityEdits(
      [merged, next],
      'daily',
      [{ ri: index, mi: 0, side: 'end' }],
      resolver.get,
    );
    const oldRenamedPosition = oldConfig.document.rows.findIndex(({ id }) => id === renamedId);
    assert.equal(shared.rows[oldRenamedPosition].start[0], '1111.000');
    assert.throws(() => restorePeriodDraft(merged), /configuration/i);
    const restored = restorePeriodDraft(merged, resolver.get);
    assert.equal(restored.rows[hidden].start[0], '410,0550');
    const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const raw = createDraftBackup(
      {
        version: 4,
        drafts: { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND'), [factory]: merged },
        pendingPeriods: [merged],
      },
      owner,
      '2026-12-06T01:00:00.000Z',
      resolver.get,
    );
    const recovered = restoreDraftBackup(raw, owner, resolver.get);
    assert.equal(recovered.pendingPeriods[0].meterConfigVersion, 1);
    assert.equal(recovered.drafts[factory].rows[hidden].start[0], '410,0550');
    const oldRaw = exportAllRawReadings(before, 'start');
    const imported = parseRawReading(oldRaw.text, review.draft, 'start', undefined, {
      lookup: resolver.get,
    });
    assert.ok(imported.success, JSON.stringify(imported.issues));
    assert.equal(imported.meterConfigSource, 0);
    assert.equal(imported.suppliedMeters[hidden][0], false);
  });
}

test('catalog conditionals reuse the ETag and a late private reply cannot survive an account switch', async () => {
  const { config, resolver } = positiveMeterConfig('JRE');
  let user = { id: 'synthetic-one' };
  let defer = false;
  let finish;
  const requests = [];
  const reply = (value) =>
    new Response(JSON.stringify(value), { headers: { ETag: '"synthetic"' } });
  const client = createMeterConfigClient({
    identity: () => user,
    fetch: async (path, options) => {
      const params = new URL(path, 'https://example.test').searchParams;
      requests.push(options);
      if (params.get('meterConfig') === 'public') {
        assert.equal(options.credentials, 'omit');
        assert.equal(options.headers['X-Meter-User'], undefined);
        return reply({ configs: { JRE: { factory: 'JRE', version: 1, rows: [] } } });
      }
      if (defer)
        return new Promise((resolve) => {
          finish = resolve;
        });
      if (options.headers['If-None-Match']) return new Response(null, { status: 304 });
      const factory = params.get('factory');
      const index = { enabled: true, catalog: 'heads', heads: { JRE: 1, UNILAND: 0 } };
      if (!factory) return reply(index);
      const versions =
        factory === 'JRE' ? [resolver.get(factory, 0), config] : [resolver.get(factory, 0)];
      return reply({ ...index, factory, versions, nextAfter: null });
    },
  });
  assert.equal(await client.refresh(), true);
  assert.equal(requests.length, 3);
  assert.equal(await client.refresh({ force: true }), true);
  assert.equal(requests.length, 4);
  assert.equal(requests.at(-1).headers['If-None-Match'], '"synthetic"');
  await client.publicConfig('JRE');
  defer = true;
  const oldAccount = client.refresh({ force: true });
  user = { id: 'synthetic-two' };
  client.reset();
  finish(reply({ enabled: false }));
  assert.equal(await oldAccount, false);
  assert.equal(client.get('JRE', 1), undefined);
  assert.equal(client.isReady(), false);
});

test('legacy period readers still work as direct map callbacks', () => {
  const drafts = ['JRE', 'UNILAND'].map((factory) => createDraft(factory, date, endDate));
  assert.deepEqual(
    drafts.map(restorePeriodDraft),
    drafts.map((draft) => restorePeriodDraft(draft)),
  );
});

test('merging an older edit with a newer stored copy keeps readings in meters added later', () => {
  const { config, resolver } = positiveMeterConfig('JRE');
  const seed = createDraft('JRE', '2026-12-06', '2026-12-07');
  const stored = prepareMeterDraftEdit(structuredClone(seed), resolver).draft;
  const added = config.document.rows.findIndex(({ id }) => id.startsWith('row:'));
  stored.rows[added].start[0] = '77.5';
  const edited = structuredClone(seed);
  edited.rows[1].end[0] = '12.0';
  const merged = mergePeriodEdits(stored, seed, edited, resolver.get);
  assert.equal(merged.meterConfigVersion, 1);
  assert.equal(merged.rows[added].start[0], '77.5');
  assert.ok(JSON.stringify(merged.rows).includes('"12.0"'));
});
