import { test, expect, modernWorkspace } from './fixtures.js';
import { formatBlankReadingTemplate, exportAllRawReadings } from '../../raw-export.js';
import {
  createDraft,
  createWorkingHoursDraft,
  createNightShiftDraft,
  calculateDraft,
} from '../../engine.js';
import { periodKey } from '../../storage.js';
import { PLANT_SCHEMAS } from '../../schema.js';
import { reportPeriods } from '../fixtures/report-periods.mjs';
import { excelWorkspace } from '../fixtures/excel-periods.mjs';
import { parseReading } from '../../importer.js';
import { readFile } from 'node:fs/promises';
import { buildExcelRow, excelRowToTSV } from '../../excel-row.js';

const cell = (page, row, side = 'start', meter = 0) =>
  page.locator(
    '.meter-input[data-row="' + row + '"][data-side="' + side + '"][data-meter="' + meter + '"]',
  );
// Autosave coalesces for up to five seconds before the HTTP acknowledgment can arrive.
const autosaveAckTimeout = 10000;
const expectSynced = (page) =>
  expect(page.locator('#save-status')).toContainText('All changes saved', {
    timeout: autosaveAckTimeout,
  });
async function setup(page, filled = false) {
  const workspace = { version: 4, drafts: {}, workingHours: {}, nightShifts: {} };
  for (const plant of ['JRE', 'UNILAND']) {
    const periods = filled
      ? reportPeriods(plant, '2026-10-27')
      : [
          createDraft(plant, '2026-10-27', '2026-10-28'),
          createWorkingHoursDraft(plant, '2026-10-27'),
          createNightShiftDraft(plant, '2026-10-27'),
        ];
    ['drafts', 'workingHours', 'nightShifts'].forEach(
      (key, i) => (workspace[key][plant] = periods[i]),
    );
  }
  const savedPeriods = new Map();
  let state = modernWorkspace(workspace),
    version = 1,
    nextAckDelay = 0;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/time', (r) =>
    r.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
  );
  await page.route('**/api/auth', (r) =>
    r.fulfill({
      json: {
        available: true,
        user: {
          id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
          username: 'import-test',
          role: 'operator',
          mustChangePassword: false,
        },
      },
    }),
  );
  await page.route('**/api/drafts', async (r) => {
    if (r.request().method() === 'POST') {
      const body = r.request().postDataJSON();
      state = body.workspace;
      for (const draft of [
        ...(body.periods || []),
        ...['drafts', 'workingHours', 'nightShifts'].flatMap((key) =>
          Object.values(state[key] || {}),
        ),
      ])
        if (periodKey(draft)) savedPeriods.set(periodKey(draft), structuredClone(draft));
      version++;
      const delay = nextAckDelay;
      nextAckDelay = 0;
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    }
    return r.fulfill({ json: { workspace: state, version, updated_at: '2026-10-27T01:00:00Z' } });
  });
  await page.route('**/api/drafts?**', (r) => {
    const key = new URL(r.request().url()).searchParams.get('period');
    return r.fulfill({
      json: { key, draft: savedPeriods.get(key) || null, version: savedPeriods.has(key) ? 1 : 0 },
    });
  });
  await page.goto('/app');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  return {
    errors,
    workspace: () => structuredClone(state),
    periods: () => structuredClone([...savedPeriods.values()]),
    delayNextAck: (milliseconds) => {
      nextAckDelay = milliseconds;
    },
  };
}
async function apply(page, text, side = 'end') {
  await page.locator('#open-import').click();
  await page.selectOption('#import-side', side);
  await page.locator('#import-text').fill(text);
  await page.locator('#apply-import').click();
}
for (const plant of ['JRE', 'UNILAND']) {
  for (const mode of ['daily', 'workingHours', 'nightShift']) {
    test(plant + ' filled blank template imports every meter in ' + mode, async ({ page }) => {
      const { errors } = await setup(page);
      await page.locator('[data-plant="' + plant + '"]').click();
      await page.selectOption('#reading-mode', mode);
      const meterCount = PLANT_SCHEMAS[plant].rows.reduce(
        (count, row) => count + row.factors.length,
        0,
      );
      for (const side of ['start', 'end']) {
        const date = mode === 'workingHours' || side === 'start' ? '27/10/2026' : '28/10/2026';
        const time =
          mode === 'nightShift'
            ? side === 'start'
              ? '17:00'
              : '08:00'
            : side === 'start'
              ? '08:00'
              : '17:00';
        let slot = 0;
        const values = [];
        const text = formatBlankReadingTemplate(plant, mode !== 'daily')
          .replace('DD/MM/YYYY', date)
          .replace('HH:MM', time)
          .replaceAll('____', () => {
            const value = String(1000 + (side === 'end' ? 10 : 0) + ++slot) + ',123456';
            values.push(value);
            return value;
          });
        const otherFlow =
          plant === 'JRE'
            ? await page.locator('#air-flow-' + (side === 'start' ? 'end' : 'start')).inputValue()
            : null;
        expect(values).toHaveLength(meterCount + (plant === 'JRE' ? 1 : 0));
        await apply(page, text, side);
        await expect(page.locator('#import-dialog')).toBeHidden();
        expect(
          await page
            .locator('.meter-input[data-side="' + side + '"]')
            .evaluateAll((inputs) => inputs.map((i) => i.value)),
        ).toEqual(values.slice(0, meterCount));
        if (plant === 'JRE') {
          await expect(page.locator('#air-flow-' + side)).toHaveValue(values[meterCount]);
          await expect(
            page.locator('#air-flow-' + (side === 'start' ? 'end' : 'start')),
          ).toHaveValue(otherFlow);
        }
      }
      expect(errors).toEqual([]);
    });
  }
  test(
    plant + ' partial imports preserve exact observations and leave new dates unknown',
    async ({ page }, info) => {
      const { errors } = await setup(page, true);
      await page.locator('[data-plant="' + plant + '"]').click();
      const partial = formatBlankReadingTemplate(plant)
        .replace('DD/MM/YYYY', '28/10/2026')
        .replace('____', '1099');
      await apply(page, partial);
      await expect(page.locator('#import-dialog')).toBeHidden();
      await expect(cell(page, 0, 'end')).toHaveValue('1099');
      await expect(cell(page, 1, 'end')).toHaveValue('1010');
      await apply(page, partial.replace('28/10/2026', '29/10/2026'));
      await expect(page.locator('#import-dialog')).toBeHidden();
      await expect(cell(page, 0, 'end')).toHaveValue('1099');
      await expect(cell(page, 1, 'end')).toHaveValue('');
      await expect(cell(page, 1)).toHaveValue('1010');
      await page.locator('#open-import').click();
      await expect(page.locator('#import-format')).toContainText(
        plant + ': ' + PLANT_SCHEMAS[plant].rows.length + ' equipment',
      );
      await page.locator('#import-text').fill(formatBlankReadingTemplate(plant));
      await page.locator('#apply-import').click();
      await expect(page.locator('#import-feedback')).toContainText('Enter one reading date');
      await expect(page.locator('#import-feedback')).not.toContainText('invalid format');
      await page
        .locator('#import-text')
        .fill(partial.replace('1. Total: 1099', '1. Total: <img src=x onerror=alert(1)>'));
      await page.locator('#apply-import').click();
      await expect(page.locator('#import-feedback')).toContainText('meter 1: use a number');
      expect(await page.locator('#import-feedback img').count()).toBe(0);
      await page
        .locator('#import-dialog')
        .screenshot({ path: info.outputPath('import-feedback-' + plant + '.png') });
      await page
        .locator('#import-text')
        .fill(partial.replace(plant, plant === 'JRE' ? 'UNILAND' : 'JRE'));
      await page.locator('#apply-import').click();
      await expect(page.locator('#import-feedback')).toContainText('Select that factory first.');
      await page.locator('#import-dialog form button').click();
      await expect(cell(page, 0, 'end')).toHaveValue('1099');
      await expect(cell(page, 1, 'end')).toHaveValue('');
      expect(errors).toEqual([]);
    },
  );
}
test('timed placeholder uses the selected time and old UNILAND lists retain new meter slots', async ({
  page,
}) => {
  const { errors } = await setup(page, true);
  await page.locator('[data-plant="UNILAND"]').click();
  await page.selectOption('#reading-mode', 'workingHours');
  const partial = formatBlankReadingTemplate('UNILAND', true)
    .replace('DD/MM/YYYY', '27/10/2026')
    .replace('____', '1044')
    .split('\n')
    .filter((line) => !/^\d+[.)] (SV window|Painting|Dryer):/.test(line))
    .join('\n');
  await apply(page, partial);
  await expect(page.locator('#import-dialog')).toBeHidden();
  await expect(cell(page, 0, 'end')).toHaveValue('1044');
  await expect(page.locator('#end-reading-date')).toContainText('17:00');
  for (const name of ['SV window', 'Painting', 'Dryer']) {
    const ri = PLANT_SCHEMAS.UNILAND.rows.findIndex((r) => r.name === name);
    await expect(cell(page, ri, 'end')).toHaveValue('1004');
  }
  expect(errors).toEqual([]);
});
test('parent checks group meters, navigate exactly and clear private details on collapse and logout', async ({
  page,
}, info) => {
  const { errors } = await setup(page, true);
  await cell(page, 18, 'end').fill('1001');
  await page.locator('#check-data').click();
  const note = page
    .locator('#validation-list .meter-comparison')
    .filter({ hasText: 'exceed Electricity Building 2#' });
  await expect(note).toHaveCount(1);
  await expect(page.locator('#validation-list > li').first()).toHaveClass('meter-comparison');
  await expect(note.locator('strong').filter({ hasText: 'Heat Exchanger' })).toHaveCount(1);
  await expect(note.locator('.comparison-values')).toContainText('Parent meter: 1 kWh');
  await expect(note.locator('.comparison-values')).toBeVisible();
  await expect(note.locator('[data-related-row="5"]')).toHaveCount(4);
  const report = await page.locator('#report-preview').inputValue();
  for (const lang of ['zh-CN', 'id', 'en']) {
    await page.selectOption('#language-select', lang);
    await expect(page.locator('#report-preview')).toHaveValue(report);
  }
  await page
    .locator('#validation-panel')
    .screenshot({ path: info.outputPath('grouped-parent-checks.png') });
  await page.locator('#search-meter').fill('Indoor');
  await page.locator('#only-incomplete').check();
  await note.locator('[data-related-row="5"][data-related-meter="2"]').click();
  await expect(cell(page, 5, 'start', 2)).toBeFocused();
  await expect(page.locator('#search-meter')).toHaveValue('');
  await expect(page.locator('#only-incomplete')).not.toBeChecked();
  await page.locator('#check-data').click();
  await expect(page.locator('#validation-list')).toBeEmpty();
  await page.locator('#check-data').click();
  await expect(page.locator('#validation-list .comparison-values')).not.toHaveCount(0);
  await page.route('**/api/auth', (r) => r.fulfill({ json: { available: true, user: null } }));
  page.on('dialog', (d) => d.accept());
  await page.locator('#account-session > summary').click();
  await page.locator('#logout').click();
  await expect(page.locator('#report-workspace')).toBeHidden();
  await expect(page.locator('#validation-list')).toBeEmpty();
  expect(errors).toEqual([]);
});

for (const plant of ['JRE', 'UNILAND'])
  for (const [mode, index, collection, range, time] of [
    ['daily', 0, 'drafts', '07:00–08:00', '08:00'],
    ['workingHours', 1, 'workingHours', '18:00-19:00', '18:00'],
    ['nightShift', 2, 'nightShifts', '07:00—08:00', '07:00'],
  ])
    test(`${plant} ${mode} raw range imports preserve opposite readings, Undo and reload`, async ({
      page,
    }) => {
      test.setTimeout(45000); // Three bounded autosave acknowledgments plus navigation/reload.
      const { errors, workspace, delayNextAck } = await setup(page, true);
      await page.locator(`[data-plant="${plant}"]`).click();
      await page.selectOption('#reading-mode', mode);
      const before = workspace();
      const source = reportPeriods(plant, '2026-10-27')[index];
      source.rows.forEach((r) => r.end.fill('001234,123456'));
      source.water = { start: '100', end: '00200,123456' };
      if (plant === 'JRE') {
        source.additionalReadings = Array.from({ length: 4 }, () => ({
          start: '100',
          end: '00200,123456',
        }));
        source.airCompressor = { start: '100', end: '00200,123456' };
      }
      source.gas.entries.forEach((g, i) => {
        g.enabled = true;
        g.end = {
          reading: '00200,123456',
          temperature: i === 3 && plant === 'UNILAND' ? '25.5' : '',
          ...(i === 3 && plant === 'JRE' ? { unit: 'kg' } : {}),
        };
      });
      const originalRaw = exportAllRawReadings(source).text;
      expect(originalRaw).not.toBe('');
      const text = originalRaw
        .replace(/^Reading time:.*\n/m, '')
        .replace(/^(\d{2}\/\d{2}\/\d{4})$/m, '$1 (Morning)\nReading time: ' + range + ' WIB')
        .replace(/\n\n/g, '\n')
        .replace(/: /g, '：');
      await apply(page, text);
      await expect(page.locator('#import-dialog')).toBeHidden();
      await expect(cell(page, 0, 'end')).toHaveValue('001234,123456');
      await expect(cell(page, 0, 'start')).toHaveValue(before[collection][plant].rows[0].start[0]);
      await expect(page.locator('#water-end')).toHaveValue('00200,123456');
      if (mode === 'daily')
        await expect(page.locator('#toast')).toContainText('08:00 WIB boundary');
      else await expect(page.locator('#end-reading-date')).toContainText(time);
      await expectSynced(page);
      const saved = workspace()[collection][plant];
      expect(saved.rows[0].start).toEqual(before[collection][plant].rows[0].start);
      expect(saved.rows[0].end).toEqual(source.rows[0].end);
      expect(saved.water.end).toBe('00200,123456');
      expect(saved.gas.entries[3].end.reading).toBe('00200,123456');
      if (plant === 'JRE') {
        expect(saved.additionalReadings[3].end).toBe('00200,123456');
        expect(saved.airCompressor.end).toBe('00200,123456');
      }
      delayNextAck(600);
      const undoAcknowledged = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/drafts' &&
          response.request().method() === 'POST',
        { timeout: autosaveAckTimeout },
      );
      await page.locator('#undo-change').click();
      await expect(cell(page, 0, 'end')).toHaveValue(before[collection][plant].rows[0].end[0]);
      await expect(page.locator('#save-status')).not.toContainText('All changes saved');
      const acknowledgment = await undoAcknowledged;
      expect(acknowledgment.status()).toBe(200);
      expect(acknowledgment.request().postDataJSON().workspace[collection][plant]).toEqual(
        before[collection][plant],
      );
      await expectSynced(page);
      expect(workspace()[collection][plant]).toEqual(before[collection][plant]);
      await apply(page, text);
      await expect(page.locator('#import-dialog')).toBeHidden();
      await expectSynced(page);
      await page.reload();
      await page.locator(`[data-plant="${plant}"]`).click();
      await page.selectOption('#reading-mode', mode);
      await expect(cell(page, 0, 'end')).toHaveValue('001234,123456');
      await expect(cell(page, 0, 'start')).toHaveValue(before[collection][plant].rows[0].start[0]);
      expect(errors).toEqual([]);
    });

test('import loads a stored destination before changing values and rejects a failed read', async ({
  page,
}) => {
  const { errors } = await setup(page, true);
  const target = reportPeriods('JRE', '2026-10-28')[0];
  target.rows[0].start[0] = '5000';
  target.rows[1].end[0] = '6000';
  const before = structuredClone(target);
  let fail = true,
    reads = 0;
  await page.route('**/api/drafts?**', (r) => {
    reads++;
    return fail
      ? r.fulfill({ status: 503, json: { error: 'UNAVAILABLE' } })
      : r.fulfill({ json: { key: periodKey(target), draft: target, version: 2 } });
  });
  const partial = formatBlankReadingTemplate('JRE')
    .replace('DD/MM/YYYY', '29/10/2026')
    .replace('____', '7000');
  await apply(page, partial);
  await expect(page.locator('#import-feedback')).toContainText(
    'Could not load the destination period',
  );
  await expect(cell(page, 0, 'end')).toHaveValue('1010');
  fail = false;
  await page.locator('#apply-import').click();
  await expect(page.locator('#import-dialog')).toBeHidden();
  await expect(cell(page, 0, 'start')).toHaveValue('5000');
  await expect(cell(page, 0, 'end')).toHaveValue('7000');
  await expect(cell(page, 1, 'end')).toHaveValue('6000');
  expect(reads).toBe(2);
  expect(target).toEqual(before);
  expect(errors).toEqual([]);
});

test('full timed import loads destination utilities, preserves the other boundary and cancels a late read', async ({
  page,
}) => {
  const { errors, workspace } = await setup(page, true);
  await page.selectOption('#reading-mode', 'workingHours');
  const [daily, day, night] = reportPeriods('JRE', '2026-11-14');
  day.rows[0].start[0] = '777.123456';
  day.water = { start: '123.123456', end: '150' };
  night.rows[0].end[0] = '999.123456';
  const originals = structuredClone([daily, day, night]);
  const source = structuredClone(day);
  source.rows.forEach((r) => r.end.fill('888.123456'));
  source.water.end = '180.123456';
  source.additionalReadings = Array.from({ length: 4 }, () => ({
    start: '100',
    end: '120.123456',
  }));
  source.airCompressor = { start: '100', end: '120.123456' };
  source.gas.entries.forEach((g, i) => {
    g.enabled = true;
    g.end = { reading: '120.123456', temperature: '', ...(i === 3 ? { unit: 'kg' } : {}) };
  });
  const text = exportAllRawReadings(source).text.replace(
    'Reading time: 17:00',
    'Reading time: 18:00-19:00',
  );
  const pending = new Map();
  let release,
    hold = true,
    reads = 0;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  await page.route('**/api/drafts?**', async (r) => {
    reads++;
    if (hold) await gate;
    const key = new URL(r.request().url()).searchParams.get('period');
    const draft = [day, night].find((d) => periodKey(d) === key);
    if (draft) pending.set(key, draft);
    await r.fulfill({ json: { key, draft: draft || null, version: draft ? 3 : 0 } });
  });
  await apply(page, text);
  await expect.poll(() => reads).toBe(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('#import-dialog')).toBeHidden();
  const response = page.waitForResponse((r) => r.url().includes('/api/drafts?'));
  hold = false;
  release();
  await response;
  await expect.poll(() => reads).toBe(2);
  await expect(cell(page, 0, 'end')).toHaveValue('1004');
  await apply(page, text);
  await expect(page.locator('#import-dialog')).toBeHidden();
  await expect(cell(page, 0, 'start')).toHaveValue('777.123456');
  await expect(cell(page, 0, 'end')).toHaveValue('888.123456');
  await expect(page.locator('#water-start')).toHaveValue('123.123456');
  await expect(page.locator('#water-end')).toHaveValue('180.123456');
  await expectSynced(page);
  const saved = workspace();
  expect(saved.workingHours.JRE.endTime).toBe('18:00');
  expect(saved.nightShifts.JRE.startTime).toBe('18:00');
  expect(saved.nightShifts.JRE.rows[0].start[0]).toBe('888.123456');
  expect(saved.nightShifts.JRE.rows[0].end[0]).toBe('999.123456');
  expect(saved.drafts.JRE.rows[0].start[0]).toBe('1000');
  expect([daily, day, night]).toEqual(originals);
  expect(pending.size).toBe(2);
  expect(errors).toEqual([]);
});

function observation(date, afternoon, value, refill = false) {
  const d = afternoon
    ? createWorkingHoursDraft('JRE', date)
    : createDraft('JRE', '2026-11-12', date);
  d.rows.forEach((r) => {
    r.start.fill('1000');
    r.end.fill(String(value));
  });
  d.water = { start: '100', end: String(value) };
  d.airCompressor = { start: '100', end: String(value) };
  d.additionalReadings = Array.from({ length: 4 }, () => ({ start: '100', end: String(value) }));
  d.gas.entries.forEach((g, i) => {
    g.enabled = true;
    g.end = { reading: String(value), temperature: '', ...(i === 3 ? { unit: 'kg' } : {}) };
    if (i === 3) g.start = { reading: '1000', temperature: '', unit: 'kg' };
  });
  if (refill) {
    d.gas.entries[2].refills = [
      {
        before: { reading: '1000.123456', temperature: '' },
        after: { reading: '2000,654321', temperature: '' },
      },
    ];
    d.gas.entries[3].refills = [
      {
        before: { reading: '1000.123456', temperature: '', unit: 'kg' },
        after: { reading: '2000,654321', temperature: '', unit: 'kg' },
      },
    ];
  }
  const raw = exportAllRawReadings(d).text;
  return raw
    .replace(/^Reading time:.*\n/m, '')
    .replace(
      /^(\d{2}\/\d{2}\/\d{4})$/m,
      '$1 (' +
        (afternoon ? 'Afternon' : 'Morning') +
        ')\nReading time: ' +
        (afternoon ? '18:00-19:00' : '07:00-08:00') +
        ' WIB',
    )
    .replaceAll('  Before:', '&#x20;Before:')
    .replaceAll('  After:', '&nbsp;After:');
}

test('sequential morning imports create adjacent daily copies and afternoon refill windows retain exact events', async ({
  page,
}) => {
  test.setTimeout(60000); // Multiple dated imports, autosave acknowledgments and Undo.
  const { errors, periods, workspace } = await setup(page, true);
  for (const [date, side, value] of [
    ['2026-11-13', 'start', 1100],
    ['2026-11-14', 'end', 1200],
    ['2026-11-14', 'start', 1200],
    ['2026-11-15', 'end', 1300],
    ['2026-11-15', 'start', 1300],
    ['2026-11-16', 'end', 1400],
  ]) {
    await apply(page, observation(date, false, value), side);
    await expect(page.locator('#import-dialog')).toBeHidden();
    await expectSynced(page);
    const daily = workspace().drafts.JRE;
    expect(new Date(daily.endDate) - new Date(daily.startDate)).toBe(86400000);
    await expect(cell(page, 0, side)).toHaveValue(String(value));
  }
  const daily = periods().filter((d) => !d.periodKind && d.startDate >= '2026-11-13');
  expect(daily.map((d) => [d.startDate, d.endDate])).toEqual([
    ['2026-11-13', '2026-11-14'],
    ['2026-11-14', '2026-11-15'],
    ['2026-11-15', '2026-11-16'],
  ]);
  expect(daily.map((d) => [d.rows[0].start[0], d.rows[0].end[0]])).toEqual([
    ['1100', '1200'],
    ['1200', '1300'],
    ['1300', '1400'],
  ]);
  await page.selectOption('#reading-mode', 'workingHours');
  await apply(page, observation('2026-11-13', false, 1100), 'start');
  await expect(page.locator('#import-dialog')).toBeHidden();
  await apply(page, observation('2026-11-13', true, 1150, true));
  await expect(page.locator('#import-dialog')).toBeHidden();
  await expectSynced(page);
  const shift = workspace().workingHours.JRE;
  expect([shift.startTime, shift.endTime]).toEqual(['07:00', '18:00']);
  expect(shift.gas.entries[2].refills[0].before.reading).toBe('1000.123456');
  expect(shift.gas.entries[3].refills[0].after).toEqual({
    reading: '2000,654321',
    temperature: '',
    unit: 'kg',
  });
  expect(errors).toEqual([]);
});

test('daily import previews an adjacent pair; a combined range needs an explicit choice', async ({
  page,
}, info) => {
  const { errors } = await setup(page, true);
  await page.locator('#open-import').click();
  await page.selectOption('#import-side', 'start');
  await page.locator('#import-text').fill(observation('2026-11-13', false, 1100));
  await page.locator('#import-keep-period').check();
  await page.locator('#apply-import').click();
  await expect(page.locator('#import-feedback')).toContainText('Choose a valid period');
  await expect(cell(page, 0, 'start')).toHaveValue('1000');
  await page.locator('#import-keep-period').uncheck();
  await page.locator('#import-text').fill(observation('2026-10-26', false, 1100));
  await expect(page.locator('#import-target')).toContainText('2026-10-26 08:00 → 2026-10-27 08:00');
  await expect(page.locator('#import-side option:checked')).toContainText('2026-10-26');
  await page.locator('#import-keep-period').check();
  await expect(page.locator('#import-target')).toContainText('2026-10-26 08:00 → 2026-10-28 08:00');
  await page.locator('#import-keep-period').uncheck();
  await page
    .locator('#import-dialog')
    .screenshot({ path: info.outputPath('adjacent-import-preview.png') });
  await page.locator('#apply-import').click();
  await expect(page.locator('#import-dialog')).toBeHidden();
  await expect(page.locator('#start-date')).toHaveValue('2026-10-26');
  await expect(page.locator('#end-date')).toHaveValue('2026-10-27');
  expect(errors).toEqual([]);
});

test('an older morning copy imports all named fields without selection metadata or a flow section', async ({
  page,
}) => {
  const { errors, workspace } = await setup(page, true);
  const text = observation('2026-11-12', false, 1234)
    .replace(/\n\nSelected observation:[^\n]+/, '')
    .replace(/\n\nCumulative Air Compressor reading:\nAir Compressor: [^\n]+/, '');
  await apply(page, text, 'start');
  await expect(page.locator('#import-dialog')).toBeHidden();
  await expectSynced(page);
  const draft = workspace().drafts.JRE;
  expect([draft.startDate, draft.endDate]).toEqual(['2026-11-12', '2026-11-13']);
  expect(draft.rows[0].start[0]).toBe('1234');
  expect(draft.rows[0].end[0]).toBe('');
  expect(draft.additionalReadings[3].start).toBe('1234');
  expect(draft.gas.entries[3].start).toEqual({ reading: '1234', temperature: '', unit: 'kg' });
  expect(draft.water.start).toBe('1234');
  expect(draft.airCompressor).toEqual({ start: '', end: '' });
  expect(errors).toEqual([]);
});

// raw meter export
{
  async function setup(page) {
    let workspace = modernWorkspace(excelWorkspace()),
      version = 1,
      writes = 0;
    for (const collection of ['drafts', 'workingHours', 'nightShifts'])
      for (const plant of ['JRE', 'UNILAND'])
        workspace[collection][plant].gas.entries[3].refills = [
          {
            before: { reading: '700.000001', temperature: '31,25', unit: 'mm' },
            after: { reading: '800,000002', temperature: '32.5', unit: 'mm' },
          },
        ];
    const original = structuredClone(workspace),
      errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/api/auth', (r) =>
      r.fulfill({
        json: {
          available: true,
          user: {
            id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
            username: 'raw-test',
            role: 'operator',
            mustChangePassword: false,
          },
        },
      }),
    );
    await page.route('**/api/time', (r) =>
      r.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
    );
    await page.route('**/api/drafts', (r) => {
      if (r.request().method() === 'POST') {
        writes++;
        workspace = r.request().postDataJSON().workspace;
        version++;
      }
      return r.fulfill({ json: { workspace, version, updated_at: '2026-11-01T01:00:00Z' } });
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/app');
    await expect(page.locator('#save-status')).toContainText('All changes saved');
    await page.locator('#dismiss-guide').click();
    return { original, errors, writes: () => writes };
  }

  for (const plant of ['JRE', 'UNILAND'])
    for (const [mode, collection] of [
      ['daily', 'drafts'],
      ['workingHours', 'workingHours'],
      ['nightShift', 'nightShifts'],
    ])
      test(`${plant} ${mode} all raw copy includes exact endpoints, utilities and refills`, async ({
        page,
        context,
      }) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write']);
        const { original, errors, writes } = await setup(page),
          draft = original[collection][plant];
        await page.locator(`[data-plant="${plant}"]`).click();
        await page.locator('#reading-mode').selectOption(mode);
        await page.locator('#open-raw-export').click();
        await expect(page.locator('#raw-export-scope')).toHaveValue('all');
        await expect(page.locator('#raw-export-side')).toHaveValue('end');
        let endText;
        for (const side of ['start', 'end']) {
          await page.locator('#raw-export-side').selectOption(side);
          const text = await page.locator('#raw-export-preview').inputValue();
          expect(text).toContain(`LPG: ${draft.gas.entries[0][side].reading} %`);
          expect(text).toContain(`Oxygen: ${draft.gas.entries[1][side].reading} mmWC`);
          expect(text).toContain(`Nitrogen: ${draft.gas.entries[2][side].reading} mmH2O`);
          expect(text).toContain(`Water: ${draft.water[side]} m³`);
          expect(text).toContain('Before: 700.000001 mm; temperature: 31,25 °C');
          expect(text).toContain('After: 800,000002 mm; temperature: 32.5 °C');
          if (plant === 'JRE')
            expect(text).toContain(`T4: ${draft.additionalReadings[3][side]} kWh`);
          else {
            expect(text).toContain('Trafo 1, 2 and 3 cumulative readings are in MWh.');
            expect(text).not.toMatch(/\nT[1-4]:/);
            expect(text).toContain(`Air Compressor: ${draft.utilities[1].value} Nm3`);
            expect(text).toContain('Entered values, not cumulative meter readings.');
          }
          await expect(page.locator('#copy-raw-export')).toBeEnabled();
          if (side === 'end') endText = text;
        }
        await page.locator('#copy-raw-export').click();
        await expect
          .poll(() =>
            page.evaluate(async () =>
              (await navigator.clipboard.readText()).replaceAll('\r\n', '\n'),
            ),
          )
          .toBe(endText);
        await page.locator('#raw-export-scope').selectOption('electricity');
        const electric = await page.locator('#raw-export-preview').inputValue();
        expect(parseReading(electric, plant).success).toBe(true);
        expect(electric).not.toContain('Gas readings:');
        await page.locator('[data-close-dialog="raw-export-dialog"]').click();
        for (const language of ['zh-CN', 'id']) {
          await page.locator('#language-select').selectOption(language);
          await page.locator('#open-raw-export').click();
          await expect(page.locator('#raw-export-preview')).toHaveValue(endText);
          await page.locator('[data-close-dialog="raw-export-dialog"]').click();
        }
        expect(writes()).toBe(0);
        expect(errors).toEqual([]);
      });

  test('all raw copy shows unfilled extras and scopes pending clipboard feedback', async ({
    page,
  }) => {
    await setup(page);
    await page.locator('#additional-0-end').fill('');
    await page.locator('#open-raw-export').click();
    await expect(page.locator('#raw-export-preview')).toHaveValue(/T1: ____ kWh/);
    await expect(page.locator('#raw-export-status')).toContainText('Unfilled readings');
    await expect(page.locator('#copy-raw-export')).toBeEnabled();
    await page.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: () =>
            new Promise((resolve) => {
              window.releaseRawCopy = resolve;
            }),
        },
      }),
    );
    await page.locator('#copy-raw-export').click();
    await page.waitForFunction(() => typeof window.releaseRawCopy === 'function');
    await page.locator('#raw-export-scope').selectOption('electricity');
    await page.evaluate(() => window.releaseRawCopy());
    await expect(page.locator('#toast')).not.toContainText('Copied');
    await page.locator('[data-close-dialog="raw-export-dialog"]').click();
    await page.locator('[data-gas="R32"] [data-gas-temperature="end"]').fill('unfinished');
    await page.locator('#open-raw-export').click();
    await expect(page.locator('#copy-raw-export')).toBeDisabled();
    await expect(page.locator('#raw-export-status')).toContainText('temperature');
    await page.locator('#raw-export-scope').selectOption('electricity');
    await expect(page.locator('#copy-raw-export')).toBeEnabled();
  });
}

test.describe('raw template', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/time', (route) =>
      route.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
    );
  });

  test('blank templates copy and download before login even when the account service is unavailable', async ({
    page,
    context,
  }, info) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.route('**/api/auth', (route) =>
      route.fulfill({ json: { available: false, user: null } }),
    );
    await page.goto('/');
    await expect(page.locator('#report-workspace')).toBeHidden();
    await expect(page.locator('.release-footer [data-open-raw-template]')).toHaveCount(0);
    await expect(page.locator('[data-open-raw-template]:visible')).toHaveCount(1);
    await page.screenshot({ path: info.outputPath('login-template.png'), fullPage: true });
    for (const language of ['en', 'zh-CN', 'id']) {
      await page.locator('select:visible').selectOption(language);
      await page.locator('[data-open-raw-template]:visible').click();
      for (const plant of ['JRE', 'UNILAND']) {
        await page.locator('#raw-template-plant').selectOption(plant);
        const expected = formatBlankReadingTemplate(plant);
        await expect(page.locator('#raw-template-preview')).toHaveValue(expected);
        await page.locator('#copy-raw-template').click();
        await expect
          .poll(() =>
            page.evaluate(async () =>
              (await navigator.clipboard.readText()).replaceAll('\r\n', '\n'),
            ),
          )
          .toBe(expected);
        const downloading = page.waitForEvent('download');
        await page.locator('#download-raw-template').click();
        const download = await downloading;
        expect(download.suggestedFilename()).toBe(`${plant.toLowerCase()}-blank-readings.txt`);
        expect(await readFile(await download.path(), 'utf8')).toBe(expected);
        const box = await page.locator('#raw-template-dialog').boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
      }
      if (language === 'en')
        await page.screenshot({ path: info.outputPath('blank-template.png'), fullPage: true });
      await page.locator('[data-close-dialog="raw-template-dialog"]').click();
      await expect(page.locator('#raw-template-dialog')).toBeHidden();
      await expect(page.locator('#report-workspace')).toBeHidden();
    }
    expect(errors).toEqual([]);
  });

  test('blank template leaves a filled draft and report unchanged and supports manual copy', async ({
    page,
  }, info) => {
    await page.route('**/api/auth', (route) =>
      route.fulfill({
        json: {
          available: true,
          user: {
            id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
            username: 'test-operator',
            role: 'operator',
            mustChangePassword: false,
          },
        },
      }),
    );
    await page.goto('/');
    await expect(page.locator('#report-workspace')).toBeVisible();
    await expect(page.locator('#login-raw-template')).toBeHidden();
    await expect(page.locator('[data-open-raw-template]:visible')).toHaveCount(1);
    await expect(page.locator('.release-footer [data-open-raw-template]')).toHaveCount(0);
    await page.locator('#load-example').click();
    const report = await page.locator('#report-preview').inputValue();
    const readings = await page
      .locator('.meter-input')
      .evaluateAll((inputs) => inputs.map((input) => input.value));
    await page.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw new Error('Clipboard denied in test');
          },
        },
      }),
    );
    for (const language of ['en', 'zh-CN', 'id']) {
      await page.locator('#language-select').selectOption(language);
      await page.locator('#report-workspace [data-open-raw-template]').click();
      await expect(page.locator('#raw-template-preview')).toHaveValue(
        formatBlankReadingTemplate('JRE'),
      );
      await page.locator('#copy-raw-template').click();
      await expect(page.locator('#raw-template-preview')).toBeFocused();
      expect(
        await page
          .locator('#raw-template-preview')
          .evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd)),
      ).toBe(formatBlankReadingTemplate('JRE'));
      await page.locator('[data-close-dialog="raw-template-dialog"]').click();
      await expect(page.locator('#raw-template-dialog')).toBeHidden();
      await expect(page.locator('#report-preview')).toHaveValue(report);
      expect(
        await page
          .locator('.meter-input')
          .evaluateAll((inputs) => inputs.map((input) => input.value)),
      ).toEqual(readings);
    }
    await page.locator('[data-plant="UNILAND"]').click();
    await page.locator('#report-workspace [data-open-raw-template]').click();
    await expect(page.locator('#raw-template-plant')).toHaveValue('UNILAND');
    await expect(page.locator('#raw-template-preview')).toHaveValue(
      formatBlankReadingTemplate('UNILAND'),
    );
    await page.locator('[data-close-dialog="raw-template-dialog"]').click();
    await expect(page.locator('#raw-template-dialog')).toBeHidden();
    await page.locator('#report-workspace [data-open-raw-template]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('workspace-template.png') });
    await page.route('**/api/auth', (route) =>
      route.fulfill({ json: { available: true, user: null } }),
    );
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('#account-session > summary').click();
    await page.locator('#logout').click();
    await expect(page.locator('#report-workspace')).toBeHidden();
    await expect(page.locator('[data-open-raw-template]:visible')).toHaveCount(1);
    await page.locator('[data-open-raw-template]:visible').click();
    await page.locator('#raw-template-plant').selectOption('JRE');
    await expect(page.locator('#raw-template-preview')).toHaveValue(
      formatBlankReadingTemplate('JRE'),
    );
  });
});

// excel row
{
  async function setup(page, zero = false) {
    let workspace = modernWorkspace(excelWorkspace(zero)),
      version = 1;
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/api/time', (r) =>
      r.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
    );
    await page.route('**/api/auth', (r) =>
      r.fulfill({
        json: {
          available: true,
          user: {
            id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
            username: 'excel-operator',
            role: 'operator',
            mustChangePassword: false,
          },
        },
      }),
    );
    await page.route('**/api/drafts', (r) => {
      if (r.request().method() === 'POST') {
        workspace = r.request().postDataJSON().workspace;
        version++;
      }
      return r.fulfill({ json: { workspace, version, updated_at: '2026-10-28T00:00:00Z' } });
    });
    await page.goto('/app');
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
    return { errors };
  }
  const read = (page) => page.evaluate(async () => navigator.clipboard.readText());
  for (const plant of ['JRE', 'UNILAND']) {
    test(
      plant +
        ' copies the exact current Excel range for daily, Day and Night in either copy control',
      async ({ page, context }, info) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write']);
        const { errors } = await setup(page);
        await page.locator('[data-plant="' + plant + '"]').click();
        const source = excelWorkspace();
        for (const [mode, key] of [
          ['daily', 'drafts'],
          ['workingHours', 'workingHours'],
          ['nightShift', 'nightShifts'],
        ]) {
          await page.selectOption('#reading-mode', mode);
          await page.selectOption('#report-view', 'plant');
          const draft = source[key][plant],
            model = buildExcelRow(draft, calculateDraft(draft)),
            expected = excelRowToTSV(model);
          await expect(page.locator('#excel-row-note')).toContainText(
            'Excel ' + model.start + ':' + model.end,
          );
          await expect(page.locator('#copy-worksheet')).toBeEnabled();
          await page.locator('#copy-worksheet').click();
          await expect.poll(() => read(page)).toBe(expected);
          expect((await read(page)).split('\t').length).toBe(plant === 'JRE' ? 49 : 44);
          await page.selectOption('#report-view', 'worksheet');
          await expect(page.locator('#copy-worksheet')).toBeHidden();
          await expect(page.locator('#copy-note')).toContainText(model.separator + ' stays blank');
          await page.locator('#copy-report').click();
          await expect.poll(() => read(page)).toBe(expected);
          await expect(page.locator('#report-preview')).toHaveValue(
            new RegExp('^' + model.start + ':'),
          );
          if (plant === 'UNILAND')
            await expect(page.locator('#report-preview')).toHaveValue(/CQ: Nitrogen \(mmH2O\) =/);
        }
        const report = await page.locator('#report-preview').inputValue(),
          bytes = await read(page);
        for (const language of ['zh-CN', 'id', 'en']) {
          await page.selectOption('#language-select', language);
          await expect(page.locator('#report-preview')).toHaveValue(report);
          await page.locator('#copy-report').click();
          await expect.poll(() => read(page)).toBe(bytes);
        }
        await page
          .locator('.result-card')
          .screenshot({ path: info.outputPath('excel-' + plant + '.png') });
        expect(errors).toEqual([]);
      },
    );
  }
  test('Excel manual-copy fallback preserves blank slots and rejects a delayed callback after reading dates change', async ({
    page,
  }) => {
    const { errors } = await setup(page, true);
    await page.selectOption('#reading-mode', 'workingHours');
    await page.selectOption('#report-view', 'worksheet');
    const preview = await page.locator('#report-preview').inputValue();
    await page.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: () =>
            new Promise((resolve, reject) => {
              window.rejectExcelCopy = reject;
            }),
        },
      }),
    );
    await page.locator('#copy-report').click();
    await expect.poll(() => page.evaluate(() => typeof window.rejectExcelCopy)).toBe('function');
    await page.locator('#work-date').fill('2026-10-28');
    await expect(page.locator('.entry-column')).not.toHaveAttribute('inert', '');
    await page
      .locator('.meter-input')
      .first()
      .evaluate((input) => {
        const data = new DataTransfer();
        const slots = document.querySelectorAll('.meter-input[data-side="start"]').length;
        data.setData('text/plain', Array(slots).fill('1000\t1000').join('\n'));
        input.dispatchEvent(
          new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
        );
      });
    await expect(page.locator('#report-preview')).toHaveValue(preview);
    await page.evaluate(() => window.rejectExcelCopy(Error('denied')));
    await expect(page.locator('#report-preview')).toHaveValue(preview);
    await page.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw Error('denied');
          },
        },
      }),
    );
    await page.locator('#copy-report').click();
    const draft = excelWorkspace(true).workingHours.JRE,
      expected = excelRowToTSV(buildExcelRow(draft, calculateDraft(draft)));
    await expect(page.locator('#report-preview')).toHaveValue(expected);
    await expect(page.locator('#report-preview')).toBeFocused();
    expect(
      await page.locator('#report-preview').evaluate((el) => [el.selectionStart, el.selectionEnd]),
    ).toEqual([0, expected.length]);
    expect(expected.startsWith('\t\t\t\t')).toBe(true);
    expect(expected.split('\t').length).toBe(49);
    expect(errors).toEqual([]);
  });
}
