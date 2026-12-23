import { test, expect, modernWorkspace, openSignIn, checkpointReply } from './fixtures.js';
import { excelWorkspace } from '../fixtures/excel-periods.mjs';
import { join } from 'node:path';
import { exampleDraft } from '../../examples.js';
import { createDraft } from '../../engine.js';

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

test('signed-in workspace stays light under a dark system preference', async ({ page }, info) => {
  // This visual scenario includes both dialog views and six gas card screenshots.
  test.setTimeout(60000);
  const baseline = false;
  await page.setViewportSize(
    info.project.name === 'desktop' ? { width: 1440, height: 900 } : { width: 390, height: 844 },
  );
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const timestamp = '2026-11-01T05:00:00Z';
  const workspace = modernWorkspace(excelWorkspace());
  const user = {
    id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
    username: 'sample-operator',
    role: 'admin',
    mustChangePassword: false,
  };
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/auth', (route) => route.fulfill({ json: { available: true, user } }));
  await page.route('**/api/drafts', (route) =>
    route.fulfill({ json: { workspace, version: 1, updated_at: timestamp } }),
  );
  await page.route('**/api/time', (route) =>
    route.fulfill({
      json: {
        unixMs: Date.parse(timestamp),
        source: 'time.cloudflare.com',
        protocol: 'NTP',
        sampleAgeMs: 0,
        uncertaintyMs: 5,
        stratum: 2,
      },
    }),
  );
  await page.route('**/api/graphs?**', (route) =>
    route.fulfill({
      json: { ...Object.fromEntries(new URL(route.request().url()).searchParams), records: [] },
    }),
  );
  await page.route('**/api/iot-readings?**', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        connection: {
          gas_ready: true,
          card_management_ready: true,
          manual_refresh_enabled: true,
          telemetry_interval_seconds: 600,
          endpoint: 'https://iot.example.com/api/iot-ingest',
        },
        devices: [
          {
            device_id: 'power',
            display_name: 'Main switchboard',
            plant: 'JRE',
            meter_id: 'electricity',
            meter_profile: 'fort',
            active: true,
            last_received_at: timestamp,
            latest_reading: {
              captured_at: timestamp,
              readings: { active_energy_kwh: '10892.5', current_a_l1: '12.01' },
            },
          },
          {
            device_id: 'flow',
            display_name: 'Boiler gas supply',
            plant: 'UNILAND',
            meter_id: 'gas',
            meter_profile: 'gas-turbine',
            active: true,
            last_received_at: timestamp,
            latest_reading: {
              captured_at: timestamp,
              readings: { standard_volume_nm3: '740' },
            },
          },
        ],
        server_time: timestamp,
        readings: [],
      },
    }),
  );
  let liveReady = false;
  let trendReady = true;
  await page.route('**/api/iot-watch**', (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (route.request().method() === 'POST')
      return route.fulfill({
        json: { live_until_utc: Date.parse(timestamp) / 1000 + 45, live_interval_seconds: 2 },
      });
    if (query.has('hours')) {
      const hours = Number(query.get('hours'));
      const hour = 3600000;
      const start = Date.parse(timestamp) - hours * hour;
      let volume = 720;
      const checkpoints = [{ hour: new Date(start).toISOString(), standard_volume_nm3: '720' }];
      const consumption = Array.from({ length: hours }, (_, index) => {
        const amount = +(
          11 +
          6 * Math.sin(index / 3) +
          2 * Math.cos(index * 2) +
          (index % 3)
        ).toFixed(3);
        volume += amount;
        const missing = index % 29 === 8 || index === hours - 4;
        if (!missing) {
          checkpoints.push({
            hour: new Date(start + (index + 1) * hour).toISOString(),
            standard_volume_nm3: volume.toFixed(3),
          });
        }
        return [8, 9].includes(index % 29) || [hours - 4, hours - 3].includes(index)
          ? null
          : String(amount);
      });
      return route.fulfill({
        json: {
          hours,
          start: new Date(start).toISOString(),
          consumption_nm3: consumption,
          checkpoints,
        },
      });
    }
    if (query.has('trend')) {
      const hours = Number(query.get('trend'));
      const start = Date.parse(timestamp) - hours * 3600000;
      const interval = 300000;
      const points = Array.from({ length: hours * 12 }, (_, index) => ({
        at: new Date(start + index * interval).toISOString(),
        standard_flow_nm3h: (13 + 4 * Math.sin(index / 20) + 1.6 * Math.cos(index / 7)).toFixed(3),
      })).filter((_, index) => index % 47 < 42);
      return route.fulfill({
        json: trendReady
          ? {
              ready: true,
              interval_seconds: 300,
              start: new Date(start - 65000).toISOString(),
              end: new Date(Date.parse(timestamp) - 65000).toISOString(),
              points,
            }
          : { ready: false, interval_seconds: 300, points: [] },
      });
    }
    return route.fulfill({
      json: {
        latest: liveReady
          ? {
              captured_at: timestamp,
              received_at: timestamp,
              readings: {
                standard_volume_nm3: '741.051',
                standard_flow_nm3h: '14.625',
                actual_flow_m3h: '13.02',
                pressure_kpa: '201.5',
                temperature_c: '28.2',
              },
              alarms: [],
            }
          : null,
        live_interval_seconds: 2,
        contact_at: timestamp,
        server_time: timestamp,
      },
    });
  });
  await page.goto('/app');
  await expect(page.locator('#report-workspace')).toBeVisible();
  await page.locator('#dismiss-guide').click();
  if (!baseline)
    expect(
      await page.evaluate(async () => {
        const [font] = await document.fonts.load('400 16px Inter', '1234 Nm³/h');
        return font.status;
      }),
    ).toBe('loaded');
  await page.evaluate(() => scrollTo(0, 0));
  const screenshot = (name) => page.screenshot({ path: info.outputPath(name + '.png') });
  await screenshot('daily');
  const box = (selector) => page.locator(selector).first().boundingBox();
  if (info.project.name === 'desktop') {
    // Brand bar above a tab bar; brand, tabs and page title share the left edge and the
    // utilities and Save share the right edge.
    const [header, brand, logo, tabs, tools, save, title] = await Promise.all(
      [
        '.site-header',
        '.site-header .brand',
        '.site-header .brand img',
        '.shell-tabs',
        '.header-tools',
        '#save-report',
        '.page-heading h1',
      ].map(box),
    );
    expect(Math.abs(brand.y + brand.height / 2 - (header.y + header.height / 2))).toBeLessThan(4);
    expect(logo.height).toBeGreaterThanOrEqual(38);
    expect(Math.abs(tabs.y - (header.y + header.height))).toBeLessThan(2);
    expect(Math.abs(tools.x + tools.width - (save.x + save.width))).toBeLessThan(2);
    expect(Math.abs(brand.x - title.x)).toBeLessThan(6);
  }
  if (!baseline) {
    await page.locator('#sync-menu > summary').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#save-status')).toBeVisible();
    await screenshot('sync-details');
    await page.keyboard.press('Escape');
    await expect(page.locator('#sync-menu > summary')).toBeFocused();
    await expect(page.locator('#save-status')).toBeHidden();
  }
  await page.locator('#open-iot').click();
  await expect(page.locator('.iot-device-card')).toHaveCount(2);
  if (!baseline) {
    await expect(page.getByRole('heading', { name: 'Smart Meter Reading' })).toBeVisible();
    await expect(page.getByRole('region', { name: /Power meters/ })).toHaveCount(1);
    await expect(page.getByRole('region', { name: /Flow meters/ })).toHaveCount(1);
    await expect(page.locator('#open-iot')).toHaveAttribute('aria-current', 'page');
  }
  await screenshot('meter-fleet');
  // Smart Meter Reading is a page of the workspace, not a floating window: it sits in the
  // document flow under the tab bar and its heading holds the whole title.
  const [dialogBox, headerBox, titleBox, tabsBox] = await Promise.all(
    ['#iot-dialog', '#iot-dialog > header', '#iot-title', '.shell-tabs'].map(box),
  );
  expect(await page.locator('#iot-dialog').evaluate((el) => getComputedStyle(el).position)).toBe(
    'static',
  );
  expect(dialogBox.y).toBeGreaterThanOrEqual(tabsBox.y + tabsBox.height - 1);
  expect(titleBox.y).toBeGreaterThanOrEqual(headerBox.y);
  expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(headerBox.y + headerBox.height);
  const card = page.locator('.iot-group-flow .iot-device-card');
  const gauge = card.locator('.iot-gauge');
  await expect(card.getByRole('button', { name: 'Gas readings' })).toHaveCount(0);
  await expect(gauge).toHaveAttribute('data-state', 'unknown');
  await expect(gauge.locator('.iot-gauge-value')).toHaveText('--');
  await expect(gauge.locator('.iot-gauge-range')).toHaveText('Scale 0–50 Nm³/h');
  for (const selector of ['.iot-gauge-fill', '.iot-gauge-glow']) {
    const gap = await gauge
      .locator(selector)
      .evaluate((path) => parseFloat(getComputedStyle(path).strokeDasharray.split(',')[1]));
    expect(gap).toBeGreaterThan(100);
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
  const sweepFrames = gauge.evaluate((dial) => {
    const fill = dial.querySelector('.iot-gauge-fill');
    const offsets = new Set();
    const deadline = performance.now() + 7000;
    return new Promise((resolve) => {
      function frame(now) {
        if (dial.classList.contains('sweeping'))
          offsets.add(getComputedStyle(fill).strokeDashoffset);
        else if (offsets.size || now >= deadline) return resolve([...offsets]);
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    });
  });
  liveReady = true;
  await expect(gauge).toHaveAttribute('data-state', 'live');
  await expect(gauge.locator('.iot-gauge-value')).toHaveText('14.625');
  expect((await sweepFrames).length).toBeGreaterThan(2);
  const sheet = async (target, name) => {
    await target.evaluate((element) => {
      const dialog = element.closest('dialog');
      const height = dialog.querySelector('header').getBoundingClientRect().height;
      dialog.scrollTop +=
        element.getBoundingClientRect().top - dialog.getBoundingClientRect().top - height - 12;
    });
    const prefix = info.project.name + '-' + page.viewportSize().width + '-';
    const file = prefix + name + '.png';
    const dir = process.env.IOT_GAS_SCREENSHOT_DIR;
    await page.screenshot({ path: dir ? join(dir, file) : info.outputPath(file), scale: 'css' });
  };
  const hours = card.getByRole('group', { name: 'Hourly consumption' });
  const trend = card.getByRole('group', { name: 'Flow rate' });
  const chart = card.getByRole('img', { name: /Hourly consumption/ });
  const rate = card.getByRole('img', { name: /Flow rate/ });
  const records = card.getByRole('region', { name: 'Hourly records' });
  const assertMetricLayout = async () => {
    expect(
      await gauge.locator('.iot-gauge-value').evaluate((value) => {
        const text = document.createRange();
        text.selectNodeContents(value);
        return text.getClientRects().length;
      }),
    ).toBe(1);
    const metric = card.locator('.iot-gas-metrics');
    await expect(metric.locator('dt')).toHaveText([
      'Actual flow',
      'Pressure',
      'Temperature',
      'Standard total',
    ]);
    expect(
      await metric.evaluate((strip) =>
        [...strip.querySelectorAll('dd')].every(
          ({ firstElementChild: value, lastElementChild: unit }) => {
            const name = value.getBoundingClientRect();
            const suffix = unit.getBoundingClientRect();
            return (
              value.scrollWidth <= value.clientWidth + 1 &&
              name.right <= suffix.left &&
              Math.abs(name.bottom - suffix.bottom) < 6
            );
          },
        ),
      ),
    ).toBe(true);
  };
  await assertMetricLayout();
  for (const ranges of [hours, trend]) {
    for (const button of await ranges.getByRole('button').all()) {
      expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(
        info.project.name === 'mobile' ? 44 : 36,
      );
    }
  }
  await sheet(card, 'live');
  await expect(chart).toHaveAttribute('aria-label', /24 h.*Measured total/);
  await sheet(hours.locator('..'), 'hourly-24h');
  await hours.getByRole('button', { name: '7 d' }).click();
  await expect(chart).toHaveAttribute('aria-label', /7 d.*Measured total/);
  await expect(records.locator('tbody tr')).toHaveCount(168);
  await expect(card.getByText('168 hours · newest first')).toBeVisible();
  await sheet(hours.locator('..'), 'hourly-7d');
  await hours.getByRole('button', { name: '14 d' }).click();
  await expect(records.locator('tbody tr')).toHaveCount(336);
  await expect(card.getByText('336 hours · newest first')).toBeVisible();
  expect(
    await records.evaluate((wrap) => {
      const head = wrap.querySelector('th');
      const before = head.getBoundingClientRect();
      wrap.scrollTop = 80;
      wrap.scrollLeft = 80;
      const after = head.getBoundingClientRect();
      const result = {
        height: wrap.clientHeight,
        x: after.x - before.x,
        y: after.y - before.y,
        verticalScroll: wrap.scrollTop,
        horizontalScroll: wrap.scrollLeft,
      };
      wrap.scrollTop = wrap.scrollLeft = 0;
      return result;
    }),
  ).toEqual({
    height: 360,
    x: 0,
    y: 0,
    verticalScroll: 80,
    horizontalScroll: info.project.name === 'mobile' ? 80 : 0,
  });
  await expect(chart).toHaveAttribute('aria-label', /14 d.*Measured total/);
  expect(
    await chart.evaluate(
      (svg) => svg.parentElement.scrollWidth <= svg.parentElement.clientWidth + 1,
    ),
  ).toBe(true);
  await hours.getByRole('button', { name: '24 h' }).click();
  await expect(records.locator('tbody tr')).toHaveCount(24);
  await trend.getByRole('button', { name: '24 h' }).click();
  await expect(rate).toHaveAttribute('aria-label', /24 h.*Peak/);
  const data = await rate.locator('path.iot-gas-trend-line').getAttribute('d');
  expect(data.match(/M/g).length).toBeGreaterThan(1);
  await sheet(trend.locator('..'), 'trend-24h');
  if (info.project.name === 'mobile') {
    const hit = rate.locator('rect[fill="transparent"]');
    await hit.tap({ position: { x: 18, y: 30 } });
    await expect(rate.locator('..').locator('.iot-gas-tooltip')).toContainText(/WIB.*Nm³\/h/);
  }
  trendReady = false;
  await trend.getByRole('button', { name: '7 d' }).click();
  await expect(card.getByText('5-minute history is not set up yet')).toBeVisible();
  await expect(trend).toHaveAttribute('aria-disabled', 'true');
  await expect(trend.getByRole('button', { name: '24 h' })).toBeDisabled();
  await expect(rate).toHaveCount(0);
  await sheet(trend.locator('..'), 'trend-not-ready');
  await sheet(records.locator('..').locator('..'), 'records');
  expect(
    await page.evaluate(() => {
      const fits = (element) => element.scrollWidth <= element.clientWidth + 1;
      return [
        document.documentElement,
        ...document.querySelectorAll(
          '#iot-dialog, .iot-group-flow .iot-device-card, .iot-gas-chart',
        ),
      ].every(fits);
    }),
  ).toBe(true);
  if (info.project.name === 'desktop') {
    await page.setViewportSize({ width: 1024, height: 768 });
    await assertMetricLayout();
    await sheet(card, 'live');
    await hours.getByRole('button', { name: '7 d' }).click();
    await expect(records.locator('tbody tr')).toHaveCount(168);
    await sheet(records.locator('..').locator('..'), 'records');
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  await page.locator('#iot-add').click();
  await expect(page.locator('#iot-device-form')).toBeVisible();
  await screenshot('add-meter');
  await page.locator('[data-close-dialog="iot-dialog"]').click();
  await page.locator('#open-graphs').click();
  await expect(page.locator('#graphs-dialog')).toBeVisible();
  await screenshot('graphs');
  await page.locator('[data-close-dialog="graphs-dialog"]').click();
  await page.locator('#language-select').selectOption('zh-CN');
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.evaluate(() => scrollTo(0, 0));
  // The workspace is light only; a dark system preference must not darken it.
  const lightness = (selector, property) =>
    page
      .locator(selector)
      .first()
      .evaluate((element, name) => {
        const [r, g, b] = getComputedStyle(element)[name].match(/\d+/g).map(Number);
        return (r + g + b) / 3;
      }, property);
  expect(await lightness('body', 'backgroundColor')).toBeGreaterThan(200);
  expect(await lightness('#page-title', 'color')).toBeLessThan(90);
  await screenshot('daily-zh-dark-preference');
  await page.locator('#open-iot').click();
  if (!baseline) await expect(page.getByRole('heading', { name: '智能仪表读数' })).toBeVisible();
  await expect(page.locator('.iot-device-card')).toHaveCount(2);
  // The page is transparent over the light workspace canvas.
  expect(
    await page.locator('#iot-dialog').evaluate((el) => getComputedStyle(el).backgroundColor),
  ).toBe('rgba(0, 0, 0, 0)');
  expect(await lightness('body', 'backgroundColor')).toBeGreaterThan(200);
  expect(await lightness('.iot-reading', 'color')).toBeLessThan(160);
  await screenshot('meter-fleet-zh-dark-preference');
  await page.locator('[data-close-dialog="iot-dialog"]').click();
  await page.locator('#open-graphs').click();
  await expect(page.locator('#graphs-dialog')).toBeVisible();
  // Graphs is a page over the light canvas; its chart cards stay white.
  expect(
    await page.locator('#graphs-dialog').evaluate((el) => getComputedStyle(el).backgroundColor),
  ).toBe('rgba(0, 0, 0, 0)');
  expect(await lightness('.graph-filter-bar', 'backgroundColor')).toBeGreaterThan(200);
  await screenshot('graphs-zh-dark-preference');
  expect(errors).toEqual([]);
});

const slogans = [
  ['en', 'Tired of manual meter recording? Try Energy Record.'],
  ['zh-CN', '还在手动整理抄表记录？试试能源记录。'],
  ['id', 'Capek mencatat meter secara manual? Coba Catatan Energi.'],
];
test('the question-style welcome slogan survives language changes, sign-in navigation and reload', async ({
  page,
}, info) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/auth', (r) => r.fulfill({ json: { available: true, user: null } }));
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
  await page.goto('/');
  for (const [lang, text] of slogans) {
    await page.locator('#welcome-language').selectOption(lang);
    await expect(page.locator('.energy-slogan')).toHaveText(text);
    await page.screenshot({ path: info.outputPath('welcome-slogan-' + lang + '.png') });
  }
  await openSignIn(page);
  await page.locator('#back-welcome').click();
  await expect(page.locator('.energy-slogan')).toBeVisible();
  await expect(page.locator('.energy-slogan')).toHaveText(slogans[2][1]);
  await page.reload();
  await expect(page.locator('.energy-slogan')).toHaveText(slogans[2][1]);
  await expect(page.locator('#report-workspace')).toBeHidden();
  expect(errors).toEqual([]);
});

for (const plant of ['JRE', 'UNILAND'])
  test(
    plant +
      ' marks all tank stock increases as amber attention in every period and clears resolved states',
    async ({ page }, info) => {
      let workspace = modernWorkspace(excelWorkspace()),
        version = 1;
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      for (const [collection, phases] of [
        ['drafts', [0, 2]],
        ['workingHours', [0, 1]],
        ['nightShifts', [1, 2]],
      ]) {
        for (const draft of Object.values(workspace[collection]))
          for (const [i, entry] of draft.gas.entries.entries()) {
            const base = i === 0 ? 40 : 1000,
              step = i === 0 ? 5 : 50;
            entry.enabled = true;
            entry.start.reading = String(base + phases[0] * step);
            entry.end.reading = String(base + phases[1] * step);
            entry.refills = [];
            if (i === 3) {
              if (draft.plantKey === 'JRE') {
                entry.start.unit = 'mm';
                entry.end.unit = 'mm';
              }
              entry.start.temperature = '30';
              entry.end.temperature = '30';
            }
          }
      }
      await page.route('**/api/auth', (r) =>
        r.fulfill({
          json: {
            available: true,
            user: {
              id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
              username: 'attention-test',
              role: 'operator',
              mustChangePassword: false,
            },
          },
        }),
      );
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
      await page.locator(`[data-plant="${plant}"]`).click();
      for (const [mode, selection] of [
        ['daily', 'daily'],
        ['workingHours', 'after'],
        ['nightShift', 'night'],
      ]) {
        await page.locator('#reading-mode').selectOption(mode);
        await page.locator('#report-periods').selectOption(selection);
        for (const id of ['LPG', 'O2', 'N2', 'R32']) {
          const gas = page.locator(`[data-gas="${id}"]`);
          await expect(gas).toHaveAttribute('data-state', 'attention');
          if (id !== 'LPG') {
            const mark = gas.locator('legend svg[data-gas-mark]');
            await expect(mark).toHaveAttribute('data-gas-mark', id);
            await expect(mark.locator('text')).toHaveText({ N2: 'N₂', O2: 'O₂', R32: 'R32' }[id]);
            await expect(mark).toHaveAttribute('aria-hidden', 'true');
          }
          await expect(gas.locator('.gas-status')).toHaveAttribute('data-notice', 'true');
          await expect(gas.locator('.gas-total')).toContainText('+');
          await expect(gas.locator('.gas-feedback .panel-svg')).toHaveAttribute(
            'aria-hidden',
            'true',
          );
          await expect(gas.locator('[data-gas-point="end"]')).toHaveAttribute(
            'aria-invalid',
            'false',
          );
          await expect(gas.locator('.utility-note')).toBeVisible();
          await expect(gas.locator('.calculated-utility')).toBeHidden();
          const bg = await gas.locator('.gas-feedback').evaluate((el) =>
            getComputedStyle(el)
              .backgroundColor.match(/[\d.]+/g)
              .slice(0, 3)
              .map(Number),
          );
          expect(bg[0]).toBeGreaterThanOrEqual(bg[1]);
          expect(bg[1] - bg[2]).toBeGreaterThan(25);
        }
        await expect(page.locator('#copy-report')).toBeEnabled();
        const report = await page.locator('#report-preview').inputValue();
        for (const language of ['zh-CN', 'id', 'en']) {
          await page.locator('#language-select').selectOption(language);
          await expect(page.locator('#report-preview')).toHaveValue(report);
          await expect(page.locator('#copy-report .panel-svg')).toHaveCount(1);
        }
      }
      const gas = page.locator('[data-gas="N2"]');
      await gas.locator('[data-gas-point="end"]').fill('1000');
      await expect(gas).toHaveAttribute('data-state', 'normal');
      await expect(gas.locator('.gas-feedback')).toHaveAttribute('data-tone', 'none');
      await expect(gas.locator('.gas-status')).toBeEmpty();
      await gas.locator('[data-add-refill]').click();
      await gas.locator('[data-gas-point="before0"]').fill('1000');
      await gas.locator('[data-gas-point="after0"]').fill('900');
      await expect(gas).toHaveAttribute('data-state', 'error');
      await expect(gas.locator('.gas-feedback')).toHaveAttribute('data-tone', 'error');
      await expect(gas.locator('.gas-status')).toContainText('decreased during refill');
      await expect(page.locator('#copy-report')).toBeDisabled();
      await page.screenshot({ path: info.outputPath('gas-distinct-error.png') });
      expect(errors).toEqual([]);
    },
  );

// dashboard motion
{
  const owner = {
    id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
    username: 'motion-test',
    role: 'operator',
    mustChangePassword: false,
  };
  async function setup(page, { unixMs = Date.UTC(2026, 9, 29, 1, 7, 58) } = {}) {
    const state = {
      user: owner,
      workspace: modernWorkspace({
        version: 4,
        drafts: { JRE: exampleDraft('JRE'), UNILAND: exampleDraft('UNILAND') },
      }),
      version: 1,
      saves: 0,
    };
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/api/auth', (r) =>
      r.fulfill({ json: { available: true, user: state.user } }),
    );
    await page.route('**/api/time', (r) =>
      r.fulfill({
        json: {
          unixMs,
          source: 'time.cloudflare.com',
          protocol: 'NTP',
          sampleAgeMs: 0,
          uncertaintyMs: 5,
          stratum: 3,
        },
      }),
    );
    await page.route('**/api/drafts', async (r) => {
      if (r.request().method() === 'POST') {
        state.workspace = r.request().postDataJSON().workspace;
        state.version++;
      }
      if (r.request().method() === 'GET' && state.hold) await state.hold;
      return r.fulfill({ json: { workspace: state.workspace, version: state.version } });
    });
    await page.route('**/api/reports', (r) => {
      state.saves++;
      return r.fulfill({ status: 500, json: { error: 'SERVICE_UNAVAILABLE' } });
    });
    await page.goto('/');
    await expect(page.locator('#report-workspace')).toBeVisible();
    return { state, errors };
  }

  test('Save stays compact in every language during immediate server verification', async ({
    page,
  }, info) => {
    const { state, errors } = await setup(page);
    const button = page.locator('#save-report');
    for (const language of ['en', 'zh-CN', 'id']) {
      await page.locator('#language-select').selectOption(language);
      await expect(button).toHaveCSS('display', 'grid');
      const idle = await button.boundingBox();
      expect(idle.width).toBeLessThan(245);
      let release;
      state.hold = new Promise((resolve) => {
        release = resolve;
      });
      await button.click();
      await expect(button).toHaveAttribute('data-fuse-phase', 'saving');
      const armed = await button.boundingBox();
      expect(Math.abs(armed.width - idle.width)).toBeLessThan(24);
      release();
      state.hold = null;
      await expect(button).toHaveAttribute('data-fuse-phase', 'idle');
    }
    expect(state.saves).toBe(0);
    await page.screenshot({ path: info.outputPath('compact-save.png') });
    expect(errors).toEqual([]);
  });

  test('dashboard rolls digits while canonical precision, gap signs and copied report bytes stay exact', async ({
    page,
  }, info) => {
    const { errors } = await setup(page);
    const main = page.locator('#main-total');
    await main.scrollIntoViewIfNeeded();
    await expect(main.locator('..')).toHaveClass('counter-host');
    const before = await main.textContent();
    // Select via the established meter input attributes.
    const end = page.locator('input.meter-input[data-side="end"]').first();
    const value = await end.inputValue();
    await end.fill(String(Number(value) + 100));
    await expect(main).not.toHaveText(before);
    await main.scrollIntoViewIfNeeded();
    // The effect intentionally snaps offscreen updates. Wait for viewport observation,
    // not just scroll completion, before asserting a transient visible roll.
    await main.evaluate(
      (element) =>
        new Promise((resolve) => {
          const observer = new IntersectionObserver((entries) => {
            if (!entries.some((entry) => entry.isIntersecting)) return;
            observer.disconnect();
            requestAnimationFrame(resolve);
          });
          observer.observe(element);
        }),
    );
    await end.evaluate(
      (element, value) => {
        element.value = value;
        element.dispatchEvent(new Event('input', { bubbles: true }));
      },
      String(Number(value) + 101),
    );
    await expect(main.locator('..')).toHaveAttribute('data-rolling', 'true');
    await page.screenshot({ path: test.info().outputPath('counter-rolling.png') });
    const exact = await main.textContent(),
      report = await page.locator('#report-preview').inputValue();
    expect(exact).toMatch(/^\d+\.\d\d$/);
    await expect(page.locator('#derived-two')).toHaveText(/^[+-]\d+\.\d\d kWh$/);
    await expect(main.locator('..').locator('.counter-row')).toHaveAttribute('aria-hidden', 'true');
    await expect(main.locator('..')).toHaveAttribute('data-rolling', 'false', { timeout: 3500 });
    await expect(main).toHaveText(exact);
    await page.screenshot({ path: info.outputPath('dashboard-counters.png') });
    for (const language of ['zh-CN', 'id', 'en']) {
      await page.locator('#language-select').selectOption(language);
      await expect(page.locator('#report-preview')).toHaveValue(report);
    }
    await page.evaluate(() => {
      window.__copied = null;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: (text) => {
            window.__copied = text;
            return Promise.resolve();
          },
        },
      });
    });
    await page.locator('#copy-report').click();
    expect(await page.evaluate(() => window.__copied)).toBe(report);
    await page.locator('[data-plant="UNILAND"]').click();
    await expect(main.locator('..')).toHaveAttribute('data-rolling', 'false');
    await expect(page.locator('#main-unit')).toHaveText('MWh');
    await page.locator('#reading-mode').selectOption('workingHours');
    await expect(main).toHaveText('-');
    await expect(main.locator('..')).toHaveAttribute('data-rolling', 'false');
    expect(errors).toEqual([]);
  });

  test('clock digits follow WIB seconds and preserve truthful NTP status without adding time requests', async ({
    page,
  }) => {
    await page.clock.install({ time: new Date('2026-10-29T01:07:57Z') });
    await page.clock.pauseAt(new Date('2026-10-29T01:07:58Z'));
    let timeRequests = 0;
    const { errors } = await setup(page);
    // Count only later reads; animated clock ticks must never fetch their own time.
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/time') timeRequests++;
    });
    const time = page.locator('#clock-time');
    await expect(time.locator('..')).toHaveClass('counter-host');
    await expect(page.locator('#clock-status')).toHaveText('NTP synchronized');
    const baselineRequests = timeRequests;
    const before = await time.textContent();
    await page.clock.runFor(1000);
    const after = await time.textContent();
    const seconds = (s) => s.split(':').reduce((n, p) => n * 60 + Number(p), 0);
    expect((seconds(after) - seconds(before) + 86400) % 86400).toBe(1);
    await expect(time.locator('..')).toHaveAttribute('data-rolling', 'true');
    await page.clock.runFor(900);
    await expect(time.locator('..')).toHaveAttribute('data-rolling', 'false');
    await expect(page.locator('#clock-status')).toHaveText('NTP synchronized');
    await expect(page.locator('#clock-dot')).toHaveClass(/synced/);
    expect(timeRequests).toBe(baselineRequests);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.clock.runFor(1000);
    await expect(time.locator('..')).toHaveAttribute('data-rolling', 'false');
    await expect(time).toHaveCSS('opacity', '1');
    expect(errors).toEqual([]);
  });

  test('optional effects failing keep native metric text and immediate clipboard usable', async ({
    page,
  }) => {
    await page.route('**/ui/counter.js', (r) => r.abort());
    await page.route('**/ui/signin-specular.js', (r) => r.abort());
    const { errors } = await setup(page);
    const expected = await page.locator('#report-preview').inputValue();
    await expect(page.locator('#main-total')).toHaveText(/\d/);
    await expect(page.locator('#main-total')).toHaveCSS('opacity', '1');
    await page.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: (text) => {
            window.__copied = text;
            return Promise.resolve();
          },
        },
      }),
    );
    await page.locator('#copy-report').click();
    expect(await page.evaluate(() => window.__copied)).toBe(expected);
    await expect(page.locator('#clock-time')).toHaveText(/^\d\d:\d\d:\d\d$/);
    expect(errors).toEqual([]);
  });

  test('copy edge light and counters stop when covered/off and never carry values into another account', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      window.__copyDraws = 0;
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        const gl = original.call(this, type, ...args),
          canvas = this;
        if (type === 'webgl2' && gl && canvas.className === 'specular-button__light') {
          const draw = gl.drawArrays.bind(gl);
          gl.drawArrays = (...values) => {
            if (canvas.parentElement?.id === 'copy-report') window.__copyDraws++;
            return draw(...values);
          };
        }
        return gl;
      };
    });
    const { state, errors } = await setup(page);
    const main = page.locator('#main-total');
    await main.scrollIntoViewIfNeeded();
    await expect(main.locator('..')).toHaveClass('counter-host');
    const end = page.locator('input.meter-input[data-side="end"]').first();
    const initial = await end.inputValue();
    await end.evaluate(
      (element, value) => {
        element.value = value;
        element.dispatchEvent(new Event('input', { bubbles: true }));
      },
      String(Number(initial) + 1),
    );
    await expect(main.locator('..')).toHaveAttribute('data-rolling', 'true');
    const transforms = () =>
      main
        .locator('..')
        .locator('.counter-numeral')
        .evaluateAll((nodes) => nodes.map((n) => n.style.transform).join('|'));
    const frame = await transforms();
    await page.waitForTimeout(100);
    expect(await transforms()).not.toBe(frame);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(main.locator('..')).toHaveAttribute('data-rolling', 'false');
    await expect(main).toHaveCSS('opacity', '1');
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.locator('#copy-report').scrollIntoViewIfNeeded();
    await expect(page.locator('#copy-report canvas')).toHaveCount(1);
    const box = await page.locator('#copy-report').boundingBox();
    await page.mouse.move(box.x + box.width - 5, box.y + box.height / 2);
    await expect.poll(() => page.evaluate(() => window.__copyDraws)).toBeGreaterThan(0);
    await page.screenshot({ path: test.info().outputPath('copy-report-specular.png') });
    await page.locator('#report-workspace [data-open-raw-template]').click();
    await expect(page.locator('#raw-template-dialog')).toBeVisible();
    const covered = await page.evaluate(() => window.__copyDraws);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => window.__copyDraws)).toBe(covered);
    await page.keyboard.press('Escape');
    await expect(page.locator('#raw-template-dialog')).toBeHidden();
    await page.locator('#application-surface').evaluate((element) => {
      element.dataset.panelMotion = 'off';
    });
    await expect(main.locator('..')).toHaveAttribute('data-rolling', 'false');
    await expect(main).toHaveCSS('opacity', '1');
    state.user = {
      ...owner,
      id: '9d631ad7-e244-4f49-a1cf-c715a56f317e',
      username: 'second-motion-test',
    };
    state.workspace = null;
    await page.evaluate(() =>
      dispatchEvent(
        new StorageEvent('storage', { key: 'midea_account_changed', newValue: 'test' }),
      ),
    );
    await expect(page.locator('#account-name')).toHaveText('second-motion-test');
    await expect(main).toHaveText('-');
    await expect(main.locator('..')).toHaveAttribute('data-rolling', 'false');
    await expect(page.locator('#copy-report canvas')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  for (const [before, after, unixMs] of [
    ['08:07:59', '08:08:00', Date.UTC(2026, 9, 30, 1, 7, 59)],
    ['23:59:59', '00:00:00', Date.UTC(2026, 9, 30, 16, 59, 59)],
  ]) {
    test(
      'clock carry ' + before + ' keeps its baseline and rolls only the two observed glyphs',
      async ({ page }) => {
        await page.clock.install({ time: new Date(unixMs) });
        await page.clock.pauseAt(new Date(unixMs));
        const { errors } = await setup(page, { unixMs });
        const time = page.locator('#clock-time');
        await expect(time).toHaveText(before);
        await expect(time.locator('..')).toHaveAttribute('data-counter', 'clock');
        const original = await time.boundingBox();
        const sync = await page.locator('#sync-clock').boundingBox();
        await page.clock.runFor(1000);
        await expect(time).toHaveText(after);
        await expect(time.locator('..')).toHaveAttribute('data-rolling', 'true');
        for (const duration of [0, 75, 100, 150]) {
          if (duration) await page.clock.runFor(duration);
          const frame = await time.evaluate((source, before) => {
            const row = source.parentElement.querySelector('.counter-row');
            const bounds = (element) => {
              const r = element.getBoundingClientRect();
              return { x: r.x, y: r.y, width: r.width, height: r.height };
            };
            const range = document.createRange();
            const glyphs = [...row.children].map((slot, index) => {
              range.setStart(source.firstChild, index);
              range.setEnd(source.firstChild, index + 1);
              const canonical = bounds(range);
              const numerals = [...slot.querySelectorAll('.counter-numeral')];
              const texts = numerals.map((n) => n.textContent);
              const still = before[index] === source.textContent[index];
              const nearest = numerals.sort(
                (a, b) =>
                  Math.abs(a.getBoundingClientRect().y - slot.getBoundingClientRect().y) -
                  Math.abs(b.getBoundingClientRect().y - slot.getBoundingClientRect().y),
              )[0];
              const text = nearest || slot;
              range.selectNodeContents(text);
              return { canonical, rendered: bounds(range), texts, still, text: text.textContent };
            });
            return { source: bounds(source), row: bounds(row), glyphs };
          }, before);
          expect(Math.abs(frame.row.y - original.y)).toBeLessThan(0.1);
          expect(Math.abs(frame.row.height - original.height)).toBeLessThan(0.1);
          expect(Math.abs(frame.row.width - frame.source.width)).toBeLessThan(0.1);
          for (const [index, glyph] of frame.glyphs.entries()) {
            if (glyph.texts.length) expect(glyph.texts).toEqual([before[index], after[index]]);
            if (glyph.still) {
              expect(glyph.text).toBe(after[index]);
              expect(Math.abs(glyph.rendered.y - glyph.canonical.y)).toBeLessThan(0.15);
              expect(Math.abs(glyph.rendered.x - glyph.canonical.x)).toBeLessThan(0.15);
            }
          }
        }
        await page.clock.runFor(550);
        await expect(time.locator('..')).toHaveAttribute('data-rolling', 'false');
        const settled = await time.boundingBox();
        expect(Math.abs(settled.y - original.y)).toBeLessThan(0.1);
        expect(Math.abs(settled.height - original.height)).toBeLessThan(0.1);
        const settledSync = await page.locator('#sync-clock').boundingBox();
        expect(Math.abs(settledSync.y - sync.y)).toBeLessThan(0.1);
        expect(Math.abs(settledSync.height - sync.height)).toBeLessThan(0.1);
        await expect(time).toHaveCSS('opacity', '1');
        await expect(page.locator('#clock-status')).toHaveText('NTP synchronized');
        expect(errors).toEqual([]);
      },
    );
  }

  test('save and report/Excel hover never expose a white intermediate fill', async ({ page }) => {
    const { errors } = await setup(page);
    const sample = async (selector, entering) => {
      const element = page.locator(selector);
      await element.scrollIntoViewIfNeeded();
      const rect = await element.boundingBox();
      const samples = page.evaluate(
        (selector) =>
          new Promise((resolve) => {
            const element = document.querySelector(selector),
              frames = [];
            let began;
            function frame(now) {
              began ??= now;
              const c = getComputedStyle(element);
              frames.push({
                background: c.backgroundColor,
                image: c.backgroundImage,
                color: c.color,
              });
              if (now - began >= 230) resolve(frames);
              else requestAnimationFrame(frame);
            }
            requestAnimationFrame(frame);
          }),
        selector,
      );
      if (entering) await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
      else await page.mouse.move(2, 2);
      return samples;
    };
    for (const view of ['plant', 'worksheet']) {
      await page.locator('#report-view').selectOption(view);
      for (const selector of ['#save-report', '#copy-report']) {
        await page.mouse.move(2, 2);
        for (const entering of [true, false]) {
          const frames = await sample(selector, entering);
          expect(frames.length).toBeGreaterThan(3);
          expect(new Set(frames.map((f) => f.image)).size).toBe(1);
          for (const frame of frames) {
            const rgba = frame.background.match(/[\d.]+/g).map(Number);
            expect(rgba[3] ?? 1).toBe(1);
            expect(rgba[2] - rgba[0]).toBeGreaterThan(80);
            expect(frame.color).toBe('rgb(255, 255, 255)');
          }
        }
      }
    }
    await page.locator('#report-view').selectOption('plant');
    for (const selector of ['#copy-worksheet', '#open-history']) {
      for (const entering of [true, false]) {
        const frames = await sample(selector, entering);
        for (const frame of frames) expect(frame.color).not.toBe('rgb(255, 255, 255)');
      }
    }
    expect(errors).toEqual([]);
  });
}

// button effects
{
  const owner = {
    id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
    username: 'button-test',
    role: 'operator',
    mustChangePassword: false,
  };
  const cell = (page) => page.locator('.meter-input').first();
  async function setup(page, { animation = false } = {}) {
    await page.clock.install({ time: new Date('2026-10-29T00:00:00Z') });
    await page.clock.pauseAt(new Date('2026-10-29T00:00:01Z'));
    await page.emulateMedia({ reducedMotion: animation ? 'no-preference' : 'reduce' });
    const state = {
      user: owner,
      workspace: modernWorkspace({
        version: 4,
        drafts: {
          JRE: createDraft('JRE', '2026-10-26', '2026-10-27'),
          UNILAND: createDraft('UNILAND'),
        },
      }),
      version: 1,
      writes: 0,
      checks: 0,
      saves: [],
      revision: 0,
      previous: null,
      fail: false,
      hold: null,
    };
    state.workspace.drafts.JRE.rows[0].start[0] = '100';
    await page.route('**/api/auth', (r) =>
      r.fulfill({ json: { available: true, user: state.user } }),
    );
    await page.route('**/api/time', (r) =>
      r.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
    );
    await page.route('**/api/drafts', async (r) => {
      if (r.request().method() === 'POST') {
        state.workspace = r.request().postDataJSON().workspace;
        state.version++;
        state.writes++;
      }
      if (r.request().method() === 'GET') {
        state.checks++;
        if (state.hold) await state.hold;
        if (state.fail) return r.fulfill({ status: 503, json: { error: 'SERVICE_UNAVAILABLE' } });
      }
      return r.fulfill({ json: { workspace: state.workspace, version: state.version } });
    });
    await page.route('**/api/reports', async (r) => {
      const body = r.request().postDataJSON();
      state.saves.push(body);
      if (state.hold) await state.hold;
      if (state.fail) return r.fulfill({ status: 409, json: { error: 'REVISION_CONFLICT' } });
      const serialized = JSON.stringify(body.draft),
        unchanged = serialized === state.previous;
      if (!unchanged) {
        state.revision++;
        state.previous = serialized;
      }
      return checkpointReply(
        page,
        r,
        { id: '0d8ed4b6-5c2b-4f18-b91e-c051dfca530e', revision: state.revision, unchanged },
        state,
      );
    });
    await page.goto('/');
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
    state.checks = 0;
    return state;
  }

  test('partial readings autosave and repeated Save verifies without checkpoint writes', async ({
    page,
  }) => {
    const state = await setup(page);
    await cell(page).fill('123.');
    await page.clock.runFor(3100);
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
    const writes = state.writes;
    for (let i = 1; i <= 2; i++) {
      await page.locator('#save-report').click();
      await expect(page.locator('#toast')).toContainText('saved and verified');
      expect(state.checks).toBe(i);
    }
    expect(state.writes).toBe(writes);
    expect(state.saves).toHaveLength(0);
    expect(state.revision).toBe(0);
  });
  test('Save starts immediately and confirms only the server read-back', async ({ page }) => {
    const state = await setup(page);
    let release;
    state.hold = new Promise((r) => {
      release = r;
    });
    await page.locator('#save-report').click();
    await expect.poll(() => state.checks).toBe(1);
    await expect(page.locator('#save-report')).toBeDisabled();
    await expect(page.locator('#save-version-status')).toHaveText('Checking...');
    release();
    state.hold = null;
    await expect(page.locator('#toast')).toContainText('saved and verified');
    expect(state.saves).toHaveLength(0);
    expect(state.writes).toBe(0);
  });
  test('editing readings during verification keeps the edit and suppresses stale confirmation', async ({
    page,
  }) => {
    const state = await setup(page);
    let release;
    state.hold = new Promise((r) => {
      release = r;
    });
    await page.locator('#save-report').click();
    await expect.poll(() => state.checks).toBe(1);
    await cell(page).fill('150');
    release();
    state.hold = null;
    await expect(page.locator('#save-report')).toBeEnabled();
    await expect(page.locator('#save-version-status')).not.toHaveText('Save verified.');
    await page.clock.runFor(5100);
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
    expect(state.workspace.drafts.JRE.rows[0].start[0]).toBe('150');
    expect(state.saves).toHaveLength(0);
  });
  test('hidden tabs stop decoration while failed verification never reports success', async ({
    page,
  }) => {
    const state = await setup(page, { animation: true });
    let release;
    state.hold = new Promise((r) => {
      release = r;
    });
    await page.locator('#save-report').click();
    await expect.poll(() => state.checks).toBe(1);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.locator('#save-report')).toHaveAttribute('data-save-motion', 'off');
    state.fail = true;
    release();
    state.hold = null;
    await expect(page.locator('#save-report')).toBeEnabled();
    await expect(page.locator('#save-version-status')).not.toHaveText('Save verified.');
    expect(state.saves).toHaveLength(0);
  });

  test('Sign in stays native and usable without WebGL', async ({ page }) => {
    const errors = [],
      submissions = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => {
      const context = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        return type === 'webgl2' ? null : context.call(this, type, ...args);
      };
    });
    await page.route('**/api/auth', (r) => {
      if (r.request().method() === 'POST') {
        submissions.push(r.request().postDataJSON());
        return r.fulfill({ status: 401, json: { error: 'INVALID_CREDENTIALS' } });
      }
      return r.fulfill({ json: { available: true, user: null } });
    });
    await page.route('**/api/time', (r) =>
      r.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
    );
    await page.goto('/');
    await openSignIn(page);
    await expect(page.locator('#login-submit')).toHaveAttribute('type', 'submit');
    await page.locator('#login-submit').click();
    expect(submissions).toHaveLength(0);
    for (const [lang, label] of [
      ['zh-CN', '登录'],
      ['id', 'Login'],
      ['en', 'Sign in'],
    ]) {
      await page.locator('#language-select').selectOption(lang);
      await expect(page.locator('#login-submit .specular-button__label')).toHaveText(label);
    }
    await page.locator('#login-username').fill('button-test');
    await page.locator('#login-password').fill('Synthetic password only');
    await page.locator('#login-password').press('Enter');
    await expect(page.locator('#account-status')).toContainText('Username or password');
    expect(submissions).toHaveLength(1);
    await expect(page.locator('#report-workspace')).toBeHidden();
    await expect(page.locator('#login-submit')).toBeEnabled();
    await page.locator('#back-welcome').click();
    await expect(page.locator('#welcome-hero')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('Specular follows the pointer, stops settled and covered frames, and releases its canvas on leaving Sign in', async ({
    page,
  }, info) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(() => {
      window.__specularDraws = 0;
      const context = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        const gl = context.call(this, type, ...args);
        if (gl && type === 'webgl2' && this.className === 'specular-button__light') {
          const draw = gl.drawArrays.bind(gl);
          gl.drawArrays = (...values) => {
            window.__specularDraws++;
            return draw(...values);
          };
        }
        return gl;
      };
    });
    await page.route('**/api/auth', (r) => r.fulfill({ json: { available: true, user: null } }));
    await page.route('**/api/time', (r) =>
      r.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
    );
    await page.goto('/');
    await openSignIn(page);
    await expect(page.locator('#login-submit canvas')).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => window.__specularDraws)).toBeGreaterThan(0);
    await page.locator('#login-submit').hover();
    const initial = await page.evaluate(() => window.__specularDraws);
    const rect = await page.locator('#login-submit').boundingBox();
    await page.mouse.move(rect.x + rect.width - 4, rect.y + rect.height / 2);
    await expect.poll(() => page.evaluate(() => window.__specularDraws)).toBeGreaterThan(initial);
    await page.screenshot({ path: info.outputPath('specular-sign-in.png') });
    await page.mouse.move(0, 0);
    await page.waitForTimeout(2500);
    const settled = await page.evaluate(() => window.__specularDraws);
    await page.waitForTimeout(250);
    expect(await page.evaluate(() => window.__specularDraws)).toBe(settled);
    await page.locator('#login-raw-template').click();
    await expect(page.locator('#raw-template-dialog')).toBeVisible();
    const covered = await page.evaluate(() => window.__specularDraws);
    await page.mouse.move(rect.x + 5, rect.y + 5);
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => window.__specularDraws)).toBe(covered);
    await page.keyboard.press('Escape');
    await expect(page.locator('#raw-template-dialog')).toBeHidden();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const reduced = await page.evaluate(() => window.__specularDraws);
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => window.__specularDraws)).toBe(reduced);
    await page.locator('#back-welcome').click();
    await expect(page.locator('#login-submit canvas')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('a reading edit while verification waits for autosave cannot submit a different reading', async ({
    page,
  }) => {
    const state = await setup(page);
    let release;
    const hold = new Promise((resolve) => {
      release = resolve;
    });
    let blocked = false;
    await page.route('**/api/drafts', async (r) => {
      if (r.request().method() !== 'POST') return r.fallback();
      const body = r.request().postDataJSON();
      blocked = true;
      await hold;
      state.workspace = body.workspace;
      state.version++;
      return r.fulfill({ json: { workspace: state.workspace, version: state.version } });
    });
    await cell(page).fill('125');
    await page.locator('#save-report').click();
    await page.clock.runFor(4100);
    await expect.poll(() => blocked).toBe(true);
    await expect(page.locator('#save-report')).toBeDisabled();
    await cell(page).fill('126');
    release();
    await expect(page.locator('#save-report')).toBeEnabled();
    expect(state.saves).toHaveLength(0);
    await expect(page.locator('#save-version-status')).not.toHaveText('Save verified.');
    await expect(cell(page)).toHaveValue('126');
  });
}
