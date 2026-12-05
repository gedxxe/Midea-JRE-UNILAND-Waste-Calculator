import { test, expect, modernWorkspace } from './fixtures.js';
import { excelWorkspace } from '../fixtures/excel-periods.mjs';

test('every recording mode keeps light controls and raw snapshots import without losing sections', async ({
  page,
}) => {
  test.setTimeout(120000); // Six factory/mode round trips, with normal assertion deadlines.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = await setup(page);
  for (const plant of ['JRE', 'UNILAND']) {
    await page.locator(`[data-plant="${plant}"]`).click();
    for (const mode of ['daily', 'workingHours', 'nightShift']) {
      await page.locator('#reading-mode').selectOption(mode);
      await expect(page.locator('body')).not.toHaveAttribute('data-night-panel', '');
      await expect(page.locator('html')).not.toHaveAttribute('data-panel-wipe', /.+/);
      expect(
        await page
          .locator('.meter-input')
          .first()
          .evaluate((n) => getComputedStyle(n).color),
      ).not.toBe('rgb(255, 255, 255)');
      const report = await page.locator('#report-preview').inputValue();
      await page.locator('#open-raw-export').click();
      const raw = await page.locator('#raw-export-preview').inputValue();
      expect(raw).toContain('Gas readings:');
      await page.locator('#raw-export-dialog').evaluate((n) => n.close());
      const end = page.locator('.meter-input[data-side="end"]').first();
      await end.fill('999999');
      await page.locator('#water-end').fill('999999');
      await page.locator('#open-import').click();
      await page.locator('#import-side').selectOption('end');
      await page.locator('#import-text').fill(raw + '\n\nUnknown: 123');
      await page.locator('#apply-import').click();
      await expect(page.locator('#import-dialog')).toBeVisible();
      await expect(end).toHaveValue('999999');
      await page.locator('#import-text').fill(raw);
      await page.locator('#apply-import').click();
      await expect(page.locator('#import-dialog')).not.toBeVisible();
      await expect(page.locator('#report-preview')).toHaveValue(report);
      await page.locator('#open-raw-export').click();
      await expect(page.locator('#raw-export-preview')).toHaveValue(raw);
      await page.locator('#raw-export-dialog').evaluate((n) => n.close());
    }
  }
  expect(errors).toEqual([]);
});

async function setup(page, { role = 'admin', theme = true } = {}) {
  let workspace = modernWorkspace(excelWorkspace()),
    version = 1;
  const errors = [];
  let user = {
    id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
    username: 'engineering-operator-long-name',
    role,
    mustChangePassword: false,
  };
  page.on('pageerror', (e) => errors.push(e.message));
  if (!theme) await page.route('**/workspace.css', (r) => r.abort());
  await page.route('**/api/auth', (r) => {
    if (r.request().method() === 'POST' && r.request().postDataJSON().action === 'logout')
      user = null;
    return r.fulfill({ json: { available: true, user } });
  });
  await page.route('**/api/time', (r) =>
    r.fulfill({
      json: {
        unixMs: Date.UTC(2026, 9, 28, 1),
        source: 'time.cloudflare.com',
        protocol: 'NTP',
        sampleAgeMs: 0,
        uncertaintyMs: 5,
        stratum: 3,
      },
    }),
  );
  await page.route('**/api/drafts', (r) => {
    if (r.request().method() === 'POST') {
      workspace = r.request().postDataJSON().workspace;
      version++;
    }
    return r.fulfill({ json: { workspace, version, updated_at: '2026-10-28T01:00:00Z' } });
  });
  await page.goto('/app');
  await expect(page.locator('#report-workspace')).toBeVisible();
  await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  await page.locator('#dismiss-guide').click();
  return errors;
}

test('meter hover and keyboard focus highlight the whole equipment group', async ({ page }) => {
  test.setTimeout(60000); // Exercise both factories in all three modes on each viewport.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const errors = await setup(page);
  const table = page.locator('#meter-table');
  const headers = table.getByRole('columnheader');
  await expect(headers).toHaveCount(5);
  expect(await headers.evaluateAll((cells) => cells.map((cell) => cell.scope))).toEqual(
    Array(5).fill('col'),
  );
  await expect(headers.first()).toHaveCSS('position', 'sticky');

  const backgrounds = (group) =>
    group
      .getByRole('cell')
      .evaluateAll((cells) => cells.map((cell) => getComputedStyle(cell).backgroundColor));
  for (const [plant, equipment, next] of [
    ['JRE', 'Utility Area', 'Heater LPG'],
    ['UNILAND', 'Heat Exchanger', 'Energy Area'],
  ]) {
    await page.locator(`[data-plant="${plant}"]`).click();
    const groupFor = (name) =>
      table.locator('tbody').filter({ has: page.getByRole('cell', { name: new RegExp(name) }) });
    const group = groupFor(equipment);
    const neighbour = groupFor(next);
    const rows = group.getByRole('row');
    const meter1 = rows.nth(0);
    const meter2 = rows.nth(1);
    const sharedCells = meter1.locator('.equipment, .energy');
    const usage = meter2.locator('.meter-usage');
    const meter2End = meter2
      .getByRole('textbox', { name: new RegExp(`${equipment}, meter 2`) })
      .last();
    for (const mode of ['daily', 'workingHours', 'nightShift']) {
      await test.step(`${plant} ${mode}`, async () => {
        await page.locator('#reading-mode').selectOption(mode);
        await page.mouse.move(0, 0);
        const idle = await backgrounds(group);
        const neighbourIdle = await backgrounds(neighbour);
        const span = await rows.count();
        expect(span).toBeGreaterThan(1);
        expect(await sharedCells.evaluateAll((cells) => cells.map((cell) => cell.rowSpan))).toEqual(
          [span, span],
        );
        await expect(meter2End).toBeVisible();
        await expect(sharedCells.first()).toHaveCSS('transition-duration', '0.18s, 0.18s');

        await usage.hover();
        const hoveredCell = usage.locator('..');
        await expect(hoveredCell).toHaveCSS('background-color', 'rgb(234, 242, 255)');
        const highlight = await hoveredCell.evaluate(
          (cell) => getComputedStyle(cell).backgroundColor,
        );
        const highlighted = idle.map(() => highlight);
        expect(highlighted).not.toEqual(idle);
        await expect.poll(() => backgrounds(group)).toEqual(highlighted);
        await expect.poll(() => backgrounds(neighbour)).toEqual(neighbourIdle);
        await expect(meter1.locator('.ratio')).toHaveCSS('border-bottom-color', 'rgba(0, 0, 0, 0)');

        await meter1.locator('.ratio').hover();
        expect(await backgrounds(group)).toEqual(highlighted);
        await neighbour.locator('.ratio').hover();
        await expect.poll(() => backgrounds(neighbour)).toEqual(neighbourIdle.map(() => highlight));
        await expect.poll(() => backgrounds(group)).toEqual(idle);

        await page.mouse.move(0, 0);
        const firstEnd = meter1.locator('[data-side="end"]');
        await firstEnd.focus();
        await page.keyboard.press('ArrowDown');
        await expect(meter2End).toBeFocused();
        await expect.poll(() => backgrounds(group)).toEqual(highlighted);
        await expect.poll(() => backgrounds(neighbour)).toEqual(neighbourIdle);
        if (plant === 'JRE' && mode === 'daily') {
          const original = await meter2End.inputValue();
          await meter2End.fill('invalid');
          await usage.hover();
          await expect(meter2End).toHaveAttribute('aria-invalid', 'true');
          await expect(meter2End).toHaveCSS('background-color', 'rgb(255, 240, 197)');
          await expect.poll(() => backgrounds(group)).toEqual(highlighted);
          await meter2End.fill(original);
          await expect(meter2End).toHaveAttribute('aria-invalid', 'false');
        }
      });
    }
  }

  const cell = table.locator('tbody .equipment').first();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(cell).toHaveCSS('transition-duration', '0s');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page
    .locator('#application-surface')
    .evaluate((surface) => (surface.dataset.panelMotion = 'off'));
  await expect(cell).toHaveCSS('transition-duration', '0s');
  expect(errors).toEqual([]);
});

test('workspace controls fit across languages and preserve entry, period tools and report bytes', async ({
  page,
}, info) => {
  const errors = await setup(page);
  for (const plant of ['JRE', 'UNILAND']) {
    await page.locator(`[data-plant="${plant}"]`).click();
    const report = await page.locator('#report-preview').inputValue();
    for (const language of ['en', 'zh-CN', 'id']) {
      await page.locator('#language-select').selectOption(language);
      await expect(page.locator('#report-preview')).toHaveValue(report);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(1);
      for (const id of ['save-report', 'open-graphs', 'open-history', 'open-guide']) {
        const rect = await page.locator('#' + id).boundingBox();
        expect(rect.width).toBeGreaterThan(35);
        expect(rect.height).toBeGreaterThanOrEqual(30);
        expect(rect.x).toBeGreaterThanOrEqual(0);
        expect(rect.x + rect.width).toBeLessThanOrEqual(page.viewportSize().width + 1);
      }
      await page.locator('#account-session > summary').click();
      for (const id of ['open-users', 'logout']) {
        const rect = await page.locator('#' + id).boundingBox();
        expect(rect.width).toBeGreaterThan(35);
        expect(rect.height).toBeGreaterThanOrEqual(30);
        expect(rect.x).toBeGreaterThanOrEqual(0);
        expect(rect.x + rect.width).toBeLessThanOrEqual(page.viewportSize().width + 1);
      }
      await page.keyboard.press('Escape');
      await expect(page.locator('#account-session > summary')).toBeFocused();
    }
  }
  await page.locator('#language-select').selectOption('en');
  const size = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 740 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
  await expect(page.locator('#open-history')).toBeVisible();
  await page.setViewportSize(size);
  await page.locator('#combined-period > summary').click();
  await expect(page.locator('#combined-start')).toBeVisible();
  await page.locator('#combined-period > summary').click();
  await page.locator('#sync-menu > summary').click();
  await page.locator('.draft-backup-tools > summary').click();
  await expect(page.locator('#download-draft-backup')).toBeVisible();
  await page.locator('.draft-backup-tools > summary').click();
  await expect(page.locator('#draft-storage-status')).toBeVisible();
  // Close the sync popover the way a user does before reaching other header controls.
  await page.locator('#sync-menu > summary').click();
  await expect(page.locator('#sync-menu')).not.toHaveAttribute('open', '');
  const start = page.locator('.meter-input[data-row="0"][data-meter="0"][data-side="start"]');
  const end = page.locator('.meter-input[data-row="0"][data-meter="0"][data-side="end"]');
  await start.focus();
  await page.keyboard.press('Tab');
  await expect(end).toBeFocused();
  const a = await start.boundingBox(),
    b = await end.boundingBox();
  expect(Math.abs(a.y - b.y)).toBeLessThan(1);
  await page.locator('#account-session > summary').click();
  await page.locator('#change-password').click();
  await expect(page.locator('#new-password')).toBeVisible();
  await expect(page.locator('#current-password')).toBeVisible();
  await page.locator('#account-session > summary').click();
  await page.locator('#change-password').click();
  await page.locator('.page-heading').scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('workspace-blue.png') });
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#account-session > summary').click();
  await page.locator('#logout').click();
  await expect(page.locator('#report-workspace')).toBeHidden();
  await expect(page.locator('#application-surface')).toHaveAttribute('inert', '');
  expect(errors).toEqual([]);
});

test('reading and helper contrast stays readable and workspace motion honors both off controls', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = await setup(page, { role: 'operator' });
  const pairs = await page.evaluate(() => {
    const fg = (s) => getComputedStyle(document.querySelector(s)).color;
    const bg = (s) => getComputedStyle(document.querySelector(s)).backgroundColor;
    return [
      [fg('.meter-input'), bg('.meter-input')],
      [fg('.equipment-number'), 'rgb(241, 246, 255)'],
      [fg('.ratio span'), 'rgb(255, 255, 255)'],
      [fg('.meter-usage'), 'rgb(241, 246, 255)'],
      [fg('.meter-card th'), bg('.meter-card th')],
      [fg('.gas-observation label'), bg('.gas-entry')],
      [fg('#result-state'), bg('#result-state')],
      ...(() => {
        const style = getComputedStyle(document.querySelector('#save-report'));
        const base = style.backgroundColor.match(/[\d.]+/g).map(Number);
        const stops = style.backgroundImage.match(/rgba?\([^)]+\)/g) || [];
        return [
          style.backgroundColor,
          ...stops.map((color) => {
            const rgba = color.match(/[\d.]+/g).map(Number),
              alpha = rgba[3] ?? 1;
            return (
              'rgb(' +
              rgba
                .slice(0, 3)
                .map((value, i) => Math.round(value * alpha + base[i] * (1 - alpha)))
                .join(', ') +
              ')'
            );
          }),
        ].map((color) => [fg('#save-report'), color]);
      })(),
    ];
  });
  const light = (c) => {
    const parts = c
      .match(/[\d.]+/g)
      .slice(0, 3)
      .map(Number)
      .map((v) => v / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return parts[0] * 0.2126 + parts[1] * 0.7152 + parts[2] * 0.0722;
  };
  for (const [a, b] of pairs)
    expect(
      (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05),
      a + ' on ' + b,
    ).toBeGreaterThanOrEqual(4.5);
  await expect(page.locator('#report-workspace')).toHaveCSS('animation-name', 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('#application-surface').evaluate((el) => (el.dataset.panelMotion = 'off'));
  await expect(page.locator('#report-workspace')).toHaveCSS('animation-name', 'none');
  await expect(page.locator('#save-report')).toHaveCSS('transition-duration', '0s');
  await page.locator('#account-session > summary').click();
  await expect(page.locator('#open-users')).toBeHidden();
  await page.keyboard.press('Escape');
  await page.locator('#water-start').fill('-1');
  await expect(page.locator('#water-start')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#water-status')).toBeVisible();
  await expect(page.locator('#copy-report')).toBeDisabled();
  expect(errors).toEqual([]);
});

test('optional workspace style failure keeps native navigation, entry and auth gates usable', async ({
  page,
}) => {
  const errors = await setup(page, { role: 'operator', theme: false });
  for (const icon of await page.locator('#cloud-actions .panel-svg').all()) {
    const rect = await icon.boundingBox();
    expect(rect.width).toBeLessThanOrEqual(20);
    expect(rect.height).toBeLessThanOrEqual(20);
  }
  const input = page.locator('.meter-input[data-row="0"][data-meter="0"][data-side="end"]');
  await input.fill('1011');
  await expect(input).toHaveValue('1011');
  await expect(page.locator('#report-preview')).toHaveValue(/11/);
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#account-session > summary').click();
  await page.locator('#logout').click();
  await expect(page.locator('#report-workspace')).toBeHidden();
  expect(errors).toEqual([]);
});
