import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { buildBuiltinMeterConfig } from '../../meter-config.js';
import { reportPeriods } from '../fixtures/report-periods.mjs';
import { modernWorkspace } from './fixtures.js';

const catalog = JSON.parse(
  await readFile(new URL('../fixtures/meter-config-editor-catalog.json', import.meta.url), 'utf8'),
);
const screenshots =
  process.env.METER_CONFIG_SCREENSHOTS ?? join(tmpdir(), 'midea-meter-config-editor');
const builtin = {
  enabled: true,
  versions: Object.fromEntries(
    ['JRE', 'UNILAND'].map((factory) => [
      factory,
      [{ factory, version: 0, effectiveFrom: null, document: buildBuiltinMeterConfig(factory) }],
    ]),
  ),
};
const editor = (page) => page.getByRole('dialog', { name: 'Meter configuration' });
const card = (page, name) =>
  editor(page)
    .locator('.mc-card')
    .filter({ has: page.getByRole('heading', { name, exact: true }) });
const rows = (page) => editor(page).locator('.mc-panel > .mc-list > .mc-card h4');

// The production allowlist and entry point belong to S-CORE-B. Route the editor and
// model source assets and load the existing built styles and confirm module.
test.beforeEach(async ({ page, baseURL }, info) => {
  await page.setViewportSize(
    info.project.name === 'mobile' ? { width: 390, height: 844 } : { width: 1440, height: 900 },
  );
  await page.clock.setFixedTime(new Date('2026-12-05T08:00:00+07:00'));
  await page.route('**/meter-editor-test', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1">
      <link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/workspace.css">
      <link rel="stylesheet" href="/panels.css"></head><body><main id="application-surface">
      <button id="edit">Edit configuration</button></main></body></html>`,
    }),
  );
  for (const file of [
    'ui/meter-config-editor.js',
    'i18n/meter-config.js',
    'meter-config-editor.css',
    'meter-config.js',
  ]) {
    await page.route(new URL(file, baseURL).href, (route) =>
      route.fulfill({
        path: fileURLToPath(new URL(`../../${file}`, import.meta.url)),
        contentType: file.endsWith('.css') ? 'text/css' : 'text/javascript',
      }),
    );
  }
  await page.goto('/meter-editor-test');
  await page.evaluate(async (fixture) => {
    const { mountMeterConfigEditor } = await import('/ui/meter-config-editor.js');
    const { confirmMeterConfigChange } = await import('/ui/step-up-confirm.js');
    const { validateMeterConfig } = await import('/meter-config.js');
    const officialValidation = ({ factory, candidate, effectiveFrom, baseVersion, reason }) =>
      validateMeterConfig(
        { factory, document: candidate, effectiveFrom, baseVersion, reason },
        { head: window.fixture.versions[factory].at(-1), nowWIB: '2026-12-05T08:00+07:00' },
      );
    window.editorCalls = [];
    window.testIdentity = { id: 'synthetic-editor', canEditMeterConfig: true };
    window.fixture = fixture;
    window.editorApi = mountMeterConfigEditor({
      getIdentity: () => window.testIdentity,
      client: {
        getCatalog: async () => structuredClone(window.fixture),
        validate: async (factory, candidate, effectiveFrom, review) => {
          window.editorCalls.push(['validate', { factory, effectiveFrom, review }]);
          if (window.useOfficialCatalog) {
            const result = officialValidation({ factory, candidate, effectiveFrom, ...review });
            return {
              ...result,
              valid: result.issues.length === 0,
              baseVersion: review.baseVersion,
            };
          }
          return {
            valid: true,
            baseVersion: review.baseVersion,
            diff: { rows: [{ id: candidate.rows[0].id, change: 'rename', fields: ['name'] }] },
          };
        },
        publish: async (payload) => {
          window.editorCalls.push([
            'publish',
            { ...payload, password: payload.password === 'synthetic-pass' },
          ]);
          if (window.forceConflict) throw Object.assign(new Error('conflict'), { status: 409 });
          const { factory, candidate, effectiveFrom, baseVersion } = payload;
          const document = window.useOfficialCatalog
            ? officialValidation(payload).document
            : candidate;
          return {
            config: { factory, document, effectiveFrom, version: baseVersion + 1 },
          };
        },
      },
      confirmPublish: (options) => {
        window.editorCalls.push(['confirm', options]);
        return confirmMeterConfigChange(options);
      },
      onPublished: ({ config }) => {
        window.publishedConfig = config;
        window.editorCalls.push(['published', config.version]);
      },
    });
    document.getElementById('edit').addEventListener('click', () => window.editorApi.open('JRE'));
  }, catalog);
});

async function open(page) {
  await page.getByRole('button', { name: 'Edit configuration' }).click();
  await expect(card(page, 'Warehouse')).toBeVisible();
  await expect(editor(page)).toHaveCSS('display', 'flex');
}

async function openBuiltin(page) {
  await page.evaluate((fixture) => {
    window.fixture = fixture;
    window.useOfficialCatalog = true;
  }, builtin);
  await page.getByRole('button', { name: 'Edit configuration' }).click();
  await expect(card(page, 'Total')).toBeVisible();
}

async function openMeters(equipment) {
  const summary = equipment.locator('.mc-meter-summary');
  if ((await summary.getAttribute('aria-expanded')) === 'false') await summary.click();
  await expect(summary).toHaveAttribute('aria-expanded', 'true');
}

async function equipmentAction(equipment, name, action) {
  await equipment.getByRole('button', { name: `Actions for ${name}` }).click();
  await equipment.getByRole('button', { name: action, exact: true }).click();
}

async function renameWarehouse(page, name) {
  await equipmentAction(card(page, 'Warehouse'), 'Warehouse', 'Rename Warehouse');
  const input = card(page, 'Warehouse').getByRole('textbox', { name: 'Rename' });
  await input.fill(name);
  await input.press('Enter');
  await expect(card(page, name)).toBeVisible();
}

async function prepareReview(page) {
  await renameWarehouse(page, 'Warehouse North');
  await expect(editor(page).getByLabel('Effective date')).toHaveValue('');
  await editor(page).getByLabel('Effective date').fill('2026-12-12');
  await editor(page).getByLabel('Effective time (WIB)').fill('08:00');
  await editor(page).getByLabel('Reason').fill('Replace the feeder label');
  await editor(page).getByRole('button', { name: 'Review and submit' }).click();
  return page.getByRole('dialog', { name: 'Review JRE meter changes' });
}

async function submitReview(review) {
  await review.locator('input[type=password]').fill('synthetic-pass');
  await review.getByRole('button', { name: 'Submit change' }).click();
}

test('renames equipment and meters, edits notes, and keeps independent factory drafts', async ({
  page,
}) => {
  await open(page);
  await expect(editor(page)).toContainText('Built-in configuration (version 0)');
  await expect(editor(page)).not.toContainText('Effective from');
  await equipmentAction(card(page, 'Main Total'), 'Main Total', 'Show equipment details');
  await expect(editor(page)).toContainText('Locked. This equipment supplies the report total.');
  await expect(editor(page).locator('.mc-body')).toHaveJSProperty('scrollLeft', 0);
  expect(
    await editor(page)
      .locator('.mc-body')
      .evaluate((item) => item.scrollWidth <= item.clientWidth),
  ).toBe(true);
  await renameWarehouse(page, 'Warehouse North');
  const warehouse = card(page, 'Warehouse North');
  await openMeters(warehouse);
  await warehouse.getByRole('button', { name: 'Rename Meter 1' }).click();
  const meterName = warehouse.getByRole('textbox', { name: 'Meter name' });
  await meterName.fill('Not applied');
  await meterName.press('Escape');
  await expect(warehouse.getByRole('button', { name: 'Rename Meter 1' })).toBeFocused();
  await warehouse.getByRole('button', { name: 'Rename Meter 1' }).click();
  await meterName.fill('Intake feeder');
  await meterName.press('Enter');
  await expect(warehouse.getByRole('button', { name: 'Rename Intake feeder' })).toBeVisible();
  await equipmentAction(warehouse, 'Warehouse North', 'Edit notes');
  await warehouse.getByLabel('Notes (optional)').fill('A line of notes\nA second line');
  await warehouse.getByRole('button', { name: 'Save', exact: true }).click();
  await warehouse.getByRole('button', { name: 'Show full notes' }).click();
  await expect(warehouse.locator('.mc-notes')).toHaveCSS('white-space', 'pre-wrap');
  await editor(page).getByLabel('Factory').selectOption('UNILAND');
  await expect(card(page, 'Loading Bay')).toBeVisible();
  await editor(page).getByLabel('Factory').selectOption('JRE');
  await expect(warehouse).toContainText('A second line');
});

test('adds meters through both equipment choices and validates Direct and custom ratios', async ({
  page,
}) => {
  await open(page);
  const add = editor(page).getByRole('button', { name: 'Add equipment' });
  await add.click();
  const search = page.getByRole('combobox', { name: 'Search or enter a new name' });
  await search.fill('Office');
  await search.press('ArrowDown');
  await search.press('Enter');
  await editor(page).locator('.mc-add').getByRole('button', { name: 'Save' }).click();
  await expect(card(page, 'Office').locator('.mc-meter-summary')).toHaveAccessibleName(
    '2 meters: Direct, Direct',
  );
  await expect(card(page, 'Office').locator('.mc-chip')).toHaveText(['Direct', 'Direct']);
  await add.click();
  await search.fill('Compressor Room');
  await page.getByRole('option', { name: 'Create new equipment “Compressor Room”' }).click();
  const form = editor(page).locator('.mc-add');
  await form.getByLabel('Notes (optional)').fill('Synthetic note');
  await form.getByRole('radio', { name: 'Custom' }).check();
  const ratio = form.getByLabel('Multiplier');
  await ratio.fill('0');
  await expect(form.getByText(/Enter a multiplier/)).toBeVisible();
  await ratio.fill('0,16');
  await form.getByRole('button', { name: 'Save' }).click();
  const compressor = card(page, 'Compressor Room');
  await expect(compressor).toContainText('x0.16');
  await equipmentAction(compressor, 'Compressor Room', 'Add meter');
  await compressor.getByRole('radio', { name: 'Custom' }).check();
  await compressor.getByLabel('Multiplier').fill('40');
  await compressor.getByRole('button', { name: 'Save' }).click();
  await expect(compressor.locator('.mc-chip')).toHaveText(['x0.16', 'x40']);
  await compressor.getByRole('button', { name: 'Edit ratio' }).last().click();
  await compressor.getByLabel('Multiplier').fill('1');
  await compressor.getByRole('button', { name: 'Save' }).click();
  await expect(compressor.locator('.mc-chip')).toHaveText(['x0.16', 'Direct']);
});

test('archives and restores without deleting and blocks a legacy dependency', async ({ page }) => {
  await open(page);
  const warehouse = card(page, 'Warehouse');
  await openMeters(warehouse);
  await warehouse.locator('.mc-meter').first().getByRole('button', { name: 'Archive' }).click();
  await expect(editor(page)).toContainText('This item is required by an existing report rule.');
  await warehouse.locator('.mc-meter').last().getByRole('button', { name: 'Archive' }).click();
  await expect(warehouse.locator('.mc-archived-meters')).not.toHaveAttribute('open', '');
  await warehouse.getByText('Archived (1)', { exact: true }).click();
  await warehouse.getByRole('button', { name: 'Restore' }).click();
  await expect(warehouse.locator('.mc-chip')).toHaveText(['Direct', 'x40']);
  const office = card(page, 'Office');
  await equipmentAction(office, 'Office', 'Archive');
  await expect(rows(page)).toHaveText(['Warehouse', 'Main Total']);
  await editor(page).locator('.mc-panel > .mc-archived > summary').click();
  await office.getByRole('button', { name: 'Restore' }).click();
  await expect(rows(page)).toHaveText(['Warehouse', 'Office', 'Main Total']);
});

test('reorders equipment using real pointer input and captures an in-flight transform', async ({
  page,
}, info) => {
  await openBuiltin(page);
  const initialOrder = await rows(page).allTextContents();
  const indoor = card(page, 'Indoor');
  const outdoor = card(page, 'Outdoor');
  await openMeters(outdoor);
  const outdoorHandle = outdoor.getByRole('button', { name: 'Reorder Outdoor' });
  await outdoorHandle.scrollIntoViewIfNeeded();
  const handleBox = await outdoorHandle.boundingBox();
  const targetBox = await indoor.boundingBox();
  const bodyBox = await editor(page).locator('.mc-body').boundingBox();
  const x = Math.round(handleBox.x + handleBox.width / 2);
  const start = Math.round(handleBox.y + handleBox.height / 2);
  const end = Math.round(targetBox.y + targetBox.height / 4);
  expect(end).toBeGreaterThan(bodyBox.y + 54);
  expect(end).toBeLessThan(targetBox.y + targetBox.height / 2);
  const touch = info.project.name === 'mobile' ? await page.context().newCDPSession(page) : null;
  const point = (y) => [{ x, y, id: 1 }];
  if (touch) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(start) });
  } else {
    await page.mouse.move(x, start);
    await page.mouse.down();
  }
  await expect(outdoor).toHaveClass(/mc-lift/);
  await indoor.evaluate((element) => {
    window.glideFrame = new Promise((resolve) => {
      const deadline = performance.now() + 2000;
      function sample() {
        const transform = getComputedStyle(element).transform;
        if (transform !== 'none' || performance.now() > deadline) resolve(transform);
        else requestAnimationFrame(sample);
      }
      sample();
    });
  });
  if (touch)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(end) });
  else await page.mouse.move(x, end);
  expect(await page.evaluate(() => window.glideFrame)).not.toBe('none');
  await page.screenshot({ path: join(screenshots, info.project.name, 'mid-drag.png') });
  if (touch) await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  else await page.mouse.up();
  await expect(rows(page)).toHaveText(['Total', 'Outdoor', 'Indoor', ...initialOrder.slice(3)]);
  await expect(editor(page).getByRole('status')).toContainText(
    'Dropped Outdoor, position 2 of 32.',
  );
});

test('keyboard reorders meters, cancels on Escape, and respects reduced motion and motion off', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  const warehouse = card(page, 'Warehouse');
  await openMeters(warehouse);
  const handle = warehouse.getByRole('button', { name: 'Reorder Meter 2' });
  await handle.focus();
  await handle.press('Space');
  await handle.press('ArrowUp');
  await expect(warehouse.locator('.mc-chip')).toHaveText(['x40', 'Direct']);
  await expect(warehouse.locator('.mc-lift')).toHaveCSS('transform', 'none');
  await handle.press('Escape');
  await expect(warehouse.locator('.mc-chip')).toHaveText(['Direct', 'x40']);
  await expect(warehouse.locator('.mc-meter-summary')).toHaveAccessibleName(
    '2 meters: Direct, x40',
  );
  await expect(handle).toBeFocused();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('#application-surface').evaluate((element) => {
    element.dataset.panelMotion = 'off';
  });
  await handle.press('Enter');
  await handle.press('ArrowUp');
  await expect(warehouse.locator('.mc-lift')).toHaveCSS('transform', 'none');
  await handle.press('Enter');
  await expect(warehouse.locator('.mc-chip')).toHaveText(['x40', 'Direct']);
  await expect(warehouse.locator('.mc-meter-summary')).toHaveAccessibleName(
    '2 meters: x40, Direct',
  );
  await expect(editor(page).getByText('Changes: 2')).toBeVisible();
});

test('moves a locked Excel column, inserts a blank, and only assigns compatible equipment', async ({
  page,
}) => {
  await open(page);
  await editor(page).getByRole('button', { name: 'Excel column mapping' }).click();
  const equipment = editor(page).getByLabel('Source for E');
  await expect(equipment.getByRole('option', { name: 'Main Total' })).toHaveCount(0);
  await equipment.selectOption({ label: 'Office' });
  const handle = editor(page).getByRole('button', { name: 'Reorder Column F' });
  await handle.focus();
  await handle.press('Space');
  await handle.press('ArrowUp');
  await handle.press('Space');
  await expect(editor(page).locator('.mc-column').first()).toContainText('Water');
  await expect(editor(page).getByLabel('Source for F')).toHaveValue('JRE:r1');
  await editor(page).getByRole('button', { name: 'Insert blank' }).click();
  await expect(editor(page).locator('.mc-letters button')).toHaveText(['E', 'F', 'G', 'H']);
  await expect(editor(page).locator('.mc-column').first()).toContainText('Water');
  await expect(editor(page).getByLabel('Source for H')).toHaveValue('');
});

for (const [kind, label] of [
  ['blank', 'Blank'],
  ['separator', 'Separator'],
]) {
  test(`commits a pending Excel letter edit and inserts a ${kind} on one activation`, async ({
    page,
  }, info) => {
    await openBuiltin(page);
    const dialog = editor(page);
    await dialog.getByRole('button', { name: 'Excel column mapping' }).click();
    const chips = dialog.locator('.mc-letters button');
    await dialog.getByRole('textbox', { name: 'Excel column for T1 (E)' }).fill('H');
    const button = dialog.getByRole('button', { name: `Insert ${kind}` });
    if (info.project.name === 'mobile') await button.tap();
    else await button.click();
    await expect(dialog.getByRole('textbox', { name: 'Excel column for T1 (H)' })).toHaveValue('H');
    await expect(dialog.getByRole('textbox', { name: 'Excel column for T4 (E)' })).toHaveValue('E');
    await expect(chips).toHaveCount(50);
    await expect(chips.last()).toHaveText('BB');
    await expect(
      dialog.getByRole('textbox', { name: `Excel column for ${label} (BB)` }),
    ).toHaveValue('BB');
  });
}

test('Excel row actions still apply to their source when a pending letter is swapped', async ({
  page,
}, info) => {
  await openBuiltin(page);
  const dialog = editor(page);
  await dialog.getByRole('button', { name: 'Excel column mapping' }).click();
  const letter = (name) => dialog.getByRole('textbox', { name: `Excel column for ${name}` });
  const action = (name, action) =>
    dialog
      .locator('.mc-column')
      .filter({ has: page.getByRole('textbox', { name: `Excel column for ${name}` }) })
      .getByRole('button', { name: action });
  const activate = async (button) => {
    if (info.project.name === 'mobile') await button.tap();
    else await button.click();
  };
  await letter('T1 (E)').fill('H');
  await activate(action('T4 (H)', 'Set blank'));
  await expect(letter('T1 (H)')).toHaveValue('H');
  await expect(letter('Blank (E)')).toHaveValue('E');
  await letter('T1 (H)').fill('F');
  await activate(action('T2 (F)', 'Remove column'));
  await expect(letter('T1 (F)')).toHaveValue('F');
  await expect(dialog.getByRole('textbox', { name: /^Excel column for T2 / })).toHaveCount(0);
});

test('the review names a removed special Excel column and publishing stays possible', async ({
  page,
}) => {
  await openBuiltin(page);
  const dialog = editor(page);
  await dialog.getByRole('button', { name: 'Excel column mapping' }).click();
  await dialog
    .locator('.mc-column')
    .filter({ has: page.getByRole('textbox', { name: 'Excel column for T2 (F)' }) })
    .getByRole('button', { name: 'Remove column' })
    .click();
  await dialog.getByLabel('Effective date').fill('2026-12-12');
  await dialog.getByLabel('Effective time (WIB)').fill('08:00');
  await dialog.getByLabel('Reason').fill('Synthetic column review');
  await dialog.getByRole('button', { name: 'Review and submit' }).click();
  const review = page.getByRole('dialog', { name: 'Review JRE meter changes' });
  await expect(review).toContainText('The Excel row no longer contains: T2.');
  await submitReview(review);
  await expect(dialog).toContainText('Version 1 published.');
});

test('starts an Excel pointer drag after committing a pending letter', async ({ page }, info) => {
  await openBuiltin(page);
  const dialog = editor(page);
  await dialog.getByRole('button', { name: 'Excel column mapping' }).click();
  await dialog.getByRole('textbox', { name: 'Excel column for T1 (E)' }).fill('H');
  const handle = dialog.getByRole('button', { name: 'Reorder Column F' });
  await handle.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await handle.boundingBox();
  const point = { x: x + width / 2, y: y + height / 2 };
  const touch = info.project.name === 'mobile' ? await page.context().newCDPSession(page) : null;
  if (touch)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  else {
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
  }
  await expect(dialog.getByRole('textbox', { name: 'Excel column for T1 (H)' })).toHaveValue('H');
  await expect(handle).toHaveAttribute('aria-pressed', 'true');
  if (touch) await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  else await page.mouse.up();
  await expect(handle).not.toHaveAttribute('aria-pressed', 'true');
});

test('edits Excel letters, reviews the changed positions, and copies the published row', async ({
  page,
  context,
}, info) => {
  await openBuiltin(page);
  const dialog = editor(page);
  await dialog.getByRole('button', { name: 'Excel column mapping' }).click();
  const chips = dialog.locator('.mc-letters button');
  const letter = (name) => dialog.getByRole('textbox', { name: `Excel column for ${name}` });
  const status = dialog.locator('.mc-feedback');
  const start = dialog.getByLabel('Start column');

  await letter('T1 (E)').fill(' b ');
  await letter('T1 (E)').press('Enter');
  await expect(letter('T1 (B)')).toBeFocused();
  await expect(status).toHaveText('T1 moved to B.');
  await expect(start).toHaveValue('B');
  await expect(dialog.getByLabel('Source for C')).toHaveValue('');
  await expect(dialog.getByLabel('Source for D')).toHaveValue('');
  await expect(dialog.getByLabel('Source for E')).toHaveValue('');

  await letter('T2 (F)').fill('G');
  await letter('T2 (F)').blur();
  await expect(status).toHaveText('T2 and T3 swapped.');
  await expect(letter('T2 (G)')).toBeFocused();
  await expect(letter('T3 (F)')).toHaveValue('F');
  await letter('T2 (G)').fill('XFE');
  await letter('T2 (G)').press('Enter');
  await expect(letter('T2 (G)')).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByText('Enter a column from A to XFD.', { exact: false })).toBeVisible();
  await expect(chips.nth(5)).toHaveText('G');
  await letter('T2 (G)').press('Escape');
  await expect(letter('T2 (G)')).toHaveValue('G');
  await expect(letter('T2 (G)')).not.toHaveAttribute('aria-invalid', 'true');

  await letter('Helium Indoor (AW)').fill('AX');
  await letter('Helium Indoor (AW)').press('Enter');
  await expect(status).toHaveText('Helium Indoor and Helium Outdoor swapped.');

  await start.fill('D');
  await start.press('Enter');
  await expect(start).toHaveValue('D');
  await expect(status).toHaveText('Start column changed to D.');
  await expect(chips.first()).toHaveText('D');
  await dialog.getByRole('button', { name: 'Column I', exact: true }).click();
  await expect(letter('T2 (I)')).toBeFocused();
  if (info.project.name === 'mobile') {
    for (const control of [start, chips.first(), letter('T2 (I)')]) {
      const { width, height } = await control.boundingBox();
      expect(width).toBeGreaterThanOrEqual(44);
      expect(height).toBeGreaterThanOrEqual(44);
    }
  }

  await dialog.getByLabel('Effective date').fill('2026-12-12');
  await dialog.getByLabel('Effective time (WIB)').fill('08:00');
  await dialog.getByLabel('Reason').fill('Match the workbook columns');
  await dialog.getByRole('button', { name: 'Review and submit' }).click();
  const review = page.getByRole('dialog', { name: 'Review JRE meter changes' });
  await expect(review).toContainText('Excel D: None → T1');
  await expect(review).toContainText('Excel E: T1 → Blank');
  await expect(review).toContainText('Excel H: T4 → T3');
  await expect(review).toContainText('Excel I: Sub-meter minus main meter → T2');
  await expect(review).toContainText('Excel AZ: Helium Window → Helium Indoor');
  await submitReview(review);
  await expect(dialog).toContainText('Version 1 published.');
  const published = await page.evaluate(() => window.publishedConfig);
  expect(published.document.excel.startColumn).toBe('D');

  const [draft] = reportPeriods('JRE', '2026-12-12');
  draft.additionalReadings = [10, 20, 30, 40].map((delta) => ({
    start: '100',
    end: String(100 + delta),
  }));
  const workspace = modernWorkspace({
    version: 4,
    drafts: { JRE: draft, UNILAND: reportPeriods('UNILAND', '2026-12-12')[0] },
  });
  await page.route('**/api/auth', (route) =>
    route.fulfill({
      json: {
        available: true,
        user: {
          id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
          username: 'excel-operator',
          role: 'operator',
          mustChangePassword: false,
          canEditMeterConfig: false,
        },
      },
    }),
  );
  await page.route('**/api/time', (route) => route.fulfill({ status: 503, json: {} }));
  await page.route('**/api/drafts', (route) =>
    route.fulfill({
      json: { version: 1, workspace: route.request().postDataJSON()?.workspace ?? workspace },
    }),
  );
  await page.route('**/api/drafts?**', (route) =>
    route.fulfill({ json: { draft: null, version: 0 } }),
  );
  await page.route('**/api/users?**', (route) => {
    const factory = new URL(route.request().url()).searchParams.get('factory');
    const index = { enabled: true, catalog: 'edited-columns', heads: { JRE: 1, UNILAND: 0 } };
    const versions =
      factory === 'JRE' ? [...builtin.versions.JRE, published] : builtin.versions.UNILAND;
    return route.fulfill({
      json: factory ? { ...index, factory, versions, nextAfter: null } : index,
    });
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/app');
  await page.selectOption('#report-view', 'worksheet');
  await expect(page.locator('#report-preview')).toHaveValue(/^D: T1/);
  await page.locator('#copy-report').click();
  const clipboard = () =>
    page.evaluate(async () => (await navigator.clipboard.readText()).split('\t'));
  await expect
    .poll(async () => (await clipboard()).slice(0, 7))
    .toEqual(['10', '', '', '', '30', '20', '40']);
  expect(await clipboard()).toHaveLength(52);
});

test('validates, shows the real warning and diff, and publishes the reviewed payload', async ({
  page,
}) => {
  await open(page);
  const review = await prepareReview(page);
  await expect(review).toContainText('Are you sure you want to submit this change?');
  await expect(review).toContainText('Renamed Warehouse to Warehouse North');
  await expect(review).toContainText('08:00 WIB');
  await expect(review.locator('input[type=password]')).toBeFocused();
  await submitReview(review);
  await expect(editor(page)).toContainText('Version 1 published.');
  const calls = await page.evaluate(() => window.editorCalls);
  expect(calls.map(([name]) => name)).toEqual(['validate', 'confirm', 'publish', 'published']);
  expect(calls[2][1]).toMatchObject({
    factory: 'JRE',
    baseVersion: 0,
    effectiveFrom: '2026-12-12T08:00+07:00',
    reason: 'Replace the feeder label',
    password: true,
    candidate: {
      rows: expect.arrayContaining([
        expect.objectContaining({ id: 'JRE:r0', name: 'Warehouse North' }),
      ]),
    },
  });
  await expect(page.locator('input[type=password]')).toHaveCount(0);
});

test('preserves a draft when a conflicting publish requires reloading the head', async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => {
    window.forceConflict = true;
    const head = structuredClone(window.fixture.versions.JRE[0]);
    Object.assign(head, {
      version: 1,
      effectiveFrom: '2026-12-05T00:00+07:00',
      author: 'Test editor',
      reason: 'Updated Office',
    });
    head.document.rows[1].notes = 'Latest Office note';
    window.fixture.versions.JRE.push(head);
  });
  const review = await prepareReview(page);
  await submitReview(review);
  await expect(editor(page)).toContainText('A newer version was published.');
  const reload = editor(page).getByRole('button', { name: 'Reload latest version' });
  await expect(reload).toBeFocused();
  await reload.press('Enter');
  await expect(editor(page)).toContainText('Current version 1');
  await expect(editor(page)).toContainText('Test editor');
  await expect(card(page, 'Warehouse North')).toBeVisible();
  await expect(card(page, 'Office')).toContainText('Latest Office note');
  await expect(editor(page).getByLabel('Effective date')).toHaveValue('2026-12-12');
  await expect(editor(page).getByRole('button', { name: 'Review and submit' })).toBeFocused();
});

test('prevents non-editor access and clears drafts and password dialogs on account change', async ({
  page,
}) => {
  await page.evaluate(() => {
    window.testIdentity.canEditMeterConfig = false;
  });
  await page.getByRole('button', { name: 'Edit configuration' }).click();
  await expect(editor(page)).toHaveCount(0);
  await page.evaluate(() => {
    window.testIdentity.canEditMeterConfig = true;
  });
  await open(page);
  const review = await prepareReview(page);
  await review.locator('input[type=password]').fill('synthetic-pass');
  await page.evaluate(() => {
    window.testIdentity = { id: 'other-editor', canEditMeterConfig: true };
  });
  await expect(editor(page)).toHaveCount(0);
  await expect(review).toHaveCount(0);
  await open(page);
  await expect(card(page, 'Warehouse North')).toHaveCount(0);
  expect(await page.evaluate(() => window.editorCalls.map(([name]) => name))).toEqual([
    'validate',
    'confirm',
  ]);
});

test('uses the built-in catalog and shared validator for a live ratio warning and a real diff', async ({
  page,
}, info) => {
  await openBuiltin(page);
  const total = card(page, 'Total');
  await openMeters(total);
  await total.getByRole('button', { name: 'Edit ratio' }).click();
  await total.getByRole('radio', { name: 'Custom' }).check();
  await total.getByLabel('Multiplier').fill('-2');
  await expect(total.getByText(/Enter a multiplier/)).toBeVisible();
  await total.getByLabel('Multiplier').fill('');
  await total.getByLabel('Multiplier').pressSequentially('1000');
  await expect(
    total.getByText('A changed meter ratio affects an existing report rule.'),
  ).toBeVisible();
  await total.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(total.locator('.mc-chip')).toHaveText('x1000');
  await editor(page).getByLabel('Effective date').fill('2026-12-12');
  await editor(page).getByLabel('Effective time (WIB)').fill('08:00');
  await editor(page).getByLabel('Reason').fill('Synthetic ratio review');
  await editor(page).getByRole('button', { name: 'Review and submit' }).click();
  const review = page.getByRole('dialog', { name: 'Review JRE meter changes' });
  await expect(review).toContainText('Meter 1 ratio: Direct → x1000');
  await expect(review).toContainText('A changed meter ratio affects an existing report rule.');
  await page.screenshot({ path: join(screenshots, info.project.name, 'publish-review.png') });
  await submitReview(review);
  await expect(editor(page)).toContainText('Version 1 published.');
});

test('fits the real JRE catalog, filters by name, and expands meter rows on demand', async ({
  page,
}, info) => {
  await openBuiltin(page);
  const mobile = info.project.name === 'mobile';
  const list = editor(page).locator('.mc-equipment-list');
  const summaries = list.locator('.mc-meter-summary');
  await expect(rows(page)).toHaveCount(32);
  await expect(list.locator('.mc-meter')).toHaveCount(63);
  await expect(list.locator('.mc-meter:visible')).toHaveCount(0);
  const density = await list.evaluate((element) => {
    const viewport = element.closest('.mc-body');
    const bounds = viewport.getBoundingClientRect();
    return {
      visible: [...element.children].filter((item) => {
        const card = item.getBoundingClientRect();
        return card.top >= bounds.top && card.bottom <= bounds.bottom;
      }).length,
      overflow: viewport.scrollWidth > viewport.clientWidth,
    };
  });
  expect(density.overflow).toBe(false);
  expect(density.visible).toBeGreaterThanOrEqual(mobile ? 5 : 10);
  const indoor = card(page, 'Indoor');
  let expanded = indoor;
  if (mobile) {
    const longNames = [
      'Dehumidifier',
      'Heat Exchanger',
      'Injection Molding',
      'Cooling Tower and Water Pump Injection Molding',
    ];
    for (const name of longNames) {
      const metrics = await card(page, name).evaluate((element) => {
        const heading = element.querySelector('h4');
        const range = document.createRange();
        range.selectNodeContents(heading);
        const text = range.getBoundingClientRect();
        const title = heading.getBoundingClientRect();
        const controls = element.querySelector('.mc-card-controls').getBoundingClientRect();
        const summary = element.querySelector('.mc-summary-full');
        const touchTargets = element
          .querySelector('.mc-card-head')
          .querySelectorAll('.mc-handle, .mc-meter-summary, .mc-icon-button');
        return {
          textFits: text.right <= title.right + 1 && text.bottom <= title.bottom + 1,
          lines: range.getClientRects().length,
          summaryBelow: controls.top >= title.bottom && Math.abs(controls.left - title.left) < 1,
          summarySingleLine: getComputedStyle(summary).whiteSpace === 'nowrap',
          touchTargetsFit: [...touchTargets].every(
            ({ offsetWidth, offsetHeight }) => offsetWidth >= 44 && offsetHeight >= 44,
          ),
        };
      });
      expect(metrics, name).toMatchObject({
        textFits: true,
        summaryBelow: true,
        summarySingleLine: true,
        touchTargetsFit: true,
      });
      expect(metrics.lines, name).toBeLessThanOrEqual(2);
      if (name === longNames.at(-1)) expect(metrics.lines).toBe(2);
    }
    expanded = card(page, longNames.at(-1));
    await expanded.scrollIntoViewIfNeeded();
  }
  await page.screenshot({ path: join(screenshots, info.project.name, 'equipment-list.png') });
  await openMeters(expanded);
  await expect(expanded.locator('.mc-meter:visible')).toHaveCount(2);
  await expect(list.locator('.mc-meter-summary[aria-expanded=true]')).toHaveCount(1);
  const meter = expanded.locator('.mc-meter').first();
  expect((await meter.boundingBox()).height).toBeLessThanOrEqual(46);
  if (mobile) {
    const edit = await meter.getByRole('button', { name: 'Edit ratio' }).boundingBox();
    expect(edit.width).toBeGreaterThanOrEqual(44);
    expect(edit.height).toBeGreaterThanOrEqual(44);
    await expanded.scrollIntoViewIfNeeded();
  }
  await page.screenshot({ path: join(screenshots, info.project.name, 'equipment-expanded.png') });
  const search = editor(page).getByRole('searchbox', { name: 'Filter equipment by name' });
  await search.fill('ouTdoor');
  await expect(list.locator('.mc-card:visible h4')).toHaveText('Outdoor');
  await expect(list.getByRole('button', { name: 'Reorder Outdoor' })).toBeDisabled();
  await editor(page).getByRole('button', { name: 'Expand all' }).click();
  await expect(card(page, 'Outdoor').locator('.mc-meter:visible')).toHaveCount(3);
  await editor(page).getByRole('button', { name: 'Collapse all' }).click();
  await expect(list.locator('.mc-meter:visible')).toHaveCount(0);
  await search.fill('no match example');
  await expect(editor(page).getByText('No matching equipment.')).toBeVisible();
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(list.getByRole('button', { name: 'Reorder Outdoor' })).toBeEnabled();
  await editor(page).getByRole('button', { name: 'Expand all' }).click();
  await expect(summaries).toHaveCount(32);
  await expect(list.locator('.mc-meter:visible')).toHaveCount(63);
  await editor(page).getByRole('button', { name: 'Collapse all' }).click();
  await expect(list.locator('.mc-meter:visible')).toHaveCount(0);
  const menu = indoor.getByRole('button', { name: 'Actions for Indoor' });
  await menu.focus();
  await menu.press('Enter');
  const rename = indoor.getByRole('button', { name: 'Rename Indoor' });
  await expect(rename).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(rename).toBeFocused();
  await rename.press('Escape');
  await expect(menu).toBeFocused();
  await expect(rename).toBeHidden();
});
