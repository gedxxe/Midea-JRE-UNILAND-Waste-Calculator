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

async function setup(page, { role = 'admin', theme = true, copies = false } = {}) {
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
  if (copies)
    await page.addInitScript(
      ({ workspace, owner }) => {
        for (let i = 0; i < 5; i++) {
          const copy = structuredClone(workspace);
          copy.drafts.JRE.rows[0].start[0] = String(1600 + i);
          copy.tabRecovery = {
            owner,
            version: 1,
            pending: true,
            pendingPeriods: [],
            localAt: new Date(Date.UTC(2026, 10, i + 5, 10, 45)).toISOString(),
          };
          localStorage.setItem(
            'midea_energy_draft_v4_pending_' + owner + '_layout-' + i,
            JSON.stringify(copy),
          );
        }
      },
      { workspace, owner: user.id },
    );
  if (!theme) await page.route('**/workspace.css', (r) => r.abort());
  if (copies && process.env.WORKSPACE_VISUAL_AUDIT) {
    await page.route('**/api/graphs?**', (route) => {
      const params = Object.fromEntries(new URL(route.request().url()).searchParams);
      const records = [25, 26, 27].map((day) => ({
        id: `visual-${day}`,
        date: `2026-10-${day}`,
        startDate: `2026-10-${day}`,
        readingEndDate: `2026-10-${day + 1}`,
        days: 1,
        revision: 1,
        values: { r0: day * 10, r1: day, u4: day - 10 },
      }));
      return route.fulfill({ json: { ...params, records } });
    });
    await page.route('**/api/reports?**', (route) =>
      route.fulfill({
        json: {
          reports: [
            {
              id: 'visual-period',
              plant: 'JRE',
              start_date: '2026-10-27',
              end_date: '2026-10-28',
              revision: 1,
              autosaved: true,
              complete: false,
            },
          ],
          hasMore: false,
        },
      }),
    );
    await page.route('**/api/iot-readings?**', (route) =>
      route.fulfill({
        json: {
          enabled: true,
          devices: [
            {
              device_id: 'visual-meter',
              display_name: 'Synthetic compressor station power meter',
              plant: 'JRE',
              meter_id: 'meter-1',
              meter_profile: 'fort',
              active: true,
              last_received_at: '2026-10-28T01:00:03Z',
            },
          ],
          readings: [
            {
              device_id: 'visual-meter',
              event_id: 'visual-reading',
              captured_at: '2026-10-28T01:00:00Z',
              received_at: '2026-10-28T01:00:03Z',
              event_type: 'checkpoint',
              payload: { readings: { active_energy_kwh: '123.000001' } },
            },
          ],
        },
      }),
    );
  }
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
  await expect(page.locator('#save-status')).toHaveText(
    copies
      ? 'Current readings saved. Unsynced browser copies need review.'
      : 'All changes saved to your account.',
  );
  await page.locator('#dismiss-guide').click();
  return errors;
}

for (const motion of ['no-preference', 'reduce'])
  test(`workspace menus and report metrics fit in each language with motion ${motion}`, async ({
    page,
  }, info) => {
    test.setTimeout(120000);
    await page.emulateMedia({ reducedMotion: motion });
    await setup(page, { copies: true });
    const summary = page.locator('#sync-menu > summary');
    const popup = page.locator('#sync-menu .header-popover');
    const inside = async (locator, parent) => {
      const child = await locator.boundingBox();
      const outer = await parent.boundingBox();
      expect.soft(child.x).toBeGreaterThanOrEqual(outer.x - 0.5);
      expect.soft(child.x + child.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
    };
    for (const width of info.project.name === 'mobile' ? [390, 360] : [1440, 930]) {
      await page.setViewportSize({ width, height: 840 });
      for (const language of ['en', 'zh-CN', 'id']) {
        const suffix = `${width}-${language}-${motion}`;
        const select = page.locator('#language-select');
        await select.selectOption(language);
        await page.evaluate(() => window.scrollTo(0, 0));
        expect
          .soft(
            await page
              .locator('#sync-pill-text')
              .evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
          )
          .toBe(true);
        await summary.click();
        await expect(popup).toBeVisible();
        expect
          .soft(
            await popup.evaluate((node) =>
              node
                .getAnimations()
                .some((animation) =>
                  animation.effect.getKeyframes().some((frame) => Number(frame.opacity) < 1),
                ),
            ),
          )
          .toBe(false);
        await popup.evaluate(async (node) =>
          Promise.all(node.getAnimations().map((animation) => animation.finished)),
        );
        await page.screenshot({ path: info.outputPath(`sync-${suffix}.png`) });
        const box = await popup.boundingBox();
        expect.soft(box.x).toBeGreaterThanOrEqual(0);
        expect.soft(box.x + box.width).toBeLessThanOrEqual(width);
        expect.soft(box.y + box.height).toBeLessThanOrEqual(840);
        await expect
          .soft(popup)
          .toHaveCSS('background-color', 'rgb(255, 255, 255)', { timeout: 200 });
        await expect.soft(popup).toHaveCSS('overflow-y', 'auto', { timeout: 200 });
        const copies = popup.locator('#draft-browser-recoveries button');
        await expect(copies).toHaveCount(5);
        if (language === 'en')
          await expect.soft(copies.first()).toContainText('9 Nov 2026', { timeout: 200 });
        let previous;
        for (const copy of await copies.all()) {
          await inside(copy, popup);
          const rect = await copy.boundingBox();
          if (previous)
            expect.soft(rect.y - previous.y - previous.height).toBeGreaterThanOrEqual(4);
          previous = rect;
        }
        await inside(popup.locator('#draft-storage-status'), popup);
        const backup = popup.locator('.draft-backup-tools > summary');
        await backup.click();
        await expect(popup.locator('#restore-draft-backup')).toBeVisible();
        await backup.click();
        await page.keyboard.press('Escape');
        await expect(popup).toBeHidden();
        await expect(summary).toBeFocused();
        await summary.click();
        await page.locator('#reading-mode').focus();
        await expect(popup).toBeHidden();
        await expect.soft(select).toHaveCSS('appearance', 'none', { timeout: 200 });
        expect
          .soft(await select.evaluate((node) => parseFloat(getComputedStyle(node).paddingRight)))
          .toBeGreaterThanOrEqual(24);
        const tiles = page.locator('.derived-grid > div');
        const [first, second] = await Promise.all(
          (await tiles.all()).map((tile) => tile.boundingBox()),
        );
        expect
          .soft(width <= 390 ? second.y - first.y - first.height : second.x - first.x - first.width)
          .toBeGreaterThanOrEqual(6);
        for (const tile of await tiles.all()) {
          expect
            .soft(await tile.evaluate((node) => parseFloat(getComputedStyle(node).paddingLeft)))
            .toBeGreaterThanOrEqual(10);
          await inside(tile, page.locator('.derived-grid'));
        }
        await page.locator('.derived-grid').scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath(`results-${suffix}.png`) });
        await expect
          .soft(page.locator('#check-data .result-chip'))
          .toHaveCount(2, { timeout: 200 });
        await page.locator('#check-data').click();
        await expect(page.locator('#validation-panel')).toBeVisible();
        await page.locator('#check-data').click();
        expect
          .soft(await page.evaluate(() => document.documentElement.scrollWidth))
          .toBeLessThanOrEqual(width);
        if (process.env.WORKSPACE_VISUAL_AUDIT) {
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.locator('#account-session > summary').click();
          await expect(page.locator('.account-popover')).toBeVisible();
          await page.screenshot({ path: info.outputPath(`account-${suffix}.png`) });
          await page.keyboard.press('Escape');
          for (const [name, open, dialog] of [
            ['report-import', '#open-import', '#import-dialog'],
            ['guide', '#open-guide', '#guide-dialog'],
            ['meter', '#open-iot', '#iot-dialog'],
            ['graphs', '#open-graphs', '#graphs-dialog'],
            ['historian', '#open-history', '#history-dialog'],
          ]) {
            await page.locator(open).click();
            const surface = page.locator(dialog);
            await expect(surface).toBeVisible();
            if (name === 'meter')
              await expect(surface.locator('#iot-data')).toContainText('123 kWh');
            if (name === 'historian') await expect(surface.locator('.history-row')).toHaveCount(1);
            await surface.evaluate(async (node) =>
              Promise.all(node.getAnimations().map((animation) => animation.finished)),
            );
            await page.screenshot({ path: info.outputPath(`${name}-${suffix}.png`) });
            const rect = await surface.boundingBox();
            expect.soft(rect.x).toBeGreaterThanOrEqual(-1);
            expect.soft(rect.x + rect.width).toBeLessThanOrEqual(width + 1);
            if (['meter', 'graphs', 'historian'].includes(name))
              await surface.locator('.page-back').click();
            else await page.keyboard.press('Escape');
            await expect(surface).toBeHidden();
          }
        }
      }
    }
  });

test('reopening the scrolled sync menu starts at the save status', async ({ page }) => {
  await page.setViewportSize({ width: 930, height: 600 });
  await setup(page, { copies: true });
  const summary = page.locator('#sync-menu > summary');
  const popup = page.locator('#sync-menu .header-popover');
  await summary.click();
  expect(
    await popup.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
      return node.scrollTop;
    }),
  ).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden();
  await summary.click();
  await expect.poll(() => popup.evaluate((node) => node.scrollTop)).toBe(0);
});

test('a slide into Smart Meter Reading keeps the document inside a phone viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await setup(page);
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args);
      if (this.id === 'iot-dialog') {
        animation.pause();
        animation.currentTime = 0;
        this.dataset.pausedSlide = 'true';
      }
      return animation;
    };
  });
  await page.locator('#open-iot').click();
  await expect(page.locator('#iot-dialog')).toHaveAttribute('data-paused-slide', 'true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});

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
