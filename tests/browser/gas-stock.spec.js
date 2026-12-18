import { test, expect, modernWorkspace } from './fixtures.js';
import { excelWorkspace } from '../fixtures/excel-periods.mjs';
import { gasPoint, GAS_TABLE_VERSION } from '../../gas.js';
import { periodKey, workspaceDrafts } from '../../draft-records.js';
import { sameWorkspace } from '../../storage.js';
import { exampleDraft } from '../../examples.js';
import { reportSnapshot } from '../../server/report-data.js';
import { observationTime } from '../../reading-period.js';

for (const plant of ['JRE', 'UNILAND'])
  test(
    plant + ' stock increase stays visible, copyable and saveable across languages and reload',
    async ({ page, context }, info) => {
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      const point = (reading) => ({ reading, temperature: '' });
      const draft = exampleDraft(plant);
      draft.gas.entries[2] = {
        enabled: true,
        start: point('1000'),
        end: point('1050'),
        refills: [],
      };
      const expected = reportSnapshot(draft).output.reportText;
      const workspace = {
        version: 4,
        drafts: { JRE: exampleDraft('JRE'), UNILAND: exampleDraft('UNILAND'), [plant]: draft },
      };
      await page.route('**/api/auth', (r) =>
        r.fulfill({
          json: {
            available: true,
            user: {
              id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
              username: 'gas-test',
              role: 'operator',
              mustChangePassword: false,
            },
          },
        }),
      );
      await page.route('**/api/time', (r) =>
        r.fulfill({
          json: {
            unixMs: Date.UTC(2026, 8, 16, 1),
            source: 'time.cloudflare.com',
            protocol: 'NTP',
            stratum: 2,
            sampleAgeMs: 0,
            uncertaintyMs: 5,
          },
        }),
      );
      let version = 1,
        reads = 0;
      await page.route('**/api/drafts', (r) => {
        if (r.request().method() === 'POST') {
          Object.assign(workspace, r.request().postDataJSON().workspace);
          version++;
        } else reads++;
        return r.fulfill({ json: { workspace, version, updated_at: '2026-09-16T01:00:00Z' } });
      });
      let checkpoints = 0;
      await page.route('**/api/reports', (r) => {
        if (r.request().method() !== 'POST') return r.fulfill({ json: { reports: [] } });
        checkpoints++;
        return r.fulfill({ status: 500, json: { error: 'Unexpected checkpoint write' } });
      });
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.goto('/');
      await page.locator('[data-plant="' + plant + '"]').click();
      const gas = page.locator('[data-gas="N2"]');
      const value = plant === 'JRE' ? '+172.91' : '+172.23';
      await expect(gas.locator('.gas-total')).toHaveText(
        'Measured stock increase: ' + value + ' kg',
      );
      await expect(gas.locator('[data-utility]')).toHaveValue(value);
      await expect(gas.locator('.gas-status')).toHaveAttribute('data-notice', 'true');
      await expect(gas.locator('[data-gas-point="end"]')).toHaveAttribute('aria-invalid', 'false');
      await expect(page.locator('#report-preview')).toHaveValue(expected);
      await expect(page.locator('#copy-report')).toBeEnabled();
      await page.locator('#copy-report').click();
      await expect
        .poll(() =>
          page.evaluate(async () =>
            (await navigator.clipboard.readText()).replaceAll('\r\n', '\n'),
          ),
        )
        .toBe(expected);
      for (const [lang, label] of [
        ['zh-CN', '测得库存增加'],
        ['id', 'Kenaikan stok terukur'],
        ['en', 'Measured stock increase'],
      ]) {
        await page.locator('#language-select').selectOption(lang);
        await expect(gas.locator('.gas-total')).toHaveText(label + ': ' + value + ' kg');
        await expect(page.locator('#report-preview')).toHaveValue(expected);
      }
      await gas.scrollIntoViewIfNeeded();
      await gas.screenshot({ path: info.outputPath('gas-stock-increase.png') });
      const before = reads;
      await page.locator('#save-report').click();
      await expect.poll(() => reads).toBeGreaterThan(before);
      await expect(page.locator('#save-report')).not.toHaveAttribute('aria-busy', 'true');
      await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
      const saved = reportSnapshot(workspace.drafts[plant]);
      expect(saved.output.reportText).toBe(expected);
      expect(saved.output.gas[0].kg).toBeLessThan(0);
      expect(checkpoints).toBe(0);
      await page.reload();
      await page.locator('[data-plant="' + plant + '"]').click();
      await expect(gas.locator('.gas-total')).toHaveText(
        'Measured stock increase: ' + value + ' kg',
      );
      await gas.locator('[data-gas-point="end"]').fill('950');
      await expect(gas.locator('.gas-total')).toContainText('Consumption: ');
      await expect(gas.locator('.gas-status')).toBeEmpty();
      expect(await page.locator('#report-preview').inputValue()).not.toContain(
        '(measured stock increase)',
      );
      await gas.locator('[data-add-refill]').click();
      await gas.locator('[data-gas-point="before0"]').fill('990');
      await gas.locator('[data-gas-point="after0"]').fill('980');
      await expect(gas.locator('.gas-total')).toHaveText('Consumption: - kg');
      await expect(gas.locator('.gas-status')).toContainText('decreased during refill');
      await expect(page.locator('#copy-report')).toBeDisabled();
      expect(errors).toEqual([]);
    },
  );

async function setupR32(
  page,
  { legacy = false, recovery = false, conflict = false, prepare } = {},
) {
  let workspace = modernWorkspace(excelWorkspace()),
    version = 1,
    reports = 0,
    writes = 0;
  for (const collection of ['drafts', 'workingHours', 'nightShifts']) {
    const gas = workspace[collection].JRE.gas;
    if (legacy) {
      gas.version = GAS_TABLE_VERSION;
      for (const p of [
        gas.entries[3].start,
        gas.entries[3].end,
        ...gas.entries[3].refills.flatMap((e) => [e.before, e.after]),
      ])
        delete p.unit;
    } else
      gas.entries[3] = {
        enabled: false,
        start: gasPoint('R32'),
        end: gasPoint('R32'),
        refills: [],
      };
  }
  if (recovery) {
    version = 2;
    workspace.drafts.JRE.gas.entries[3].end.reading = '799';
    workspace.nightShifts.JRE.gas.entries[3].end.reading = '799';
    await page.addInitScript(
      (workspace) =>
        sessionStorage.setItem(
          'midea_energy_draft_v4_b89c2b90-bbee-4a90-bd68-a0e9fc761352',
          JSON.stringify({
            ...workspace,
            tabRecovery: { version: 1, pending: true, pendingPeriods: [] },
          }),
        ),
      workspace,
    );
    if (conflict) {
      workspace.drafts.JRE.gas.entries[3].end.reading = '798';
      workspace.nightShifts.JRE.gas.entries[3].end.reading = '798';
    }
  }
  const archived = prepare?.(workspace) ?? [];
  const legacyReadings = structuredClone(workspace),
    errors = [];
  const periods = new Map(
    [...workspaceDrafts(workspace), ...archived].map((d) => [
      periodKey(d),
      { draft: structuredClone(d), version: 1 },
    ]),
  );
  const refs = () =>
    [...periods].map(([key, record]) => ({
      key,
      version: record.version,
      id: '1e61d60e-e4b5-4c91-b7d1-6a56d9465680',
      revision: 1,
    }));
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/auth', (r) =>
    r.fulfill({
      json: {
        available: true,
        user: {
          id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
          username: 'r32-test',
          role: 'operator',
          mustChangePassword: false,
        },
      },
    }),
  );
  await page.route('**/api/time', (r) =>
    r.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
  );
  await page.route('**/api/drafts*', (r) => {
    const key = new URL(r.request().url()).searchParams.get('period');
    if (key)
      return r.fulfill({
        json: {
          key,
          draft: periods.get(key)?.draft || null,
          version: periods.get(key)?.version || 0,
        },
      });
    if (r.request().method() === 'POST') {
      writes++;
      const body = r.request().postDataJSON();
      if (body.baseVersion !== version)
        return r.fulfill({ status: 409, json: { error: 'DRAFT_CONFLICT' } });
      workspace = body.workspace;
      version++;
      for (const draft of [...(body.periods || []), ...workspaceDrafts(workspace)]) {
        const key = periodKey(draft),
          old = periods.get(key);
        if (key && (!old || !sameWorkspace(old.draft, draft)))
          periods.set(key, { draft: structuredClone(draft), version: (old?.version || 0) + 1 });
      }
    }
    return r.fulfill({
      json: {
        workspace,
        version,
        records: refs(),
        recordsChanged: true,
        updated_at: '2026-11-02T01:00:00Z',
      },
    });
  });
  await page.route('**/api/reports', (r) => {
    if (r.request().method() === 'POST') reports++;
    return r.fulfill({ json: { reports: [] } });
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/app');
  await expect(page.locator('#save-status')).toContainText(
    conflict ? 'Another tab or device' : 'All changes saved',
  );
  await page.locator('#dismiss-guide').click();
  return {
    workspace: () => workspace,
    legacyReadings,
    errors,
    reports: () => reports,
    writes: () => writes,
  };
}

for (const plant of ['JRE', 'UNILAND'])
  test(`${plant} a cleared gas observation survives loading an older matching shift and reloading`, async ({
    page,
  }) => {
    const model = await setupR32(page, {
      prepare(workspace) {
        const archived = structuredClone(workspace.workingHours[plant]);
        archived.gas.entries[0].start.reading = '62.00';
        const day = workspace.workingHours[plant],
          night = workspace.nightShifts[plant];
        day.startDate = day.endDate = night.startDate = '2026-10-25';
        night.endDate = '2026-10-26';
        return [archived];
      },
    });
    const start = page.locator('[data-gas="LPG"] [data-gas-point="start"]');
    await page.locator(`[data-plant="${plant}"]`).click();
    await expect(start).toHaveValue('60');
    await start.fill('');
    await page.keyboard.press('Control+s');
    await expect(page.locator('#save-status')).toContainText('All changes saved');
    expect(model.workspace().drafts[plant].gas.entries[0].start.reading).toBe('');

    await page.locator('#reading-mode').selectOption('workingHours');
    await page.locator('#work-date').fill('2026-10-27');
    await expect(page.locator('#work-date')).toHaveValue('2026-10-27');
    await expect(start).toHaveValue('62.00');
    await page.locator('#reading-mode').selectOption('daily');
    await expect(start).toHaveValue('');
    await page.keyboard.press('Control+s');
    await expect(page.locator('#save-status')).toContainText('All changes saved');
    await page.reload();
    await page.locator(`[data-plant="${plant}"]`).click();
    await expect(start).toHaveValue('');
    expect(model.workspace().workingHours[plant].gas.entries[0].start.reading).toBe('62.00');
    expect(model.reports()).toBe(0);
    expect(model.errors).toEqual([]);
  });

for (const [plant, mode, collection, coincident] of [
  ['UNILAND', 'daily', 'drafts', true],
  ['UNILAND', 'workingHours', 'workingHours', true],
  ['UNILAND', 'nightShift', 'nightShifts', true],
  ['UNILAND', 'daily', 'drafts', false],
  ['UNILAND', 'workingHours', 'workingHours', false],
  ['UNILAND', 'nightShift', 'nightShifts', false],
  ['JRE', 'daily', 'drafts', true],
])
  test(`${plant} ${mode} keeps gas columns separate with ${coincident ? 'coincident' : 'distinct'} endpoints`, async ({
    page,
  }) => {
    const point = (reading, temperature = '') => ({ reading, temperature });
    const entries = [
      ['LPG', point('70.00'), point('60.00')],
      ['O2', point('600.00'), point('500.00')],
      ['N2', point('610.00'), point('510.00')],
      [
        'R32',
        plant === 'JRE' ? { ...point('1000.00'), unit: 'kg' } : point('1000.00', '31.50'),
        { ...point('800.00', '29.50'), ...(plant === 'JRE' ? { unit: 'mm' } : {}) },
      ],
    ];
    const model = await setupR32(page, {
      prepare(workspace) {
        const draft = workspace[collection][plant];
        if (coincident) {
          // The workspace format allows in-progress drafts with overlapping endpoints.
          draft.startDate = draft.endDate = '2026-10-29';
          if (mode !== 'daily') draft.endTime = draft.startTime;
        }
        draft.gas.entries = entries.map(([id, start, end]) => ({
          enabled: true,
          start,
          end,
          refills: id === 'R32' ? [{ before: { ...end }, after: { ...start } }] : [],
        }));
        if (!coincident)
          for (const key of ['drafts', 'workingHours', 'nightShifts']) {
            if (key === collection) continue;
            const companion = workspace[key][plant];
            for (const side of ['start', 'end'])
              for (const source of ['start', 'end'])
                if (
                  companion[side + 'Date'] === draft[source + 'Date'] &&
                  observationTime(companion, side) === observationTime(draft, source)
                )
                  companion.gas.entries.forEach((entry, index) => {
                    entry[side] = { ...draft.gas.entries[index][source] };
                  });
          }
      },
    });
    const gas = (id, side, field = 'point') =>
      page.locator(`[data-gas="${id}"] [data-gas-${field}="${side}"]`);
    const selectPeriod = async () => {
      await page.locator(`[data-plant="${plant}"]`).click();
      await page.locator('#reading-mode').selectOption(mode);
    };
    await selectPeriod();
    for (const [id, start, end] of entries) {
      await expect(gas(id, 'start')).toHaveValue(start.reading);
      await expect(gas(id, 'end')).toHaveValue(end.reading);
      await gas(id, 'start').fill('');
      await expect(gas(id, 'end')).toHaveValue(end.reading);
      await gas(id, 'start').fill(start.reading);
      await expect(gas(id, 'end')).toHaveValue(end.reading);
      await gas(id, 'start').fill('');
    }
    if (plant === 'UNILAND') {
      await expect(gas('R32', 'start', 'temperature')).toHaveValue('31.50');
      await gas('R32', 'start', 'temperature').fill('');
    } else {
      await expect(gas('R32', 'start', 'unit')).toHaveValue('kg');
      await expect(gas('R32', 'end', 'unit')).toHaveValue('mm');
    }
    await gas('R32', 'before0').fill('');
    await expect(gas('R32', 'after0')).toHaveValue('1000.00');
    await expect(gas('R32', 'before0', 'temperature')).toHaveValue('29.50');
    await page.keyboard.press('Control+s');
    await expect(page.locator('#save-status')).toContainText('All changes saved');
    for (const [index, [, start, end]] of entries.entries()) {
      const saved = model.workspace()[collection][plant].gas.entries[index];
      expect(saved.start).toEqual({ ...start, reading: '', temperature: '', cleared: true });
      expect(saved.end).toEqual(end);
    }
    expect(model.workspace()[collection][plant].gas.entries[3].refills).toEqual([
      { before: { ...entries[3][2], reading: '' }, after: entries[3][1] },
    ]);
    await page.reload();
    await selectPeriod();
    for (const [id, , end] of entries) {
      await expect(gas(id, 'start')).toHaveValue('');
      await expect(gas(id, 'end')).toHaveValue(end.reading);
    }
    await expect(gas('R32', 'end', 'temperature')).toHaveValue('29.50');
    expect(model.reports()).toBe(0);
    expect(model.errors).toEqual([]);
  });
for (const [mode, collection, start, end, usage] of [
  ['daily', 'drafts', '1500.125', '1200.025', '300.1'],
  ['workingHours', 'workingHours', '1500.125', '1400.025', '100.1'],
  ['nightShift', 'nightShifts', '1400.025', '1200.025', '200'],
])
  test(`JRE ${mode} defaults to direct kg stock, copies raw kg and survives save/reload`, async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const model = await setupR32(page);
    await page.locator('#reading-mode').selectOption(mode);
    const card = page.locator('[data-gas="R32"]');
    await card.locator('[data-gas-enable]').check();
    for (const side of ['start', 'end']) {
      await expect(card.locator(`[data-gas-unit="${side}"]`)).toHaveValue('kg');
      await expect(card.locator(`[data-gas-unit="${side}"] option`).first()).toHaveJSProperty(
        'value',
        'kg',
      );
    }
    await expect(card.locator('[data-gas-temperature]')).toHaveCount(0);
    await card.locator('[data-gas-point="start"]').fill(start);
    await card.locator('[data-gas-point="end"]').fill(end);
    await expect(card.locator('.gas-total')).toHaveText(`Consumption: ${usage} kg`);
    await card.screenshot({ path: test.info().outputPath('r32-stock-kg.png') });
    await expect(card.locator('[data-gas-unit="end"]')).toBeDisabled();
    await expect(page.locator('#report-preview')).toHaveValue(
      new RegExp(`Refrigerant R32: ${usage.replace('.', '\\.')} Kg`),
    );
    const report = await page.locator('#report-preview').inputValue();
    await page.locator('#open-raw-export').click();
    await expect(page.locator('#raw-export-preview')).toHaveValue(
      new RegExp(`Refrigerant R32: ${end.replace('.', '\\.')} kg`),
    );
    const raw = await page.locator('#raw-export-preview').inputValue();
    expect(raw).not.toMatch(/Refrigerant R32:.*temperature/);
    await page.locator('#copy-raw-export').click();
    await expect
      .poll(() =>
        page.evaluate(async () =>
          (await navigator.clipboard.readText()).replaceAll(
            String.fromCharCode(13, 10),
            String.fromCharCode(10),
          ),
        ),
      )
      .toBe(raw);
    await page.locator('[data-close-dialog="raw-export-dialog"]').click();
    await page.keyboard.press('Control+s');
    await expect(page.locator('#save-status')).toContainText('All changes saved');
    expect(model.workspace()[collection].JRE.gas.entries[3].end).toEqual({
      reading: end,
      temperature: '',
      unit: 'kg',
    });
    for (const c of ['drafts', 'workingHours', 'nightShifts'])
      expect(model.workspace()[c].UNILAND.gas.entries[3]).toEqual(
        model.legacyReadings[c].UNILAND.gas.entries[3],
      );
    for (const language of ['zh-CN', 'id', 'en']) {
      await page.locator('#language-select').selectOption(language);
      await expect(page.locator('#report-preview')).toHaveValue(report);
    }
    await Promise.all([
      page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === '/api/drafts' &&
          r.request().method() === 'GET' &&
          r.status() === 200,
      ),
      page.reload(),
    ]);
    await expect(page.locator('#save-status')).toContainText('All changes saved');
    await page.locator('#reading-mode').selectOption(mode);
    await expect(card.locator('[data-gas-point="end"]')).toHaveValue(end);
    await expect(card.locator('[data-gas-temperature]')).toHaveCount(0);
    expect(model.reports()).toBe(0);
    expect(model.errors).toEqual([]);
  });

test('JRE kg refills and stock increases retain notices without asking for temperature', async ({
  page,
}) => {
  const model = await setupR32(page),
    card = page.locator('[data-gas="R32"]');
  await card.locator('[data-gas-enable]').check();
  await card.locator('[data-gas-point="start"]').fill('1000');
  await card.locator('[data-gas-point="end"]').fill('1150');
  await expect(card.locator('.gas-total')).toHaveText('Measured stock increase: +150 kg');
  await expect(card).toHaveAttribute('data-state', 'attention');
  await expect(card.locator('.gas-status')).not.toContainText('temperature');
  await card.locator('[data-gas-point="end"]').fill('');
  await expect(card.locator('[data-gas-unit="end"]')).toBeEnabled();
  await card.locator('[data-gas-unit="end"]').selectOption('mm');
  await expect(card.locator('[data-gas-point="end"]')).toHaveValue('');
  await card.locator('[data-gas-point="end"]').fill('550');
  await card.locator('[data-gas-temperature="end"]').fill('33.5');
  await expect(card.locator('[data-gas-point="start"]')).toHaveValue('1000');
  await card.locator('[data-gas-point="end"]').fill('');
  await card.locator('[data-gas-unit="end"]').selectOption('kg');
  await expect(card.locator('[data-gas-temperature]')).toHaveCount(0);
  await card.locator('[data-gas-point="end"]').fill('1150');
  await expect(card.locator('.gas-total')).toHaveText('Measured stock increase: +150 kg');
  await expect(page.locator('#copy-report')).toBeEnabled();
  await card.locator('[data-add-refill]').click();
  await card.locator('[data-gas-point="before0"]').fill('900');
  await card.locator('[data-gas-point="after0"]').fill('1300');
  await expect(card.locator('.gas-total')).toHaveText('Consumption: 250 kg');
  await expect(card.locator('[data-gas-temperature]')).toHaveCount(0);
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toContainText('All changes saved');
  expect(model.workspace().drafts.JRE.gas.entries[3].refills[0].after.unit).toBe('kg');
  await card.locator('[data-gas-point="after0"]').fill('800');
  await expect(card).toHaveAttribute('data-state', 'error');
  await expect(card.locator('.gas-status')).toContainText('Stock decreased');
  expect(model.errors).toEqual([]);
});

test('existing JRE mm observations keep their unit, interpolation and raw temperatures; UNILAND stays mm', async ({
  page,
}) => {
  const model = await setupR32(page, { legacy: true }),
    card = page.locator('[data-gas="R32"]');
  await expect(card.locator('[data-gas-unit="start"]')).toHaveValue('mm');
  await expect(card.locator('[data-gas-unit="start"]')).toBeDisabled();
  await expect(card.locator('[data-gas-temperature="start"]')).toHaveValue('30');
  await expect(card.locator('[data-gas-point="start"]')).toHaveValue('1000');
  const report = await page.locator('#report-preview').inputValue();
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toContainText('All changes saved');
  await page.reload();
  await expect(page.locator('#report-preview')).toHaveValue(report);
  await expect(card.locator('[data-gas-unit="end"]')).toHaveValue('mm');
  await page.locator('[data-plant="UNILAND"]').click();
  await expect(card.locator('[data-gas-unit]')).toHaveCount(0);
  await expect(card.locator('[data-gas-temperature="end"]')).toHaveValue('30');
  expect(model.errors).toEqual([]);
});

test('an identical lost legacy save response survives the kg-format upgrade without a false conflict or extra write', async ({
  page,
}) => {
  const model = await setupR32(page, { legacy: true, recovery: true }),
    card = page.locator('[data-gas="R32"]');
  await expect(card.locator('[data-gas-point="end"]')).toHaveValue('799');
  await expect(card.locator('[data-gas-unit="end"]')).toHaveValue('mm');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toContainText('All changes saved');
  expect(model.workspace().drafts.JRE.gas.entries[3].end.reading).toBe('799');
  expect(model.writes()).toBe(0);
  expect(model.errors).toEqual([]);
});

test('a different stored legacy reading remains a conflict during the kg-format upgrade', async ({
  page,
}) => {
  const model = await setupR32(page, { legacy: true, recovery: true, conflict: true });
  await expect(page.locator('[data-gas="R32"] [data-gas-point="end"]')).toHaveValue('799');
  await expect(page.locator('#save-status')).toContainText('Another tab or device');
  expect(model.workspace().drafts.JRE.gas.entries[3].end.reading).toBe('798');
  expect(model.writes()).toBe(0);
  expect(model.errors).toEqual([]);
});
