import { test, expect, modernWorkspace } from './fixtures.js';
import { reportPeriods } from '../fixtures/report-periods.mjs';
import {
  layout2Draft,
  layout3JreDraft,
  layout4JreDraft,
  layout6JreDraft,
  legacyText,
  layout5JreDraft,
} from '../fixtures/legacy-layout.mjs';
import { exampleDraft } from '../../examples.js';
import { PLANT_SCHEMAS } from '../../schema.js';
import { excelWorkspace } from '../fixtures/excel-periods.mjs';
import { gasPoint, GAS_TABLE_VERSION } from '../../gas.js';
import { periodKey, workspaceDrafts, sameWorkspace } from '../../storage.js';
import { reportSnapshot } from '../../server/report-data.js';
import { observationTime } from '../../reading-period.js';

const cell = (page, row, side = 'start', meter = 0) =>
  page.locator(`.meter-input[data-row="${row}"][data-side="${side}"][data-meter="${meter}"]`);
async function setup(page, legacy = false, date = '2026-09-16') {
  const j = reportPeriods('JRE', date),
    u = reportPeriods('UNILAND', date);
  const state = {
    version: 1,
    workspace: {
      version: 4,
      drafts: { JRE: j[0], UNILAND: u[0] },
      workingHours: { JRE: j[1], UNILAND: u[1] },
      nightShifts: { JRE: j[2], UNILAND: u[2] },
    },
  };
  if (legacy)
    for (const collection of ['drafts', 'workingHours', 'nightShifts'])
      state.workspace[collection].JRE = (
        legacy === 6
          ? layout6JreDraft
          : legacy === 4
            ? layout4JreDraft
            : legacy === 3
              ? layout3JreDraft
              : layout2Draft
      )(state.workspace[collection].JRE);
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
          username: 'jre-meter-test',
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
        stratum: 2,
        sampleAgeMs: 0,
        uncertaintyMs: 5,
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
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  return { state, errors };
}

test('new Outdoor slot shares the evening baseline, saves incomplete input and keeps old import values at the same timestamp', async ({
  page,
}, info) => {
  const { state, errors } = await setup(page, 6, '2026-11-06');
  const note = page.locator('.ratio .meter-start-note');
  await expect(note).toContainText('2026-11-06 17:00 WIB');
  await expect(note).toHaveCSS('display', 'block');
  const noteBox = await note.boundingBox();
  const ratioBox = await page.locator('tr[data-row="2"] .ratio strong').nth(2).boundingBox();
  expect(noteBox.y).toBeGreaterThanOrEqual(ratioBox.y + ratioBox.height);
  expect(noteBox.height).toBeLessThan(68);
  await expect(cell(page, 2, 'start', 2)).toHaveValue('');
  await expect(cell(page, 2, 'end', 2)).toHaveValue('');
  await page.locator('#reading-mode').selectOption('workingHours');
  await cell(page, 2, 'end', 2).fill('0010.125001');
  await page.locator('#reading-mode').selectOption('nightShift');
  await expect(cell(page, 2, 'start', 2)).toHaveValue('0010.125001');
  await expect(page.locator('[data-meter-usage="2-2"] strong')).toHaveText('0 kWh');
  await cell(page, 2, 'end', 2).fill('0010.250002');
  await expect(page.locator('[data-meter-usage="2-2"] strong')).toHaveText('5.00 kWh');
  const old = layout6JreDraft(state.workspace.nightShifts.JRE);
  await page.locator('#open-import').click();
  await page.locator('#import-side').selectOption('end');
  await page.locator('#import-text').fill(legacyText(old, 'end'));
  await page.locator('#apply-import').click();
  await expect(page.locator('#import-dialog')).toBeHidden();
  await expect(cell(page, 2, 'end', 2)).toHaveValue('0010.250002');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.workspace.nightShifts.JRE.rows[2].end[2]).toBe('0010.250002');
  await page.reload();
  await page.locator('#reading-mode').selectOption('nightShift');
  await expect(cell(page, 2, 'start', 2)).toHaveValue('0010.125001');
  await expect(cell(page, 2, 'end', 2)).toHaveValue('0010.250002');
  await page.locator('#search-meter').fill('Outdoor');
  await page.locator('#meter-table').screenshot({ path: info.outputPath('outdoor-meter3.png') });
  expect(errors).toEqual([]);
});
test('JRE names the Vacuum Box, uses converted branch deductions and keeps all periods readable', async ({
  page,
}, info) => {
  const { errors } = await setup(page);
  for (const [mode, dehum, vacuum, piping, net, repair] of [
    ['daily', '410.00', '400.00', '400.00', '200.00', '10.00'],
    ['workingHours', '164.00', '160.00', '160.00', '80.00', '4.00'],
    ['nightShift', '246.00', '240.00', '240.00', '120.00', '6.00'],
  ]) {
    await page.locator('#reading-mode').selectOption(mode);
    const text = await page.locator('#report-preview').inputValue();
    for (const lang of ['zh-CN', 'id', 'en']) {
      await page.locator('#language-select').selectOption(lang);
      await expect(page.locator('tr[data-row="4"] .ratio').nth(1)).toContainText('Vacuum Box');
      await expect(page.locator('tr[data-row="4"] .ratio strong').nth(1)).toHaveText('× 40');
      await expect(page.locator('tr[data-row="16"] .ratio strong')).toHaveText('× 40');
      await expect(page.locator('tr[data-row="4"] .energy > span')).toHaveText(dehum);
      await expect(page.locator('[data-meter-usage="4-1"] strong')).toHaveText(vacuum + ' kWh');
      await expect(page.locator('tr[data-row="16"] .energy > span')).toHaveText(piping);
      await expect(page.locator('tr[data-row="9"] .energy > span')).toHaveText(net);
      await expect(page.locator('tr[data-row="9"] .equipment small')).toContainText(
        'Dehumidifier, meter 2',
      );
      await expect(page.locator('tr[data-row="9"] .equipment small')).toContainText(
        'Piping Building 3#',
      );
      await expect(page.locator('tr[data-row="29"] .energy > span')).toHaveText(repair);
      await expect(page.locator('#report-preview')).toHaveValue(text);
      await expect(page.locator('#copy-report')).toBeEnabled();
    }
  }
  await page.locator('#reading-mode').selectOption('daily');
  await page.locator('#search-meter').fill('Dehumidifier');
  await page.locator('tr[data-row="4"]').first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('jre-vacuum-box.png') });
  await page.locator('#search-meter').fill('Electricity Building 3#');
  await page.locator('tr[data-row="9"]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('jre-building3-net.png') });
  expect(errors).toEqual([]);
});
test('Building 2 shows gross readings and net usage in all periods, preserves language bytes and blocks incomplete deductions', async ({
  page,
}, info) => {
  const { state, errors } = await setup(page);
  await page.locator('#search-meter').fill('Electricity Building 2#');
  const row = page.locator('tr[data-row="18"]');
  for (const [mode, net, gross] of [
    ['daily', '950.00', '3000.00'],
    ['workingHours', '380.00', '1200.00'],
    ['nightShift', '570.00', '1800.00'],
  ]) {
    await page.locator('#reading-mode').selectOption(mode);
    const report = await page.locator('#report-preview').inputValue();
    expect(report).toContain('19. Electricity Building 2#: ' + net + ' kWh');
    for (const language of ['zh-CN', 'id', 'en']) {
      await page.locator('#language-select').selectOption(language);
      await expect(row.locator('.energy > span')).toHaveText(net);
      await expect(page.locator('[data-meter-usage="18-0"] strong')).toHaveText(gross + ' kWh');
      for (const name of [
        'Heat Exchanger',
        'Outdoor',
        'Window',
        'Indoor',
        'Nitrogen and Refrigerant Station',
        'Charging Forklift Building 2',
      ])
        await expect(row.locator('.equipment small')).toContainText(name);
      await expect(row.locator('.equipment small')).toContainText(
        'Heat Exchanger, meters 1, 2, 3, 4',
      );
      await expect(row.locator('.equipment small')).toContainText('Window, meters 4, 5');
      expect(await page.locator('#report-preview').inputValue()).toBe(report);
    }
    const [start, end] = await Promise.all([
      cell(page, 18).boundingBox(),
      cell(page, 18, 'end').boundingBox(),
    ]);
    expect(Math.abs(start.y - end.y)).toBeLessThan(2);
  }
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('jre-building2-net.png') });
  await page.locator('#reading-mode').selectOption('daily');
  await cell(page, 18, 'end').fill('3029');
  await expect(row.locator('.energy > span')).toHaveText('-');
  await cell(page, 18, 'end').fill('4000');
  await page.locator('#search-meter').fill('Nitrogen and Refrigerant Station');
  await cell(page, 10, 'end').fill('');
  await expect(page.locator('#copy-report')).toBeDisabled();
  await page.locator('#search-meter').fill('Electricity Building 2#');
  await expect(row.locator('.energy > span')).toHaveText('-');
  await page.locator('#search-meter').fill('Nitrogen and Refrigerant Station');
  await cell(page, 10, 'end').fill('1010');
  await page.locator('#search-meter').fill('Electricity Building 2#');
  await expect(row.locator('.energy > span')).toHaveText('950.00');
  await page.locator('#search-meter').fill('Indoor');
  await cell(page, 1, 'end', 1).fill('');
  await expect(page.locator('#copy-report')).toBeDisabled();
  await page.locator('#search-meter').fill('Electricity Building 2#');
  await expect(row.locator('.energy > span')).toHaveText('-');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.workspace.drafts.JRE.rows[18].end[0]).toBe('4000');
  expect(state.workspace.drafts.JRE.rows[1].end[1]).toBe('');
  expect(errors).toEqual([]);
});

test('layout 4 adds a blank direct Forklift meter and shares only exact observations across periods and old imports', async ({
  page,
}, info) => {
  const { state, errors } = await setup(page, 4);
  await page.locator('#search-meter').fill('Charging Forklift Building 2');
  await expect(cell(page, 30)).toHaveValue('');
  await expect(cell(page, 30, 'end')).toHaveValue('');
  await expect(page.locator('#copy-report')).toBeDisabled();
  await cell(page, 30).fill('200');
  await cell(page, 30, 'end').fill('225');
  await page.locator('#reading-mode').selectOption('workingHours');
  await expect(cell(page, 30)).toHaveValue('200');
  await expect(cell(page, 30, 'end')).toHaveValue('');
  await cell(page, 30, 'end').fill('210');
  for (const [mode, start, end, usage, net] of [
    ['daily', '200', '225', '25.00', '935.00'],
    ['workingHours', '200', '210', '10.00', '374.00'],
    ['nightShift', '210', '225', '15.00', '561.00'],
  ]) {
    await page.locator('#reading-mode').selectOption(mode);
    const report = await page.locator('#report-preview').inputValue();
    expect(report).toContain('31. Charging Forklift Building 2: ' + usage + ' kWh');
    expect(report).toContain('19. Electricity Building 2#: ' + net + ' kWh');
    for (const language of ['zh-CN', 'id', 'en']) {
      await page.locator('#language-select').selectOption(language);
      await expect(cell(page, 30)).toHaveValue(start);
      await expect(cell(page, 30, 'end')).toHaveValue(end);
      await expect(page.locator('tr[data-row="30"] .ratio strong')).toContainText(
        language === 'zh-CN' ? '直接读数' : language === 'id' ? 'Langsung' : 'Direct',
      );
      await expect(page.locator('[data-meter-usage="30-0"] strong')).toHaveText(usage + ' kWh');
      await expect(page.locator('#report-preview')).toHaveValue(report);
      await expect(page.locator('#copy-report')).toBeEnabled();
    }
  }
  await cell(page, 30).scrollIntoViewIfNeeded();
  const startBox = await cell(page, 30).boundingBox(),
    endBox = await cell(page, 30, 'end').boundingBox();
  expect(Math.abs(startBox.y - endBox.y)).toBeLessThan(2);
  await page.screenshot({ path: info.outputPath('jre-forklift-building2.png') });
  await page.locator('#reading-mode').selectOption('daily');
  const old = layout4JreDraft(reportPeriods()[0]);
  const apply = async () => {
    await page.locator('#open-import').click();
    await page.locator('#import-side').selectOption('end');
    await page.locator('#import-text').fill(legacyText(old, 'end'));
    await page.locator('#apply-import').click();
    await expect(page.locator('#import-dialog')).toBeHidden();
  };
  await apply();
  await expect(cell(page, 30, 'end')).toHaveValue('225');
  old.endDate = '2026-09-18';
  await apply();
  await expect(cell(page, 30, 'end')).toHaveValue('');
  await page.locator('#undo-change').click();
  await expect(cell(page, 30, 'end')).toHaveValue('225');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.workspace.drafts.JRE.meterLayout).toBe(8);
  expect(state.workspace.nightShifts.JRE.rows[30].start).toEqual(['210']);
  await page.reload();
  await page.locator('#search-meter').fill('Charging Forklift Building 2');
  await expect(cell(page, 30, 'end')).toHaveValue('225');
  expect(errors).toEqual([]);
});

test('old JRE drafts keep new readings blank, then retain entered values through autosave, reload and next day', async ({
  page,
}) => {
  const { state, errors } = await setup(page, true);
  await expect(cell(page, 4)).toHaveValue('1000');
  await expect(cell(page, 4, 'start', 1)).toHaveValue('');
  await expect(cell(page, 29, 'end')).toHaveValue('');
  await expect(cell(page, 15, 'end', 2)).toHaveValue('');
  await expect(page.locator('#copy-report')).toBeDisabled();
  for (const side of ['start', 'end']) {
    await cell(page, 4, side, 1).fill(side === 'start' ? '1000' : '1010');
    await cell(page, 29, side).fill(side === 'start' ? '1000' : '1010');
    await cell(page, 30, side).fill(side === 'start' ? '1000' : '1010');
    await cell(page, 15, side, 2).fill(side === 'start' ? '1000' : '2000');
  }
  await page.locator('#reading-mode').selectOption('workingHours');
  await expect(cell(page, 4, 'start', 1)).toHaveValue('1000');
  await expect(cell(page, 4, 'end', 1)).toHaveValue('');
  await cell(page, 4, 'end', 1).fill('1004');
  await cell(page, 29, 'end').fill('1004');
  await cell(page, 30, 'end').fill('1004');
  await cell(page, 15, 'end', 2).fill('1400');
  await page.locator('#reading-mode').selectOption('nightShift');
  await expect(cell(page, 4, 'start', 1)).toHaveValue('1004');
  await expect(cell(page, 29, 'end')).toHaveValue('1010');
  await page.locator('#report-periods').selectOption('all');
  await expect(page.locator('#copy-report')).toBeEnabled();
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  for (const key of ['drafts', 'workingHours', 'nightShifts']) {
    expect(state.workspace[key].JRE.meterLayout).toBe(8);
    expect(state.workspace[key].JRE.rows).toHaveLength(32);
  }
  await page.reload();
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  await expect(cell(page, 4, 'end', 1)).toHaveValue('1010');
  await expect(cell(page, 15, 'end', 2)).toHaveValue('2000');
  await page.locator('#reading-mode').selectOption('nightShift');
  await expect(cell(page, 4, 'start', 1)).toHaveValue('1004');
  await page.locator('#next-day').click();
  await expect(page.locator('.entry-column')).not.toHaveAttribute('inert', '');
  await page.locator('#reading-mode').selectOption('workingHours');
  await expect(cell(page, 4, 'start', 1)).toHaveValue('1010');
  await expect(cell(page, 29)).toHaveValue('1010');
  await expect(cell(page, 4, 'end', 1)).toHaveValue('');
  await expect(cell(page, 15, 'start', 2)).toHaveValue('2000');
  expect(errors).toEqual([]);
});
test('legacy imports preserve only matching-date Vacuum Box and Repair readings and Undo restores all modes', async ({
  page,
}) => {
  const { errors } = await setup(page);
  const old = layout2Draft(reportPeriods()[0]);
  old.rows[4].end[0] = '1011';
  const apply = async (side, text) => {
    await page.locator('#open-import').click();
    await page.locator('#import-side').selectOption(side);
    await page.locator('#import-text').fill(text);
    await page.locator('#apply-import').click();
    await expect(page.locator('#import-dialog')).toBeHidden();
  };
  for (const side of ['start', 'end']) {
    await apply(side, legacyText(old, side));
    await expect(cell(page, 4, side, 1)).toHaveValue(side === 'start' ? '1000' : '1010');
    await expect(cell(page, 29, side)).toHaveValue(side === 'start' ? '1000' : '1010');
    await expect(cell(page, 15, side, 2)).toHaveValue(side === 'start' ? '1000' : '2000');
  }
  await expect(cell(page, 4, 'end')).toHaveValue('1011');
  await expect(page.locator('#copy-report')).toBeEnabled();
  old.endDate = '2026-09-18';
  await apply('end', legacyText(old, 'end'));
  await expect(cell(page, 4, 'end', 1)).toHaveValue('');
  await expect(cell(page, 29, 'end')).toHaveValue('');
  await expect(cell(page, 15, 'end', 2)).toHaveValue('');
  await expect(page.locator('#copy-report')).toBeDisabled();
  await page.locator('#undo-change').click();
  await expect(cell(page, 4, 'end', 1)).toHaveValue('1010');
  await expect(cell(page, 29, 'end')).toHaveValue('1010');
  await expect(page.locator('#end-date')).toHaveValue('2026-09-17');
  await page.locator('#reading-mode').selectOption('workingHours');
  await expect(cell(page, 4, 'end', 1)).toHaveValue('1004');
  expect(errors).toEqual([]);
});

test('JRE Window Vacuum Box and Piping meter 3 show separate net usage with aligned inputs in all periods', async ({
  page,
}, info) => {
  const { errors } = await setup(page);
  for (const [mode, window, meter, piping] of [
    ['daily', '3010.00', '600.00', '1010.00'],
    ['workingHours', '1204.00', '240.00', '404.00'],
    ['nightShift', '1806.00', '360.00', '606.00'],
  ]) {
    await page.locator('#reading-mode').selectOption(mode);
    const report = await page.locator('#report-preview').inputValue();
    for (const lang of ['zh-CN', 'id', 'en']) {
      await page.locator('#language-select').selectOption(lang);
      await expect(page.locator('tr[data-row="3"] .ratio').nth(5)).toContainText('Vacuum Box');
      await expect(page.locator('tr[data-row="3"] .ratio strong').nth(5)).toHaveText('× 40');
      await expect(page.locator('tr[data-row="3"] .energy > span')).toHaveText(window);
      await expect(page.locator('[data-meter-usage="15-2"] strong')).toHaveText(meter + ' kWh');
      await expect(page.locator('tr[data-row="15"] .energy > span')).toHaveText(piping);
      await expect(page.locator('tr[data-row="15"] .equipment small')).toContainText(
        'Window, meter 6',
      );
      await expect(page.locator('#report-preview')).toHaveValue(report);
      const a = await cell(page, 15, 'start', 2).boundingBox(),
        b = await cell(page, 15, 'end', 2).boundingBox();
      expect(Math.abs(a.y - b.y)).toBeLessThan(2);
      await expect(page.locator('#copy-report')).toBeEnabled();
    }
  }
  await page.locator('#reading-mode').selectOption('daily');
  await page.locator('#search-meter').fill('Piping Building 1');
  await cell(page, 15, 'end', 2).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('jre-piping-meter3-net.png') });
  await cell(page, 15, 'end', 2).fill('1399');
  await expect(page.locator('[data-meter-usage="15-2"] strong')).toHaveText('- kWh');
  await expect(page.locator('tr[data-row="15"] .energy > span')).toHaveText('-');
  await expect(cell(page, 15, 'end', 2)).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('tr[data-row="19"] .energy > span')).toHaveText('600.00');
  expect(errors).toEqual([]);
});

test('Structural zero rule applies to every electricity period with original readings and translated guidance', async ({
  page,
}, info) => {
  const { state, errors } = await setup(page);
  await cell(page, 19, 'end').fill('1010');
  await page.locator('#reading-mode').selectOption('workingHours');
  await cell(page, 19, 'end').fill('1004');
  await page.locator('#search-meter').fill('Structural Laboratory');
  const row = page.locator('tr[data-row="19"]');
  for (const [mode, start, end, gross] of [
    ['daily', '1000', '1010', '10.00'],
    ['workingHours', '1000', '1004', '4.00'],
    ['nightShift', '1004', '1010', '6.00'],
  ]) {
    await page.locator('#reading-mode').selectOption(mode);
    const report = await page.locator('#report-preview').inputValue();
    for (const [lang, hint] of [
      ['zh-CN', '净用量按 0 计'],
      ['id', 'pengurang lebih besar'],
      ['en', 'included usage is higher'],
    ]) {
      await page.locator('#language-select').selectOption(lang);
      await expect(row.locator('.equipment small')).toContainText(hint);
      await expect(row.locator('.energy > span')).toHaveText('0');
      await expect(page.locator('[data-meter-usage="19-0"] strong')).toHaveText(gross + ' kWh');
      await expect(cell(page, 19, 'start')).toHaveValue(start);
      await expect(cell(page, 19, 'end')).toHaveValue(end);
      await expect(page.locator('#report-preview')).toHaveValue(report);
      await expect(page.locator('#copy-report')).toBeEnabled();
      expect(report).toContain('20. Structural Laboratory: 0 kWh');
    }
  }
  await cell(page, 19, 'end').scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('structural-zero-all-periods.png') });
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.workspace.drafts.JRE.rows[19].end).toEqual(['1010']);
  expect(state.workspace.workingHours.JRE.rows[19].end).toEqual(['1004']);
  expect(state.workspace.nightShifts.JRE.rows[19].start).toEqual(['1004']);
  await page.reload();
  await page.locator('#search-meter').fill('Structural Laboratory');
  await expect(row.locator('.energy > span')).toHaveText('0');
  expect(errors).toEqual([]);
});

test('layout 3 Piping upgrades with a blank third meter and old imports preserve only matching observations', async ({
  page,
}) => {
  const { state, errors } = await setup(page, 3);
  await expect(cell(page, 15, 'start', 2)).toHaveValue('');
  await expect(cell(page, 15, 'end', 2)).toHaveValue('');
  await expect(page.locator('#copy-report')).toBeDisabled();
  await cell(page, 15, 'start', 2).fill('1000');
  await cell(page, 15, 'end', 2).fill('2000');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  expect(state.workspace.drafts.JRE.meterLayout).toBe(8);
  await page.reload();
  await expect(cell(page, 15, 'end', 2)).toHaveValue('2000');
  const old = layout3JreDraft(reportPeriods()[0]);
  const apply = async () => {
    await page.locator('#open-import').click();
    await page.locator('#import-side').selectOption('end');
    await page.locator('#import-text').fill(legacyText(old, 'end'));
    await page.locator('#apply-import').click();
    await expect(page.locator('#import-dialog')).toBeHidden();
  };
  await apply();
  await expect(cell(page, 15, 'end', 2)).toHaveValue('2000');
  old.endDate = '2026-09-18';
  await apply();
  await expect(cell(page, 15, 'end', 2)).toHaveValue('');
  await page.locator('#undo-change').click();
  await expect(cell(page, 15, 'end', 2)).toHaveValue('2000');
  expect(errors).toEqual([]);
});

// jre warehouse
{
  const cell = (page, side) =>
    page.locator('.meter-input[data-row="31"][data-side="' + side + '"][data-meter="0"]');
  async function setup(page, date, legacy = false) {
    const j = reportPeriods('JRE', date),
      u = reportPeriods('UNILAND', date);
    j.forEach((d, i) => {
      d.rows[31].start = [['10', '10', '11'][i]];
      d.rows[31].end = [['12', '11', '12'][i]];
    });
    const state = {
      version: 1,
      workspace: {
        version: 4,
        drafts: { JRE: j[0], UNILAND: u[0] },
        workingHours: { JRE: j[1], UNILAND: u[1] },
        nightShifts: { JRE: j[2], UNILAND: u[2] },
      },
    };
    if (legacy)
      for (const key of ['drafts', 'workingHours', 'nightShifts'])
        state.workspace[key].JRE = layout5JreDraft(state.workspace[key].JRE);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/api/auth', (r) =>
      r.fulfill({
        json: {
          available: true,
          user: {
            id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
            username: 'warehouse-test',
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
        state.workspace = r.request().postDataJSON().workspace;
        state.version++;
      }
      return r.fulfill({
        json: {
          workspace: modernWorkspace(state.workspace),
          version: state.version,
          updated_at: '2026-10-25T12:00:00Z',
        },
      });
    });
    await page.goto('/');
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
    return { state, errors };
  }
  test('JRE row32 uses x40 and net Warehouse in every mode with aligned inputs, raw export and incomplete autosave', async ({
    page,
  }, info) => {
    const { state, errors } = await setup(page, '2026-10-25');
    for (const [mode, usage, net] of [
      ['daily', '80.00', '320.00'],
      ['workingHours', '40.00', '120.00'],
      ['nightShift', '40.00', '200.00'],
    ]) {
      await page.locator('#reading-mode').selectOption(mode);
      for (const language of ['en', 'zh-CN', 'id']) {
        await page.locator('#language-select').selectOption(language);
        await page.locator('#search-meter').fill('Warehouse');
        await expect(page.locator('tr[data-row="31"] .equipment-number')).toHaveText('32');
        await expect(page.locator('tr[data-row="31"] .ratio strong')).toHaveText('× 40');
        await expect(page.locator('tr[data-row="31"] .energy > span')).toHaveText(usage);
        await expect(page.locator('tr[data-row="25"] .energy > span')).toHaveText(net);
        const text = await page.locator('#report-preview').inputValue();
        expect(text).toContain('32. Warehouse Lighting: ' + usage + ' kWh');
        expect(text).toContain('26. Warehouse Area: ' + net + ' kWh');
        await cell(page, 'end').scrollIntoViewIfNeeded();
        const a = await cell(page, 'start').boundingBox(),
          b = await cell(page, 'end').boundingBox();
        expect(Math.abs(a.y - b.y)).toBeLessThan(2);
      }
    }
    await page.locator('#language-select').selectOption('en');
    await page.screenshot({ path: info.outputPath('jre-warehouse-lighting.png') });
    await page.locator('#reading-mode').selectOption('daily');
    await page.locator('#open-raw-export').click();
    await page.locator('#raw-export-scope').selectOption('electricity');
    await expect(page.locator('#raw-export-preview')).toHaveValue(
      /32\. Warehouse Lighting: 12 \(Ratio 40\)$/,
    );
    await page.locator('[data-close-dialog="raw-export-dialog"]').click();
    await cell(page, 'end').fill('');
    await expect(page.locator('#copy-report')).toBeDisabled();
    await expect(page.locator('tr[data-row="25"] .energy > span')).toHaveText('-');
    await page.keyboard.press('Control+s');
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
    expect(state.workspace.drafts.JRE.meterLayout).toBe(8);
    expect(state.workspace.drafts.JRE.rows[31].end).toEqual(['']);
    await page.reload();
    await page.locator('#search-meter').fill('Warehouse');
    await expect(cell(page, 'end')).toHaveValue('');
    expect(errors).toEqual([]);
  });
  test('layout5 boundary report remains zero, keeps the real Oct25 reading and carries it forward', async ({
    page,
  }) => {
    const { errors } = await setup(page, '2026-10-24', true);
    await page.locator('#search-meter').fill('Warehouse');
    await expect(cell(page, 'start')).toHaveValue('0');
    await expect(cell(page, 'end')).toHaveValue('');
    await expect(page.locator('tr[data-row="31"] .energy > span')).toHaveText('0');
    await expect(page.locator('tr[data-row="25"] .energy > span')).toHaveText('400.00');
    await cell(page, 'end').fill('10');
    await expect(page.locator('#report-preview')).toHaveValue(/32\. Warehouse Lighting: 0 kWh/);
    await page.locator('#start-date').fill('2026-10-25');
    await page.locator('#end-date').fill('2026-10-26');
    await expect(cell(page, 'start')).toHaveValue('10');
    await expect(cell(page, 'end')).toHaveValue('');
    await expect(page.locator('tr[data-row="31"] .energy > span')).toHaveText('-');
    await page.keyboard.press('Control+s');
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
    await page.reload();
    await page.locator('#search-meter').fill('Warehouse');
    await expect(cell(page, 'start')).toHaveValue('10');
    await expect(cell(page, 'end')).toHaveValue('');
    expect(errors).toEqual([]);
  });
}

test('UNILAND legacy draft keeps equipment identities, manual utilities and water during upgrade', async ({
  page,
}, info) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const old = exampleDraft('UNILAND');
  delete old.meterLayout;
  old.rows = PLANT_SCHEMAS.UNILAND.rows
    .map((row, i) => ({ row, values: old.rows[i] }))
    .filter(({ row }) => row.legacyIndex < 28)
    .sort((a, b) => a.row.legacyIndex - b.row.legacyIndex)
    .map(({ values }) => ({ ...values, start: [values.start[0]], end: [values.end[0]] }));
  old.utilities[1].value = '12.5';
  old.utilities[4].value = '25.5';
  old.utilities[6].value = '3.5';
  let workspace = { version: 4, drafts: { JRE: exampleDraft('JRE'), UNILAND: old } },
    version = 1;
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
  await page.route('**/api/time', (route) =>
    route.fulfill({ status: 503, json: { error: 'NTP_UNAVAILABLE' } }),
  );
  await page.route('**/api/drafts', (route) => {
    if (route.request().method() === 'POST') {
      workspace = route.request().postDataJSON().workspace;
      version++;
    }
    return route.fulfill({ json: { workspace, version } });
  });
  await page.goto('/');
  await page.locator('[data-plant="UNILAND"]').click();
  await expect(page.locator('.meter-input')).toHaveCount(96);
  await expect(page.locator('.meter-input[data-row="13"][data-side="end"]')).toHaveValue(
    old.rows[12].end[0],
  );
  await expect(page.locator('.meter-input[data-row="12"][data-side="start"]').first()).toHaveValue(
    '',
  );
  await expect(page.locator('.meter-input[data-row="15"][data-side="end"]')).toHaveValue('');
  await expect(page.locator('#copy-report')).toBeDisabled();
  await expect(page.locator('#utilities-section')).toHaveCount(0);
  await expect(page.locator('#gas-section [data-utility="1"]')).toHaveValue('12.5');
  await expect(page.locator('#gas-section [data-utility="6"]')).toHaveValue('3.5');
  await expect(page.locator('#water-legacy')).toContainText('25.5 m³');
  await page.locator('#water-use-readings').click();
  await page.locator('#water-start').fill('100');
  await page.locator('#water-end').fill('125.5');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  await page.reload();
  await page.locator('[data-plant="UNILAND"]').click();
  await expect(page.locator('#water-total')).toContainText('25.5 m³');
  await expect(page.locator('#gas-section [data-utility="6"]')).toHaveValue('3.5');
  await page.locator('#water-section').scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('uniland-water.png') });
  await page.locator('#search-meter').fill('Piping');
  await page.locator('.meter-input[data-row="12"]').first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('uniland-piping.png') });
  expect(workspace.drafts.UNILAND.meterLayout).toBe(4);
  expect(errors).toEqual([]);
});

test('JRE additional readings persist, follow dates and add only report notes across languages', async ({
  page,
}, info) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/time', (route) =>
    route.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
  );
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
  await page.locator('[data-plant="UNILAND"]').click();
  await expect(page.locator('#additional-section')).toBeHidden();
  await page.locator('[data-plant="JRE"]').click();
  await page.locator('#load-example').click();
  await page.locator('#additional-0-start').fill('100,25');
  await expect(page.locator('#copy-report')).toBeDisabled();
  await page.locator('#additional-0-end').fill('120.5');
  await expect(page.locator('#additional-value-0')).toHaveText('20.25 kWh');
  await expect(page.locator('#copy-report')).toBeEnabled();
  const report = await page.locator('#report-preview').inputValue();
  expect(report).toContain('T1 consumption: 20.25 kWh');
  for (const lang of ['zh-CN', 'id', 'en']) {
    await page.locator('#language-select').selectOption(lang);
    await expect(page.locator('#additional-0-start')).toHaveValue('100,25');
    await expect(page.locator('#report-preview')).toHaveValue(report);
  }
  await page
    .locator('#additional-section')
    .screenshot({ path: info.outputPath('additional-readings.png') });
  await page.locator('#open-raw-export').click();
  await expect(page.locator('#raw-export-preview')).toHaveValue(/\nT1: 120\.5 kWh/);
  await page.locator('#raw-export-scope').selectOption('electricity');
  await expect(page.locator('#raw-export-preview')).not.toHaveValue(/T1/);
  await page.locator('[data-close-dialog="raw-export-dialog"]').click();
  await page.keyboard.press('Control+s');
  await page.reload();
  await page.locator('[data-plant="JRE"]').click();
  await expect(page.locator('#additional-0-end')).toHaveValue('120.5');
  await page.locator('#next-day').click();
  await expect(page.locator('#additional-0-start')).toHaveValue('120.5');
  await expect(page.locator('#additional-0-end')).toHaveValue('');
  await page.locator('#undo-change').click();
  await expect(page.locator('#additional-0-start')).toHaveValue('100,25');
  const end = await page.locator('#end-date').inputValue();
  await page.locator('#start-date').fill(end);
  await page.locator('#start-date').dispatchEvent('change');
  await expect(page.locator('#additional-0-start')).toHaveValue('120.5');
  await page.locator('[data-plant="UNILAND"]').click();
  await expect(page.locator('#additional-section')).toBeHidden();
  await expect(page.locator('#additional-body')).toBeEmpty();
  expect(errors).toEqual([]);
});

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
