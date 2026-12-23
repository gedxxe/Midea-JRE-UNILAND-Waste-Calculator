import { PLANT_SCHEMAS } from '../../schema.js';
import { unilandInput, layout3Draft } from '../fixtures/uniland-input.mjs';
import { test, expect, modernWorkspace, checkpointReply } from './fixtures.js';
import { exampleDraft } from '../../examples.js';
import { createWorkingHoursDraft, calculateDraft, createDraft } from '../../engine.js';
import { emptyNightShifts } from '../../observations.js';
import { emptyWorkingHours, createDraftBackup, periodKey } from '../../storage.js';
import { graphRecords } from '../../graph-data.js';
import { reportSnapshot } from '../../server/report-data.js';
import { utilityPeriods } from '../fixtures/shift-utilities.mjs';
import { reportPeriods } from '../fixtures/report-periods.mjs';
import { excelWorkspace } from '../fixtures/excel-periods.mjs';

const user = {
  id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
  username: 'trial-user',
  role: 'operator',
  mustChangePassword: false,
};
const cell = (page, side = 'start') =>
  page.locator(`.meter-input[data-row="0"][data-meter="0"][data-side="${side}"]`);
const work = (plant) => ({
  ...createWorkingHoursDraft(plant, '2026-09-16'),
  rows: exampleDraft(plant).rows,
});
async function setup(page, { undated = false, legacyUniland = false, undatedNight = false } = {}) {
  const state = {
    workspace: {
      version: 4,
      drafts: { JRE: exampleDraft('JRE'), UNILAND: exampleDraft('UNILAND') },
      workingHours: emptyWorkingHours(),
    },
    version: 1,
    writes: 0,
    saved: [],
  };
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/auth', (r) => r.fulfill({ json: { available: true, user } }));
  await page.route('**/api/time', (r) =>
    r.fulfill({
      json: {
        unixMs: Date.UTC(2026, 8, 16, 10),
        source: 'time.cloudflare.com',
        protocol: 'NTP',
        sampleAgeMs: 0,
        uncertaintyMs: 5,
        stratum: 2,
      },
    }),
  );
  await page.route('**/api/drafts', (r) => {
    if (r.request().method() === 'POST') {
      const body = r.request().postDataJSON();
      state.workspace = body.workspace;
      state.version++;
      state.writes++;
    }
    return r.fulfill({
      json: {
        ...state,
        workspace: modernWorkspace(state.workspace),
        updated_at: '2026-09-16T10:00:00Z',
      },
    });
  });
  await page.route('**/api/reports', (r) => {
    const body = r.request().postDataJSON();
    state.saved.push(body);
    return checkpointReply(
      page,
      r,
      {
        id: '1e61d60e-e4b5-4c91-b7d1-6a56d9465680',
        revision: body.baseRevision ? body.baseRevision + 1 : 1,
      },
      state,
    );
  });
  if (legacyUniland) {
    state.workspace.drafts.UNILAND = layout3Draft(exampleDraft('UNILAND'));
    state.workspace.workingHours.UNILAND = layout3Draft(work('UNILAND'));
  }
  if (undated) state.workspace.workingHours.JRE.rows[0].end[0] = '123.5';
  if (undatedNight) {
    state.workspace.nightShifts = emptyNightShifts();
    state.workspace.nightShifts.JRE.rows[0].end[0] = '123.';
  }
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  return { state, errors };
}

test('NTP defaults and mode switching retain undated partial work readings', async ({ page }) => {
  const { state, errors } = await setup(page, { undated: true });
  await expect(page.locator('#clock-status')).toHaveText('NTP synchronized');
  await page.locator('#reading-mode').selectOption('workingHours');
  await expect(page.locator('#work-date')).toHaveValue('');
  await expect(cell(page, 'end')).toHaveValue('123.5');
  await page.locator('#reading-mode').selectOption('daily');
  await page.locator('#reading-mode').selectOption('workingHours');
  await expect(cell(page, 'end')).toHaveValue('123.5');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.workspace.workingHours.JRE.startDate).toBe('');
  expect(state.workspace.workingHours.JRE.rows[0].end[0]).toBe('123.5');
  expect(errors).toEqual([]);
});

test('work drafts reuse matching daily readings through plant/language switching, autosave and reload', async ({
  page,
}, info) => {
  const { state, errors } = await setup(page);
  const daily = await page.locator('#report-preview').inputValue();
  await page.locator('#reading-mode').selectOption('workingHours');
  await expect(page.locator('#work-period')).toBeVisible();
  await expect(page.locator('#gas-section')).toBeVisible();
  await expect(page.locator('#water-section')).toBeVisible();
  await expect(page.locator('#combined-period')).toBeHidden();
  await expect(page.locator('#work-start-time')).toHaveValue('08:00');
  await expect(page.locator('#work-end-time')).toHaveValue('17:00');
  await page.locator('#work-date').fill('2026-09-16');
  await page.locator('#work-copy-morning').click();
  await expect(cell(page)).toHaveValue('100000');
  await expect(cell(page, 'end')).toHaveValue('');
  await cell(page, 'end').fill('100125.25');
  await page.locator('#save-report').click();
  await expect(page.locator('#toast')).toContainText('saved and verified');
  expect(state.saved).toHaveLength(0);
  expect(state.workspace.workingHours.JRE.rows[0].end[0]).toBe('100125.25');
  await page.locator('[data-plant="UNILAND"]').click();
  await expect(cell(page)).toHaveValue('1000');
  await page.locator('#work-date').fill('2026-09-16');
  await page.locator('#work-copy-morning').click();
  await expect(cell(page)).toHaveValue('1000');
  await page.locator('[data-plant="JRE"]').click();
  await expect(cell(page, 'end')).toHaveValue('100125.25');
  for (const language of ['zh-CN', 'id', 'en']) {
    await page.locator('#language-select').selectOption(language);
    await expect(cell(page, 'end')).toHaveValue('100125.25');
  }
  await page.locator('#work-period').scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('working-hours.png'), fullPage: false });
  await page.locator('#reading-mode').selectOption('daily');
  expect(await page.locator('#report-preview').inputValue()).toBe(daily);
  await expect(page.locator('#gas-section')).toBeVisible();
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  await page.reload();
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  await page.locator('#reading-mode').selectOption('workingHours');
  await expect(cell(page, 'end')).toHaveValue('100125.25');
  expect(errors).toEqual([]);
});

test('work reports, timed raw imports, next-morning reuse and Undo keep date/time identity', async ({
  page,
}) => {
  const { state, errors } = await setup(page);
  await page.locator('#reading-mode').selectOption('workingHours');
  await page.locator('#load-example').click();
  await expect(page.locator('#report-preview')).toHaveValue(
    calculateDraft(work('JRE')).reportSectionText,
  );
  const before = await page.locator('#report-preview').inputValue();
  for (const language of ['zh-CN', 'id', 'en']) {
    await page.locator('#language-select').selectOption(language);
    expect(await page.locator('#report-preview').inputValue()).toBe(before);
  }
  await page.locator('#open-import').click();
  await page.locator('#import-side').selectOption('end');
  expect(await page.locator('#import-text').inputValue()).toContain('Reading time: 17:00 WIB');
  const raw = await page.locator('#import-text').inputValue();
  await page.locator('#import-text').fill(raw.replace('Reading time: 17:00 WIB', ''));
  await page.locator('#apply-import').click();
  await expect(page.locator('#import-dialog')).toBeHidden();
  await expect(page.locator('#work-end-time')).toHaveValue('17:00');
  await page.locator('#open-import').click();
  await page.locator('#import-side').selectOption('end');
  await page.locator('#import-text').fill(raw);
  await page.locator('#apply-import').click();
  await expect(page.locator('#import-dialog')).toBeHidden();
  await page.locator('#save-report').click();
  await expect(page.locator('#toast')).toContainText('saved and verified');
  expect(state.workspace.workingHours.JRE.periodKind).toBe('workingHours');
  await page.locator('#save-report').click();
  await expect(page.locator('#toast')).toContainText('saved and verified');
  expect(state.saved).toHaveLength(0);
  expect(state.workspace.workingHours.JRE.startDate).toBe(state.workspace.workingHours.JRE.endDate);
  await page.locator('#work-end-time').fill('17:15');
  await expect(cell(page, 'end')).toHaveValue('');
  await page.locator('#undo-change').click();
  await expect(cell(page, 'end')).toHaveValue('103000');
  await page.locator('#next-day').click();
  await expect(page.locator('#work-date')).toHaveValue('2026-09-17');
  await expect(cell(page)).toHaveValue('103000');
  await expect(cell(page, 'end')).toHaveValue('');
  await page.locator('#undo-change').click();
  await expect(cell(page, 'end')).toHaveValue('103000');
  expect(errors).toEqual([]);
});

test('legacy backup retains work data and workspace Undo restores both modes', async ({ page }) => {
  const { state, errors } = await setup(page);
  await page.locator('#reading-mode').selectOption('workingHours');
  await cell(page, 'end').fill('123.5');
  const legacy = {
    version: 4,
    drafts: { JRE: exampleDraft('JRE'), UNILAND: exampleDraft('UNILAND') },
  };
  legacy.drafts.JRE.rows[0].start[0] = '99999';
  const raw = createDraftBackup(legacy, user.id);
  page.once('dialog', (d) => d.accept());
  await page
    .locator('#draft-backup-file')
    .setInputFiles({ name: 'legacy.json', mimeType: 'application/json', buffer: Buffer.from(raw) });
  await expect(cell(page, 'end')).toHaveValue('123.5');
  await page.locator('#reading-mode').selectOption('daily');
  await expect(cell(page)).toHaveValue('99999');
  await page.locator('#undo-change').click();
  await expect(page.locator('#reading-mode')).toHaveValue('workingHours');
  await expect(cell(page, 'end')).toHaveValue('123.5');
  await page.locator('#reading-mode').selectOption('daily');
  await expect(cell(page)).toHaveValue('100000');
  expect(errors).toEqual([]);
});

test('graphs isolate work mode, preserve actual times, and include period utility selections', async ({
  page,
}) => {
  const { errors } = await setup(page);
  const requests = [];
  await page.route('**/api/graphs?**', (r) => {
    const params = Object.fromEntries(new URL(r.request().url()).searchParams);
    requests.push(params);
    const d = work(params.plant),
      snapshot = reportSnapshot(d);
    snapshot.period = { kind: 'workingHours', startTime: '08:00', endTime: '17:00' };
    const records = graphRecords(
      [{ id: 'synthetic', revision: 1, start_date: d.startDate, end_date: d.endDate, snapshot }],
      params.plant,
    );
    return r.fulfill({
      json: { ...params, records: params.kind === 'workingHours' ? records : [] },
    });
  });
  await page.locator('#reading-mode').selectOption('workingHours');
  await page.locator('#load-example').click();
  await page.locator('#open-graphs').click();
  await expect(page.locator('#graph-kind')).toHaveValue('workingHours');
  await expect(page.locator('#graph-status')).toContainText('1');
  expect(requests.at(-1).kind).toBe('workingHours');
  expect(await page.locator('#graph-cards svg').first().textContent()).toContain(
    'After production',
  );
  await page.locator('.graph-data').first().locator('summary').click();
  await expect(page.locator('.graph-data').first()).toContainText('08:00 → 17:00 WIB (9 hours)');
  await page.locator('.graph-settings').first().locator(':scope > summary').click();
  await page.locator('.graph-advanced').first().locator('summary').click();
  expect(
    await page.locator('[data-graph-unit]').first().locator('option').allTextContents(),
  ).toContain('kWh');
  await page.locator('#graph-kind').selectOption('daily');
  await expect(page.locator('#graph-status')).toContainText('No');
  expect(requests.at(-1).kind).toBe('daily');
  expect(errors).toEqual([]);
});

test('UNILAND expanded drafts retain old readings and flexible imports use the selected column time', async ({
  page,
}, info) => {
  const { state, errors } = await setup(page, { legacyUniland: true });
  const rowIndex = (name) => PLANT_SCHEMAS.UNILAND.rows.findIndex((row) => row.name === name);
  const input = (name, side) =>
    page.locator('.meter-input[data-row="' + rowIndex(name) + '"][data-side="' + side + '"]');
  await page.locator('[data-plant="UNILAND"]').click();
  await expect(page.locator('.meter-input')).toHaveCount(96);
  for (const name of ['SV window', 'Painting', 'Dryer'])
    await expect(input(name, 'start')).toHaveValue('');
  await page.locator('#reading-mode').selectOption('workingHours');
  await expect(input('Injection Molding', 'end')).toHaveValue(
    work('UNILAND').rows[rowIndex('Injection Molding')].end[0],
  );
  await expect(page.locator('#copy-report')).toBeDisabled();
  await page.locator('#work-start-time').fill('07:45');
  await page.locator('#work-end-time').fill('17:30');
  const d = work('UNILAND');
  d.rows[rowIndex('SV window')] = { start: ['10'], end: ['11.25'], inactive: false };
  d.rows[rowIndex('Painting')] = { start: ['100'], end: ['109'], inactive: false };
  d.rows[rowIndex('Dryer')] = { start: ['30'], end: ['31.5'], inactive: false };
  // Trafo readings are separate required inputs and absent from operator text.
  for (const side of ['start', 'end']) {
    await page.locator('#open-import').click();
    await page.locator('#import-side').selectOption(side);
    const text = unilandInput(d, side);
    await page
      .locator('#import-text')
      .fill(side === 'start' ? text.replace(d.startDate, '16/09/2026 ( Pagi )') : text);
    await page.locator('#apply-import').click();
    await expect(page.locator('#import-dialog')).not.toBeVisible();
    await expect(input('Painting', side)).toHaveValue(d.rows[rowIndex('Painting')][side][0]);
  }
  await expect(page.locator('#next-day-hint')).toContainText('recorded next morning');
  await expect(page.locator('#work-start-time')).toHaveValue('07:45');
  await expect(page.locator('#work-end-time')).toHaveValue('17:30');
  await expect(page.locator('#copy-report')).toBeDisabled();
  for (const name of ['Trafo 1', 'Trafo 2', 'Trafo 3']) {
    await input(name, 'start').fill('10');
    await input(name, 'end').fill('11');
  }
  await expect(page.locator('#copy-report')).toBeEnabled();
  const report = await page.locator('#report-preview').inputValue();
  expect(report).toMatch(/SV window: 1.25 kWh/);
  expect(report).toMatch(/Painting: 9 kWh/);
  expect(report).toMatch(/Dryer: 1.5 kWh/);
  for (const lang of ['zh-CN', 'id', 'en']) {
    await page.locator('#language-select').selectOption(lang);
    await expect(page.locator('#report-preview')).toHaveValue(report);
  }
  await page.locator('#open-import').click();
  await page.locator('#import-side').selectOption('end');
  await page
    .locator('#import-text')
    .fill(
      unilandInput(d, 'end').replace(d.startDate, '16/09/2026 (Sore)') +
        '\nReading time: 18:00 WIB',
    );
  await page.locator('#apply-import').click();
  await expect(page.locator('#import-dialog')).not.toBeVisible();
  await expect(page.locator('#work-end-time')).toHaveValue('18:00');
  await page.locator('#open-import').click();
  await page.locator('#import-text').fill(unilandInput(d, 'end').replace(/^.*Dryer:.*\n/m, ''));
  await page.locator('#apply-import').click();
  await expect(page.locator('#import-dialog')).toBeHidden();
  await expect(input('Dryer', 'end')).toHaveValue('31.5');
  // Original equipment remains required even when recently added rows may be absent.
  await page.locator('#open-import').click();
  await page.locator('#import-text').fill(unilandInput(d, 'end').replace(/^.*Indoor:.*\n/m, ''));
  await page.locator('#apply-import').click();
  await expect(page.locator('#import-dialog')).toBeVisible();
  await expect(page.locator('#import-feedback')).toContainText('Indoor');
  await expect(input('Dryer', 'end')).toHaveValue('31.5');
  await page.locator('#import-dialog [data-i18n="close"]').click();
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.workspace.workingHours.UNILAND.meterLayout).toBe(4);
  await page.reload();
  await page.locator('#reading-mode').selectOption('workingHours');
  await page.locator('[data-plant="UNILAND"]').click();
  await expect(input('Dryer', 'end')).toHaveValue('31.5');
  await page.locator('#search-meter').fill('Painting');
  await input('Painting', 'start').scrollIntoViewIfNeeded();
  const alignment = await input('Painting', 'start').evaluate((start) => {
    const end = start.closest('tr').querySelector('[data-side="end"]');
    return Math.abs(start.getBoundingClientRect().top - end.getBoundingClientRect().top);
  });
  expect(alignment).toBeLessThan(1);
  await page.screenshot({ path: info.outputPath('uniland-expanded-work.png') });
  expect(errors).toEqual([]);
});

test('Day and Night share readings, copy separately or together, retain overnight dates and roll into the next Day', async ({
  page,
  context,
}, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const { state, errors } = await setup(page);
  await page.locator('#reading-mode').selectOption('workingHours');
  await page.locator('#load-example').click();
  const evening = await cell(page, 'end').inputValue();
  await expect(page.locator('#report-periods')).toHaveValue('after');
  await expect(page.locator('#copy-report')).toBeEnabled();
  await page.locator('#reading-mode').selectOption('nightShift');
  await expect(cell(page)).toHaveValue(evening);
  await expect(page.locator('#start-reading-label')).toHaveText('After-work reading');
  await expect(page.locator('#period-note')).toContainText('17 Sept 08:00');
  await expect(page.locator('#gas-section')).toBeVisible();
  await expect(page.locator('#water-section')).toBeVisible();
  await cell(page).fill('103010');
  await page.locator('#reading-mode').selectOption('workingHours');
  await expect(cell(page, 'end')).toHaveValue('103010');
  await page.locator('#reading-mode').selectOption('nightShift');
  // Fill only the unknown next-morning column through the actual text import path.
  await page.locator('#open-import').click();
  await page.locator('#import-side').selectOption('end');
  const { exportRawReading } = await import('../../raw-export.js');
  const next = work('JRE');
  next.endDate = '2026-09-17';
  next.endTime = '08:00';
  next.rows.forEach((r) => {
    r.end = r.end.map((v) => String(Number(v) + 100));
  });
  await page
    .locator('#import-text')
    .fill(
      exportRawReading(next, 'end')
        .text.replace('17/09/2026', '17/09/2026 (Morning)')
        .replace('Reading time: 08:00 WIB', ''),
    );
  await page.locator('#apply-import').click();
  await expect(page.locator('#import-dialog')).toBeHidden();
  await expect(page.locator('#work-date')).toHaveValue('2026-09-16');
  await expect(cell(page, 'end')).toHaveValue('103100');
  for (const [selection, label] of [
    ['daily', '24 HOURS'],
    ['dailyAfter', 'AFTER PRODUCTION:'],
    ['all', 'NIGHT SHIFT:'],
    ['after', 'AFTER PRODUCTION'],
    ['night', 'NIGHT SHIFT'],
  ]) {
    await page.locator('#report-periods').selectOption(selection);
    await expect(page.locator('#copy-report')).toBeEnabled();
    await page.locator('#copy-report').click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(label);
  }
  const combined = await page.evaluate(() => navigator.clipboard.readText());
  expect(combined).not.toMatch(/^\* Water:|^\* LPG:/m);
  await page.locator('#save-report').click();
  await expect(page.locator('#toast')).toContainText('saved and verified');
  expect(state.workspace.nightShifts.JRE.periodKind).toBe('nightShift');
  expect(state.saved).toHaveLength(0);
  await page.locator('#work-period').scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('night-shift.png') });
  await page.locator('#next-day').click();
  await expect(page.locator('#work-date')).toHaveValue('2026-09-17');
  await expect(cell(page)).toHaveValue('');
  await page.locator('#reading-mode').selectOption('workingHours');
  await expect(cell(page)).toHaveValue('103100');
  await expect(cell(page, 'end')).toHaveValue('');
  await page.locator('#undo-change').click();
  await expect(page.locator('#reading-mode')).toHaveValue('nightShift');
  await expect(cell(page, 'end')).toHaveValue('103100');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  await page.reload();
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  await page.locator('#reading-mode').selectOption('nightShift');
  await expect(cell(page, 'end')).toHaveValue('103100');
  const before = await page.locator('#report-preview').inputValue();
  for (const lang of ['zh-CN', 'id', 'en']) {
    await page.locator('#language-select').selectOption(lang);
    await expect(page.locator('#report-preview')).toHaveValue(before);
  }
  expect(errors).toEqual([]);
});

test('legacy backup cannot overwrite a conflicting shared evening; Night template includes a time placeholder', async ({
  page,
}) => {
  const { errors } = await setup(page);
  await page.locator('#reading-mode').selectOption('workingHours');
  await page.locator('#load-example').click();
  const legacy = {
    version: 4,
    drafts: { JRE: exampleDraft('JRE'), UNILAND: exampleDraft('UNILAND') },
    workingHours: emptyWorkingHours(),
  };
  legacy.workingHours.JRE = work('JRE');
  legacy.workingHours.JRE.rows[0].end[0] = '999';
  const raw = createDraftBackup(legacy, user.id);
  page.once('dialog', (d) => d.accept());
  await page
    .locator('#draft-backup-file')
    .setInputFiles({ name: 'old.json', mimeType: 'application/json', buffer: Buffer.from(raw) });
  await expect(page.locator('#toast')).toContainText('backup');
  await expect(cell(page, 'end')).toHaveValue('103000');
  await page.locator('#reading-mode').selectOption('nightShift');
  await expect(cell(page)).toHaveValue('103000');
  await page.locator('[data-open-raw-template]').last().click();
  await page.locator('#raw-template-kind').selectOption('nightShift');
  await expect(page.locator('#raw-template-preview')).toHaveValue(/Reading time: HH:MM WIB/);
  expect(errors).toEqual([]);
});

test('an undated partial Night reading survives NTP defaults, first date assignment and account reload', async ({
  page,
}) => {
  const { state, errors } = await setup(page, { undatedNight: true });
  await expect(page.locator('#clock-status')).toHaveText('NTP synchronized');
  await page.locator('#reading-mode').selectOption('nightShift');
  await expect(page.locator('#work-date')).toHaveValue('');
  await expect(cell(page, 'end')).toHaveValue('123.');
  await page.locator('#work-date').fill('2026-09-16');
  await expect(cell(page, 'end')).toHaveValue('123.');
  // The source reading stays visible while the dated destination loads.
  await expect(page.locator('.entry-column')).not.toHaveAttribute('inert', '');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.workspace.nightShifts.JRE.endDate).toBe('2026-09-17');
  await page.reload();
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  await page.locator('#reading-mode').selectOption('nightShift');
  await expect(cell(page, 'end')).toHaveValue('123.');
  await page.locator('[data-plant="UNILAND"]').click();
  await expect(page.locator('#reading-mode')).toHaveValue('nightShift');
  await expect(page.locator('.meter-input')).toHaveCount(96);
  expect(errors).toEqual([]);
});

// shift utilities
{
  async function setup(page) {
    const j = utilityPeriods(),
      u = utilityPeriods('UNILAND');
    const state = {
      version: 1,
      workspace: {
        version: 4,
        drafts: { JRE: j[0], UNILAND: u[0] },
        workingHours: { JRE: j[1], UNILAND: u[1] },
        nightShifts: { JRE: j[2], UNILAND: u[2] },
      },
      saved: [],
    };
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await page.route('**/api/auth', (r) =>
      r.fulfill({
        json: {
          available: true,
          user: {
            id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
            username: 'shift-utility-test',
            role: 'operator',
            mustChangePassword: false,
          },
        },
      }),
    );
    await page.route('**/api/time', (r) =>
      r.fulfill({
        json: {
          unixMs: Date.UTC(2026, 8, 16, 10),
          source: 'time.cloudflare.com',
          protocol: 'NTP',
          sampleAgeMs: 0,
          uncertaintyMs: 5,
          stratum: 2,
        },
      }),
    );
    await page.route('**/api/drafts', (r) => {
      if (r.request().method() === 'POST') {
        state.workspace = r.request().postDataJSON().workspace;
        state.version++;
      }
      return r.fulfill({
        json: {
          workspace: modernWorkspace(state.workspace),
          version: state.version,
          updated_at: '2026-09-16T10:00:00Z',
        },
      });
    });
    await page.route('**/api/reports', (r) => {
      state.saved.push(r.request().postDataJSON());
      return checkpointReply(
        page,
        r,
        { id: '1e61d60e-e4b5-4c91-b7d1-6a56d9465680', revision: 1 },
        state,
      );
    });
    await page.goto('/');
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
    return { state, errors };
  }
  const gas = (page, id, key, temp = false) =>
    page.locator(
      '[data-gas="' + id + '"] [data-gas-' + (temp ? 'temperature' : 'point') + '="' + key + '"]',
    );
  for (const plant of ['JRE', 'UNILAND']) {
    test(
      plant +
        ' shift utilities show actual times, share stock/temperature/Water and retain reports through language/save/reload',
      async ({ page, context }, info) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write']);
        const { state, errors } = await setup(page);
        await page.locator('[data-plant="' + plant + '"]').click();
        await page.locator('#reading-mode').selectOption('workingHours');
        await expect(page.locator('#gas-section')).toBeVisible();
        await expect(page.locator('#water-section')).toBeVisible();
        await expect(page.locator('#gas-period')).toContainText('08:00 → 2026-09-16 17:00 WIB');
        await expect(page.locator('#water-total')).toContainText('10 m³');
        await gas(page, 'LPG', 'end').fill('69.5');
        await gas(page, 'R32', 'end', true).fill('33.75');
        await page.locator('#water-end').fill('1012');
        if (plant === 'UNILAND') await page.locator('[data-utility="1"]').fill('12');
        await page.locator('#reading-mode').selectOption('nightShift');
        await expect(page.locator('#gas-period')).toContainText('17:00 → 2026-09-17 08:00 WIB');
        await expect(gas(page, 'LPG', 'start')).toHaveValue('69.5');
        await expect(gas(page, 'R32', 'start', true)).toHaveValue('33.75');
        await expect(page.locator('#water-start')).toHaveValue('1012');
        await expect(page.locator('#water-total')).toContainText('18 m³');
        if (plant === 'UNILAND') await expect(page.locator('[data-utility="1"]')).toHaveValue('20');
        await page.locator('[data-gas-enable="LPG"]').uncheck();
        await page.locator('[data-utility="0"]').fill('7.25');
        await expect(page.locator('#report-preview')).toHaveValue(
          new RegExp('LPG: 7\\.25 ' + (plant === 'UNILAND' ? 'Nm3' : 'Kg')),
        );
        await page.locator('[data-gas-enable="LPG"]').check();
        const text = await page.locator('#report-preview').inputValue();
        expect(text).toContain('Water: 18 m³');
        expect(text).toMatch(/LPG: [\d.]+ Kg/);
        for (const lang of ['zh-CN', 'id', 'en']) {
          await page.locator('#language-select').selectOption(lang);
          await expect(page.locator('#report-preview')).toHaveValue(text);
          await expect(gas(page, 'R32', 'start', true)).toHaveValue('33.75');
        }
        await page.locator('#copy-report').click();
        await expect
          .poll(() =>
            page.evaluate(async () =>
              (await navigator.clipboard.readText()).replace(/\r\n/g, '\n'),
            ),
          )
          .toBe(text);
        await page.locator('#save-report').click();
        await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
        await expect(page.locator('#toast')).toContainText('saved and verified');
        expect(state.saved).toHaveLength(0);
        expect(state.workspace.nightShifts[plant].water).toEqual({ start: '1012', end: '1030' });
        expect(state.workspace.nightShifts[plant].gas.entries[3].start.temperature).toBe('33.75');
        expect(state.workspace.workingHours[plant].water.end).toBe('1012');
        expect(state.workspace.nightShifts[plant].utilityLayout).toBe(1);
        await page.reload();
        await page.locator('[data-plant="' + plant + '"]').click();
        await page.locator('#reading-mode').selectOption('nightShift');
        await expect(gas(page, 'R32', 'start', true)).toHaveValue('33.75');
        await expect(page.locator('#water-start')).toHaveValue('1012');
        await page
          .locator('[data-gas="LPG"]')
          .screenshot({ path: info.outputPath(plant + '-night-gas.png') });
        await page
          .locator('#water-section')
          .screenshot({ path: info.outputPath(plant + '-night-water.png') });
        expect(errors).toEqual([]);
      },
    );
    test(
      plant +
        ' shift utilities keep refill events in their period, validate bundles and restore date changes with Undo',
      async ({ page }) => {
        const { state, errors } = await setup(page);
        await page.locator('[data-plant="' + plant + '"]').click();
        await page.locator('#reading-mode').selectOption('workingHours');
        await page.locator('[data-add-refill="LPG"]').click();
        await gas(page, 'LPG', 'before0').fill('65');
        await gas(page, 'LPG', 'after0').fill('75');
        await page.locator('#report-periods').selectOption('all');
        await expect(page.locator('#copy-report')).toBeDisabled();
        await expect(
          page.getByText(
            'Refill records differ between 24 HOURS and the selected shifts. Review the refill list in each period.',
            { exact: true },
          ),
        ).toBeVisible();
        await page.locator('#reading-mode').selectOption('nightShift');
        await expect(gas(page, 'LPG', 'before0')).toHaveCount(0);
        await page.locator('#reading-mode').selectOption('daily');
        await page.locator('[data-add-refill="LPG"]').click();
        await gas(page, 'LPG', 'before0').fill('65');
        await gas(page, 'LPG', 'after0').fill('75');
        await expect(page.locator('#copy-report')).toBeEnabled();
        const report = await page.locator('#report-preview').inputValue();
        expect(report.split('\n').filter((l) => /^[*-] Water:/.test(l))).toHaveLength(3);
        await page.locator('#reading-mode').selectOption('workingHours');
        await page.locator('#work-end-time').fill('17:15');
        await expect(gas(page, 'LPG', 'end')).toHaveValue('');
        await expect(gas(page, 'LPG', 'before0')).toHaveCount(0);
        await page.locator('#undo-change').click();
        await expect(page.locator('#work-end-time')).toHaveValue('17:00');
        await expect(gas(page, 'LPG', 'before0')).toHaveValue('65');
        await expect(page.locator('#copy-report')).toBeEnabled();
        await page.locator('#next-day').click();
        await expect(gas(page, 'LPG', 'start')).toHaveValue('60');
        await expect(gas(page, 'LPG', 'end')).toHaveValue('');
        await expect(page.locator('#water-start')).toHaveValue('1030');
        await expect(page.locator('#water-end')).toHaveValue('');
        await expect(gas(page, 'LPG', 'before0')).toHaveCount(0);
        await page.keyboard.press('Control+s');
        await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
        expect(state.workspace.workingHours[plant].gas.entries[0].start.reading).toBe('60');
        expect(state.workspace.nightShifts[plant].gas.entries[0].start.reading).toBe('');
        expect(state.saved).toHaveLength(0);
        expect(errors).toEqual([]);
      },
    );
  }
}

// report options
{
  const cell = (page, side = 'start', row = 0, meter = 0) =>
    page.locator(
      '.meter-input[data-row="' + row + '"][data-meter="' + meter + '"][data-side="' + side + '"]',
    );
  async function setup(
    page,
    { incomplete = false, conflict = false, missingDailyWater = false } = {},
  ) {
    const j = reportPeriods(),
      u = reportPeriods('UNILAND');
    if (incomplete)
      for (const p of [j, u]) {
        p[0].rows.forEach((r) => {
          r.start.fill('');
          r.end.fill('');
        });
        p[1].rows.forEach((r) => r.start.fill(''));
        p[2].rows.forEach((r) => r.end.fill(''));
      }
    if (conflict) j[0].rows[0].start[0] = '999';
    if (missingDailyWater) j[0].water.end = '';
    const state = {
      workspace: {
        version: 4,
        drafts: { JRE: j[0], UNILAND: u[0] },
        workingHours: { JRE: j[1], UNILAND: u[1] },
        nightShifts: { JRE: j[2], UNILAND: u[2] },
      },
      version: 1,
      saved: [],
    };
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/api/time', (r) =>
      r.fulfill({
        json: {
          unixMs: Date.UTC(2026, 8, 16, 10),
          source: 'time.cloudflare.com',
          protocol: 'NTP',
          stratum: 2,
          sampleAgeMs: 0,
          uncertaintyMs: 5,
        },
      }),
    );
    await page.route('**/api/auth', (r) =>
      r.fulfill({
        json: {
          available: true,
          user: {
            id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
            username: 'report-options-test',
            role: 'operator',
            mustChangePassword: false,
          },
        },
      }),
    );
    await page.route('**/api/drafts', (r) => {
      if (r.request().method() === 'POST') {
        const body = r.request().postDataJSON();
        state.workspace = body.workspace;
        state.version++;
      }
      return r.fulfill({
        json: {
          workspace: modernWorkspace(state.workspace),
          version: state.version,
          updated_at: '2026-09-16T10:00:00Z',
        },
      });
    });
    await page.route('**/api/reports', (r) => {
      const body = r.request().postDataJSON();
      state.saved.push(body);
      return checkpointReply(
        page,
        r,
        { id: '1e61d60e-e4b5-4c91-b7d1-6a56d9465680', revision: 1 },
        state,
      );
    });
    await page.goto('/');
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
    return { state, errors };
  }
  test('both factories offer all five final reports, copy matching bytes and preserve selection across languages', async ({
    page,
    context,
  }, info) => {
    // Covers ten report selections and thirty language switches in one session.
    test.slow();
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const { errors } = await setup(page);
    await expect(page.locator('#report-periods option')).toHaveCount(5);
    for (const plant of ['JRE', 'UNILAND']) {
      await page.locator('[data-plant="' + plant + '"]').click();
      for (const [selection, label] of [
        ['daily', '24 HOURS'],
        ['dailyAfter', 'AFTER PRODUCTION:'],
        ['all', 'NIGHT SHIFT:'],
        ['after', 'AFTER PRODUCTION'],
        ['night', 'NIGHT SHIFT'],
      ]) {
        await page.locator('#report-periods').selectOption(selection);
        await expect(page.locator('#copy-report')).toBeEnabled();
        const text = await page.locator('#report-preview').inputValue();
        expect(text).toContain(label);
        if (selection === 'daily')
          expect(text).toBe(calculateDraft(reportPeriods(plant)[0]).reportSectionText);
        for (const lang of ['zh-CN', 'id', 'en']) {
          await page.locator('#language-select').selectOption(lang);
          await expect(page.locator('#report-preview')).toHaveValue(text);
          await expect(page.locator('#report-periods')).toHaveValue(selection);
        }
        await page.locator('#copy-report').click();
        await expect
          .poll(() =>
            page.evaluate(async () =>
              (await navigator.clipboard.readText()).replace(/\r\n/g, '\n'),
            ),
          )
          .toBe(text);
      }
    }
    await page.locator('#report-periods').selectOption('all');
    await page.locator('#report-view').selectOption('combined');
    const all = await page.locator('#report-preview').inputValue();
    expect(all).toContain('A) JRE');
    expect(all).toContain('B) UNILAND');
    expect(all.split('NIGHT SHIFT:')).toHaveLength(3);
    await page.locator('#copy-combined').click();
    await expect
      .poll(() =>
        page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n')),
      )
      .toBe(all);
    await page
      .locator('.report-options')
      .screenshot({ path: info.outputPath('five-report-options.png') });
    expect(errors).toEqual([]);
  });
  test('raw evening export works with missing morning/next morning and does not require a final report', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const { errors } = await setup(page, { incomplete: true });
    for (const plant of ['JRE', 'UNILAND']) {
      await page.locator('[data-plant="' + plant + '"]').click();
      await page.locator('#reading-mode').selectOption('workingHours');
      await page.locator('#report-periods').selectOption('all');
      await expect(page.locator('#copy-report')).toBeDisabled();
      await page.locator('#open-raw-export').click();
      await expect(page.locator('#copy-raw-export')).toBeEnabled();
      await expect(page.locator('#raw-export-preview')).toHaveValue(/Water:/);
      await page.locator('#raw-export-scope').selectOption('electricity');
      const raw = await page.locator('#raw-export-preview').inputValue();
      expect(raw).toContain('Reading time: 17:00 WIB');
      expect(raw).toMatch(/1\. Total: 1004/);
      expect(raw).not.toMatch(/Water:|T1 consumption|AFTER PRODUCTION/);
      await page.locator('#copy-raw-export').click();
      await expect
        .poll(() =>
          page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n')),
        )
        .toBe(raw);
      await page.locator('#raw-export-side').selectOption('start');
      await expect(page.locator('#copy-raw-export')).toBeDisabled();
      await page.locator('#raw-export-dialog [data-i18n="close"]').click();
    }
    expect(errors).toEqual([]);
  });
  test('explicit electricity edits share morning/evening/next morning, keep unrelated legacy conflicts and survive autosave', async ({
    page,
  }) => {
    const { state, errors } = await setup(page, { conflict: true });
    await page.locator('#report-periods').selectOption('all');
    await expect(page.locator('#shared-reading-note')).toBeVisible();
    await expect(page.locator('#copy-report')).toBeDisabled();
    await page.locator('[data-gas-enable="R32"]').check();
    const gas = page.locator('[data-gas="R32"]');
    await gas.locator('[data-gas-unit="start"]').selectOption('mm');
    await gas.locator('[data-gas-unit="end"]').selectOption('mm');
    await gas.locator('[data-gas-point="start"]').fill('1000');
    await gas.locator('[data-gas-temperature="start"]').fill('33.5');
    await gas.locator('[data-gas-point="end"]').fill('990');
    await gas.locator('[data-gas-temperature="end"]').fill('33.5');
    await cell(page, 'start', 1).fill('1001');
    await gas.locator('[data-gas-point="start"]').fill('995');
    await page.locator('#reading-mode').selectOption('workingHours');
    await expect(cell(page, 'start', 1)).toHaveValue('1001');
    await expect(cell(page)).toHaveValue('1000');
    await expect(page.locator('#shared-reading-note')).toBeVisible();
    await cell(page).fill('1002');
    await expect(page.locator('#shared-reading-note')).toBeHidden();
    await expect(page.locator('#copy-report')).toBeEnabled();
    await cell(page, 'end').fill('1006');
    await page.locator('#reading-mode').selectOption('nightShift');
    await expect(cell(page)).toHaveValue('1006');
    await cell(page, 'end').fill('1013');
    await page.locator('#reading-mode').selectOption('daily');
    await expect(cell(page)).toHaveValue('1002');
    await expect(cell(page, 'end')).toHaveValue('1013');
    await page.keyboard.press('Control+s');
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
    expect(state.workspace.drafts.JRE.water).toEqual({ start: '100', end: '102' });
    expect(state.workspace.drafts.JRE.utilities[0].value).toBe('3');
    expect(state.workspace.drafts.JRE.gas.entries[3].start).toEqual({
      reading: '995',
      temperature: '33.5',
      unit: 'mm',
    });
    expect(state.workspace.drafts.JRE.gas.entries[3].end.reading).toBe('990');
    expect(state.workspace.workingHours.JRE.rows[0].end[0]).toBe('1006');
    expect(state.workspace.nightShifts.JRE.rows[0].end[0]).toBe('1013');
    await page.reload();
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
    await page.locator('#report-periods').selectOption('all');
    await expect(page.locator('#copy-report')).toBeEnabled();
    expect(errors).toEqual([]);
  });
  test('report contents stay independent of editable time, worksheet and the period saved to historian', async ({
    page,
  }) => {
    const { state, errors } = await setup(page, { missingDailyWater: true });
    await page.locator('#report-periods').selectOption('all');
    await page.locator('#reading-mode').selectOption('workingHours');
    await page.locator('#save-report').click();
    await expect(page.locator('#toast')).toContainText('saved and verified');
    expect(state.saved).toHaveLength(0);
    expect(state.workspace.workingHours.JRE.utilities.every((v) => !v.value)).toBe(true);
    await expect(page.locator('#copy-report')).toBeDisabled();
    await expect(page.locator('#result-state')).toHaveText('Incomplete');
    await page.locator('#report-view').selectOption('worksheet');
    await expect(page.locator('#copy-report')).toBeEnabled();
    await expect(page.locator('#result-state')).not.toHaveText('Incomplete');
    await page.locator('#report-view').selectOption('plant');
    await page.locator('#work-start-time').fill('08:15');
    await expect(cell(page)).toHaveValue('');
    await expect(page.locator('#copy-report')).toBeDisabled();
    await page.locator('#report-view').selectOption('worksheet');
    await expect(page.locator('#copy-report')).toBeDisabled();
    await page.locator('#undo-change').click();
    await expect(cell(page)).toHaveValue('1000');
    await expect(page.locator('#copy-report')).toBeEnabled();
    await page.locator('#report-view').selectOption('plant');
    await expect(page.locator('#copy-report')).toBeDisabled();
    await page.locator('#reading-mode').selectOption('daily');
    await page.locator('#water-end').fill('102');
    await expect(page.locator('#copy-report')).toBeDisabled();
    await page.locator('#reading-mode').selectOption('workingHours');
    await page.locator('#water-end').fill('101');
    await expect(page.locator('#copy-report')).toBeEnabled();
    await expect(page.locator('#report-preview')).toHaveValue(
      /24 HOURS:\n[\s\S]*AFTER PRODUCTION:\n[\s\S]*NIGHT SHIFT:/,
    );
    expect(errors).toEqual([]);
  });
}

test.describe('date entry', () => {
  test.use({ locale: 'en-GB' });
  const collections = ['drafts', 'workingHours', 'nightShifts'];
  const raw = (d) => ({
    rows: d.rows,
    gas: d.gas,
    water: d.water,
    additional: d.additionalReadings,
    utilities: d.utilities,
  });
  async function setup(page, { deferTime = false, empty = false } = {}) {
    const before = modernWorkspace(
        empty
          ? { version: 4, drafts: { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND') } }
          : excelWorkspace(),
      ),
      expected = new Map(),
      stored = new Map(),
      writes = [],
      reads = [],
      errors = [];
    let workspace = structuredClone(before),
      version = 1,
      reportWrites = 0,
      releaseTime,
      timeReleased = false;
    const checkpoint = JSON.stringify(before);
    for (const collection of collections)
      for (const plant of ['JRE', 'UNILAND']) {
        const original = before[collection][plant],
          archived = structuredClone(original);
        archived.startDate = archived.startDate.replace('2026', '2027');
        archived.endDate = archived.endDate.replace('2026', '2027');
        archived.rows[0].start[0] = collection === 'nightShifts' ? '610' : '600';
        archived.rows[0].end[0] = collection === 'workingHours' ? '610' : '620';
        for (const draft of [original, archived]) {
          const key = periodKey(draft);
          if (key) {
            expected.set(key, structuredClone(draft));
            stored.set(key, structuredClone(draft));
          }
        }
      }
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/api/auth', (r) =>
      r.fulfill({
        json: {
          available: true,
          user: {
            id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
            username: 'date-test',
            role: 'operator',
            mustChangePassword: false,
          },
        },
      }),
    );
    await page.route('**/api/time', async (r) => {
      if (!deferTime) return r.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } });
      if (!timeReleased)
        await new Promise((resolve) => {
          releaseTime = () => {
            timeReleased = true;
            resolve();
          };
        });
      return r.fulfill({
        json: {
          unixMs: Date.UTC(2026, 10, 2, 1),
          source: 'time.cloudflare.com',
          protocol: 'NTP',
          sampleAgeMs: 0,
          uncertaintyMs: 5,
          stratum: 3,
        },
      });
    });
    await page.route('**/api/drafts*', (r) => {
      const key = new URL(r.request().url()).searchParams.get('period');
      if (key) {
        reads.push(key);
        return r.fulfill({
          json: { key, version: stored.has(key) ? 1 : 0, draft: stored.get(key) || null },
        });
      }
      if (r.request().method() === 'POST') {
        const body = r.request().postDataJSON();
        writes.push(structuredClone(body));
        workspace = body.workspace;
        version++;
        for (const draft of [
          ...collections.flatMap((c) => Object.values(workspace[c])),
          ...(body.periods || []),
        ])
          if (periodKey(draft)) stored.set(periodKey(draft), structuredClone(draft));
      }
      return r.fulfill({ json: { workspace, version, updated_at: '2026-11-01T01:00:00Z' } });
    });
    await page.route('**/api/reports', (r) => {
      if (r.request().method() === 'POST') reportWrites++;
      return r.fulfill({ json: { reports: [] } });
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/app');
    await expect(page.locator('#save-status')).toContainText('All changes saved');
    await page.locator('#dismiss-guide').click();
    return {
      before,
      expected,
      stored,
      writes,
      reads,
      errors,
      releaseTime: () => releaseTime?.(),
      checkpoint: () => JSON.stringify(before) === checkpoint,
      reportWrites: () => reportWrites,
    };
  }
  async function year(input, text) {
    await input.focus();
    await input.press('ArrowLeft');
    await input.press('ArrowLeft');
    await input.press('ArrowLeft');
    await input.press('ArrowLeft');
    await input.press('ArrowRight');
    await input.press('ArrowRight');
    await input.pressSequentially(text, { delay: 90 });
  }

  test('untouched login date focus allows NTP defaults and the first partial period autosave', async ({
    page,
  }) => {
    const model = await setup(page, { deferTime: true, empty: true });
    await page.locator('#start-date').focus();
    await expect(page.locator('#date-entry-note')).toBeHidden();
    model.releaseTime();
    await expect(page.locator('#clock-status')).toContainText('NTP synchronized');
    await expect(page.locator('#start-date')).toHaveValue('2026-11-01');
    await expect(page.locator('#end-date')).toHaveValue('2026-11-02');
    await page.locator('.meter-input[data-row="0"][data-side="start"]').first().fill('123.');
    await page.keyboard.press('Control+s');
    await expect(page.locator('#save-status')).toContainText('All changes saved');
    const draft = model.stored.get('JRE:daily:2026-11-01:2026-11-02');
    expect(draft.rows[0].start[0]).toBe('123.');
    expect(model.reportWrites()).toBe(0);
    expect(model.checkpoint()).toBe(true);
    expect(model.errors).toEqual([]);
  });
  for (const plant of ['JRE', 'UNILAND'])
    for (const [mode, collection] of [
      ['daily', 'drafts'],
      ['workingHours', 'workingHours'],
      ['nightShift', 'nightShifts'],
    ])
      test(`${plant} ${mode} native year entry stays 2026 and revisits stored readings without intermediate saves`, async ({
        page,
        isMobile,
      }) => {
        test.skip(isMobile, 'Android uses a native date picker, not editable keyboard segments.');
        const model = await setup(page),
          original = model.before[collection][plant];
        await page.locator(`[data-plant="${plant}"]`).click();
        await page.locator('#reading-mode').selectOption(mode);
        const ids =
          mode === 'daily'
            ? plant === 'JRE'
              ? ['start-date', 'end-date']
              : ['end-date', 'start-date']
            : ['work-date'];
        for (const id of ids) {
          await year(page.locator('#' + id), '2026');
          await expect(page.locator('#' + id)).toHaveValue(
            id === 'end-date' ? original.endDate : original.startDate,
          );
        }
        await expect(page.locator('#date-entry-note')).toBeVisible();
        await expect(page.locator('.entry-column')).toHaveAttribute('inert', '');
        expect(model.writes).toHaveLength(0);
        expect(model.reads).toHaveLength(0);
        await page.locator('#' + ids.at(-1)).press('Enter');
        await expect(page.locator('#date-entry-note')).toBeHidden();
        await page.waitForTimeout(600);
        expect(model.writes).toHaveLength(0);
        for (const targetYear of ['2027', '2026']) {
          for (const id of ids) await year(page.locator('#' + id), targetYear);
          const unchanged = model.writes.length;
          await page.waitForTimeout(550);
          expect(model.writes).toHaveLength(unchanged);
          await page.locator('#' + ids.at(-1)).press('Enter');
          await expect(page.locator('.entry-column')).not.toHaveAttribute('inert', '');
          const target = {
            ...original,
            startDate: original.startDate.replace('2026', targetYear),
            endDate: original.endDate.replace('2026', targetYear),
          };
          const expected = model.expected.get(periodKey(target));
          await expect(
            page.locator('.meter-input[data-row="0"][data-side="end"]').first(),
          ).toHaveValue(expected.rows[0].end[0]);
          await page.keyboard.press('Control+s');
          await expect(page.locator('#save-status')).toContainText('All changes saved');
        }
        for (const [key, draft] of model.stored)
          if (model.expected.has(key)) expect(raw(draft)).toEqual(raw(model.expected.get(key)));
        expect(JSON.stringify(model.writes)).not.toMatch(/0002-|0020-|0202-/);
        expect(model.checkpoint()).toBe(true);
        expect(model.reportWrites()).toBe(0);
        expect(model.errors).toEqual([]);
        await page.reload();
        await page.locator(`[data-plant="${plant}"]`).click();
        await page.locator('#reading-mode').selectOption(mode);
        await expect(
          page.locator('.meter-input[data-row="0"][data-side="end"]').first(),
        ).toHaveValue(original.rows[0].end[0]);
      });

  test('native partial dates cancel safely, block shortcut saves and survive late NTP initialization', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Android uses a native date picker, not editable keyboard segments.');
    const model = await setup(page, { deferTime: true }),
      input = page.locator('#end-date');
    await year(input, '20');
    await expect(input).toHaveValue('0020-10-28');
    model.releaseTime();
    await expect(page.locator('#clock-status')).toContainText('NTP synchronized');
    await expect(input).toHaveValue('0020-10-28');
    await input.press('Control+s');
    expect(model.writes).toHaveLength(0);
    await input.press('Escape');
    await expect(input).toHaveValue('2026-10-28');
    await expect(page.locator('#date-entry-note')).toBeHidden();
    await expect(page.locator('.entry-column')).not.toHaveAttribute('inert', '');
    expect(model.writes).toHaveLength(0);
    expect(model.checkpoint()).toBe(true);
    expect(model.errors).toEqual([]);
  });

  test('native typing cancels a queued intermediate calendar period and blur commits a finished date', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Android uses a native date picker, not editable keyboard segments.');
    const model = await setup(page),
      input = page.locator('#end-date');
    // Hold the 450 ms navigation timer while selecting native date segments.
    // Host/browser IPC speed must not decide whether this queue case is exercised.
    const now = Date.now();
    await page.clock.install({ time: new Date(now) });
    await page.clock.pauseAt(new Date(now + 1000));
    await input.fill('2027-10-28');
    await year(input, '2026');
    await expect(input).toHaveValue('2026-10-28');
    await page.locator('#reading-mode').focus();
    await expect(page.locator('#reading-mode')).toBeFocused();
    await expect(page.locator('#date-entry-note')).toBeHidden();
    await page.clock.runFor(700);
    await expect(input).toHaveValue('2026-10-28');
    expect(model.reads).toHaveLength(0);
    expect(model.writes).toHaveLength(0);
    await input.fill('');
    await expect(page.locator('#date-entry-note')).toBeHidden();
    await expect(input).toHaveValue('');
    expect(model.errors).toEqual([]);
  });

  test('complete picker dates retain immediate period loading for both factories and all modes', async ({
    page,
  }) => {
    const model = await setup(page);
    for (const plant of ['JRE', 'UNILAND']) {
      await page.locator(`[data-plant="${plant}"]`).click();
      for (const [mode, collection] of [
        ['daily', 'drafts'],
        ['workingHours', 'workingHours'],
        ['nightShift', 'nightShifts'],
      ]) {
        await page.locator('#reading-mode').selectOption(mode);
        const original = model.before[collection][plant];
        for (const targetYear of ['2027', '2026']) {
          if (mode === 'daily') {
            await page.locator('#end-date').fill(original.endDate.replace('2026', targetYear));
            await page.locator('#start-date').fill(original.startDate.replace('2026', targetYear));
          } else
            await page.locator('#work-date').fill(original.startDate.replace('2026', targetYear));
          await expect(page.locator('#date-entry-note')).toBeHidden();
          const target = {
            ...original,
            startDate: original.startDate.replace('2026', targetYear),
            endDate: original.endDate.replace('2026', targetYear),
          };
          await expect(
            page.locator('.meter-input[data-row="0"][data-side="end"]').first(),
          ).toHaveValue(model.expected.get(periodKey(target)).rows[0].end[0]);
        }
      }
    }
    for (const [key, draft] of model.stored)
      if (model.expected.has(key)) expect(raw(draft)).toEqual(raw(model.expected.get(key)));
    expect(model.checkpoint()).toBe(true);
    expect(model.reportWrites()).toBe(0);
    expect(model.errors).toEqual([]);
  });
});
