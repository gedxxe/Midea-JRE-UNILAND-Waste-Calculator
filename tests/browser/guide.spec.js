import { test, expect, modernWorkspace } from './fixtures.js';
import { exampleDraft } from '../../examples.js';

const user = {
  id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
  username: 'guide-test',
  role: 'operator',
  mustChangePassword: false,
};
async function setup(page, identity = user) {
  const state = { user: identity, writes: 0, lazy: [], errors: [] };
  page.on('pageerror', (error) => state.errors.push(error.message));
  page.on('request', (r) => {
    if (/\/(?:guide.css|guide.js|i18n\/guide.js)$/.test(r.url())) state.lazy.push(r.url());
  });
  await page.route('**/api/time', (r) =>
    r.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
  );
  await page.route('**/api/auth', (r) => {
    if (r.request().method() === 'POST' && r.request().postDataJSON().action === 'logout')
      state.user = null;
    return r.fulfill({ json: { available: true, user: state.user } });
  });
  await page.route('**/api/drafts', (r) => {
    if (r.request().method() === 'POST') state.writes++;
    return r.fulfill({
      json: {
        version: 1,
        workspace: modernWorkspace({
          version: 4,
          drafts: { JRE: exampleDraft('JRE'), UNILAND: exampleDraft('UNILAND') },
        }),
      },
    });
  });
  await page.route('**/api/reports', (r) => {
    state.writes++;
    return r.fulfill({ json: {} });
  });
  await page.goto('/');
  if (identity && !identity.mustChangePassword)
    await expect(page.locator('#save-status')).toHaveText('All changes saved to your account.');
  return state;
}
const open = async (page) => {
  await page.locator('#open-guide').click();
  await expect(page.locator('#guide-dialog')).toBeVisible();
};
const close = async (page) => {
  await page.keyboard.press('Escape');
  await expect(page.locator('#guide-dialog')).toBeHidden();
};
const STEPS = [
  'Plant',
  'Dates',
  'Table',
  'Import',
  'Raw',
  'Utilities',
  'NextDay',
  'Check',
  'Report',
  'Save',
  'Pages',
];

// Geometry of the current step, measured with the guide's own target list.
const geometry = (page) =>
  page.evaluate(async () => {
    const { GUIDE_STEPS, guideTargets } = await import('/ui/guide.js');
    const dialog = document.querySelector('#guide-dialog');
    const step = GUIDE_STEPS.find((s) => s.id === dialog.dataset.step);
    const elements = guideTargets(step);
    const rects = elements.map((el) => el.getBoundingClientRect());
    const box = (r) => ({ top: r.top, left: r.left, right: r.right, bottom: r.bottom });
    const bar = document.querySelector('.shell-tabs');
    const inBar = elements.some((el) => bar.contains(el));
    return {
      step: step.id,
      target: rects.length
        ? {
            top: Math.min(...rects.map((r) => r.top)),
            left: Math.min(...rects.map((r) => r.left)),
            right: Math.max(...rects.map((r) => r.right)),
            bottom: Math.max(...rects.map((r) => r.bottom)),
          }
        : null,
      spot: box(dialog.querySelector('.guide-spot').getBoundingClientRect()),
      card: box(dialog.querySelector('.guide-card').getBoundingClientRect()),
      upper:
        getComputedStyle(bar).position === 'sticky' && !inBar
          ? bar.getBoundingClientRect().bottom
          : 0,
      layout: dialog.dataset.layout,
      width: innerWidth,
      height: innerHeight,
    };
  });

// The ring surrounds the visible part of the real control, the control is not hidden under
// the sticky tab bar or the bottom sheet, and the card stays on screen beside the control.
async function expectSpotlight(page) {
  await expect
    .poll(async () => {
      const g = await geometry(page);
      if (!g.target) return 'no target';
      const t = g.target;
      // The ring is kept 2 px inside the screen edges.
      const clip = (v, max) => Math.max(2, Math.min(v, max - 2));
      const problems = [];
      if (g.spot.left > clip(t.left, g.width) + 1 || g.spot.top > clip(t.top, g.height) + 1)
        problems.push('ring starts inside the control');
      if (g.spot.right < clip(t.right, g.width) - 3 || g.spot.bottom < clip(t.bottom, g.height) - 3)
        problems.push('ring ends inside the control');
      if (t.top < g.upper - 1) problems.push('control under the tab bar');
      if (g.card.left < 0 || g.card.top < 0 || g.card.right > g.width + 1)
        problems.push('card off screen');
      if (g.card.bottom > g.height + 1) problems.push('card below the screen');
      // A bottom (or, near the end of the page, top) sheet leaves the rest of the screen.
      const room =
        g.layout === 'sheet'
          ? Math.max(g.card.top - g.upper, g.height - g.card.bottom)
          : g.height - g.upper;
      const overlap =
        t.left < g.card.right &&
        t.right > g.card.left &&
        t.top < g.card.bottom &&
        t.bottom > g.card.top;
      // Only a control taller than the free screen may run behind the card.
      if (overlap && t.bottom - t.top < room - 40) problems.push('card covers the control');
      return problems.length ? `${g.step}: ${problems.join(', ')} ${JSON.stringify(g)}` : 'ok';
    })
    .toBe('ok');
}

test('guide spotlights the real controls step by step without edits or writes', async ({
  page,
}, info) => {
  const state = await setup(page);
  expect(state.lazy).toHaveLength(0);
  await expect(page.locator('#guide-invitation')).toBeVisible();
  const before = await page.locator('#report-preview').inputValue();
  const readings = await page
    .locator('.meter-input')
    .evaluateAll((els) => els.map((el) => el.value));
  const storage = await page.evaluate(
    (id) => sessionStorage.getItem('midea_energy_draft_v4_' + id),
    user.id,
  );
  await open(page);
  await expect(page.locator('#guide-title')).toBeFocused();
  await expect(page.locator('#guide-back')).toBeDisabled();
  await page.keyboard.press('Control+s');
  await page.keyboard.press('Control+Enter');
  for (let i = 0; i < STEPS.length; i++) {
    await expect(page.locator('#guide-dialog')).toHaveAttribute('data-step', STEPS[i]);
    await expect(page.locator('#guide-dialog')).toHaveAttribute('data-target', 'shown');
    await expect(page.locator('.guide-progress')).toHaveText(`${i + 1} of ${STEPS.length}`);
    await expect(page.locator('.guide-points li')).not.toHaveCount(0);
    await expect(page.locator('.guide-missing')).toBeHidden();
    await expectSpotlight(page);
    expect(
      await page.locator('.guide-card').evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    if (process.env.GUIDE_VISUAL_AUDIT)
      await page.screenshot({ path: info.outputPath(`guide-${i + 1}-${STEPS[i]}.png`) });
    if (i === 1) {
      await page.locator('#guide-back').click();
      await expect(page.locator('#guide-dialog')).toHaveAttribute('data-step', 'Plant');
      await page.keyboard.press('ArrowRight');
      await expect(page.locator('#guide-dialog')).toHaveAttribute('data-step', 'Dates');
      await page.keyboard.press('ArrowLeft');
      await expect(page.locator('#guide-dialog')).toHaveAttribute('data-step', 'Plant');
      await page.locator('#guide-next').click();
    }
    await expect(page.locator('#guide-title')).toBeFocused();
    await page.locator('#guide-next').click();
  }
  await expect(page.locator('#guide-dialog')).toBeHidden();
  await expect(page.locator('#open-guide')).toBeFocused();
  await expect(page.locator('#guide-invitation')).toBeHidden();
  expect(await page.locator('#report-preview').inputValue()).toBe(before);
  expect(
    await page.locator('.meter-input').evaluateAll((els) => els.map((el) => el.value)),
  ).toEqual(readings);
  expect(
    await page.evaluate((id) => sessionStorage.getItem('midea_energy_draft_v4_' + id), user.id),
  ).toBe(storage);
  expect(state.writes).toBe(0);
  expect(state.lazy).toHaveLength(3);
  expect(state.errors).toEqual([]);
});

test('closing the guide returns to the content that was in view', async ({ page }) => {
  const state = await setup(page);
  await page.locator('#dismiss-guide').click();
  await page.evaluate(() => scrollTo(0, 900));
  // Let late layout (fonts, panel effects) and scroll anchoring settle before measuring.
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        let last = -1;
        const check = () =>
          scrollY === last ? resolve() : ((last = scrollY), setTimeout(check, 300));
        check();
      }),
  );
  const mark = () =>
    page.evaluate(() => {
      window.guideAnchor = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
      return [scrollY, window.guideAnchor.getBoundingClientRect().top];
    });
  const [y, top] = await mark();
  // A programmatic click opens the guide without scrolling to the tab bar first.
  await page.locator('#open-guide').evaluate((button) => button.click());
  await expect(page.locator('#guide-dialog')).toBeVisible();
  await expectSpotlight(page);
  for (const step of ['Dates', 'Table', 'Import']) {
    await page.locator('#guide-next').click();
    await expect(page.locator('#guide-dialog')).toHaveAttribute('data-step', step);
    await expectSpotlight(page);
  }
  expect(await page.evaluate(() => scrollY)).not.toBe(y);
  await close(page);
  await expect
    .poll(() => page.evaluate(() => window.guideAnchor.getBoundingClientRect().top))
    .toBeCloseTo(top, 0);
  expect(state.errors).toEqual([]);
});

test('every step points at a visible control for both factories in all reading modes', async ({
  page,
}) => {
  const state = await setup(page);
  const texts = await page.evaluate(async () => {
    const { GUIDE_STEPS } = await import('/ui/guide.js');
    const { guideMessages } = await import('/i18n/guide.js');
    return GUIDE_STEPS.map((s) => [
      guideMessages[`guide${s.id}Title`],
      guideMessages[`guide${s.id}Points`],
    ]);
  });
  expect(texts).toHaveLength(STEPS.length);
  for (const [title, points] of texts) {
    for (const entry of [title, points]) {
      expect(entry).toHaveLength(3);
      for (const text of entry) expect(text.trim().length).toBeGreaterThan(0);
    }
    // The same bullets in every language.
    expect(new Set(points.map((text) => text.split('\n').length)).size).toBe(1);
  }
  for (const plant of ['JRE', 'UNILAND'])
    for (const mode of ['daily', 'workingHours', 'nightShift']) {
      await page.locator(`[data-plant="${plant}"]`).click();
      await page.locator('#reading-mode').selectOption(mode);
      const missing = await page.evaluate(async () => {
        const { GUIDE_STEPS, guideTargets } = await import('/ui/guide.js');
        return GUIDE_STEPS.filter((step) => !guideTargets(step).length).map((step) => step.id);
      });
      expect(missing, `${plant} ${mode}`).toEqual([]);
    }
  await open(page);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#guide-dialog')).toHaveAttribute('data-step', 'Dates');
  await expectSpotlight(page);
  expect(
    await page.evaluate(async () => {
      const { GUIDE_STEPS, guideTargets } = await import('/ui/guide.js');
      return guideTargets(GUIDE_STEPS[1]).map((el) => el.id);
    }),
  ).toContain('work-period');
  expect(
    await page.evaluate(async () => {
      const { GUIDE_STEPS, guideTargets } = await import('/ui/guide.js');
      return guideTargets(GUIDE_STEPS[1]).map((el) => el.id);
    }),
  ).not.toContain('daily-period');
  await close(page);
  expect(state.writes).toBe(0);
  expect(state.errors).toEqual([]);
});

test('dismissal is per account/browser and the guide remains available across languages and modes', async ({
  page,
}) => {
  const state = await setup(page);
  await page.locator('#dismiss-guide').click();
  await page.reload();
  await expect(page.locator('#guide-invitation')).toBeHidden();
  for (const [language, title, next] of [
    ['zh-CN', '选择工厂和记录模式', '下一步'],
    ['id', 'Pilih pabrik dan mode reading', 'Lanjut'],
    ['en', 'Choose the factory and reading mode', 'Next'],
  ]) {
    await page.locator('#language-select').selectOption(language);
    await open(page);
    await expect(page.locator('#guide-title')).toHaveText(title);
    await expect(page.locator('#guide-next')).toHaveText(next);
    await close(page);
  }
  await page.locator('[data-plant="UNILAND"]').click();
  await page.locator('#reading-mode').selectOption('nightShift');
  const before = await page.locator('#report-preview').inputValue();
  await open(page);
  await close(page);
  await expect(page.locator('#reading-mode')).toHaveValue('nightShift');
  expect(await page.locator('#report-preview').inputValue()).toBe(before);
  state.user = { ...user, id: '5a379d04-93b9-4d6d-a902-5d357bec9f7e' };
  await page.reload();
  await expect(page.locator('#guide-invitation')).toBeVisible();
  expect(state.errors).toEqual([]);
});

test('reduced motion, focus containment and short screens remain usable', async ({
  page,
}, info) => {
  await setup(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await open(page);
  await expect(page.locator('#guide-dialog')).toHaveAttribute('data-motion', 'on');
  await close(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await expect(page.locator('#guide-dialog')).toHaveAttribute('data-motion', 'off');
  await page.locator('#guide-next').click();
  expect(
    await page
      .locator('#guide-dialog')
      .evaluate((el) => el.getAnimations({ subtree: true }).length),
  ).toBe(0);
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement.closest('#guide-dialog'))).toBe(true);
  }
  await page.keyboard.press('Shift+Tab');
  expect(await page.evaluate(() => !!document.activeElement.closest('#guide-dialog'))).toBe(true);
  await page.setViewportSize({ width: 360, height: 480 });
  await page.locator('#guide-next').click();
  await expect(page.locator('#guide-dialog')).toHaveAttribute('data-layout', 'sheet');
  await expect(page.locator('#guide-title')).toBeFocused();
  for (let i = 0; i < 4; i++) {
    const nav = await page.locator('.guide-nav').boundingBox();
    expect(nav.y + nav.height).toBeLessThanOrEqual(480);
    await expectSpotlight(page);
    await page.locator('#guide-next').click();
  }
  await page.screenshot({ path: info.outputPath('guide-short-screen.png') });
  await close(page);
});

test('opening the guide from another page returns to the Daily report first', async ({ page }) => {
  const state = await setup(page);
  await page.locator('#open-history').click();
  await expect(page.locator('#history-dialog')).toBeVisible();
  await open(page);
  await expect(page.locator('#history-dialog')).toBeHidden();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.locator('#guide-dialog')).toBeVisible();
  await expect(page.locator('#guide-dialog')).toHaveAttribute('data-target', 'shown');
  await expect(page.locator('#guide-title')).toBeFocused();
  await expectSpotlight(page);
  await close(page);
  await expect(page.locator('#report-workspace')).toBeVisible();
  expect(state.writes).toBe(0);
  expect(state.errors).toEqual([]);
});

test('logout/account changes close the guide and cancel a delayed open', async ({ page }) => {
  const state = await setup(page);
  await open(page);
  state.user = null;
  await page.evaluate(() =>
    window.dispatchEvent(new StorageEvent('storage', { key: 'midea_account_changed' })),
  );
  await expect(page.locator('#guide-dialog')).toBeHidden();
  await expect(page.locator('#report-workspace')).toBeHidden();
  await expect(page.locator('#open-login')).toBeFocused();
  await page.reload();
  state.user = user;
  await page.reload();
  await expect(page.locator('#open-guide')).toBeVisible();
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route('**/guide.css', async (r) => {
    await held;
    await r.continue();
  });
  await page.locator('#open-guide').click();
  await expect(page.locator('#open-guide')).toHaveAttribute('aria-busy', 'true');
  state.user = null;
  await page.evaluate(() =>
    window.dispatchEvent(new StorageEvent('storage', { key: 'midea_account_changed' })),
  );
  await expect(page.locator('#report-workspace')).toBeHidden();
  release();
  await expect(page.locator('#guide-dialog')).toHaveCount(1);
  await expect(page.locator('#guide-dialog')).toBeHidden();
  expect(state.errors).toEqual([]);
});

test('failed lazy stylesheet can retry and blocked preference storage does not block reporting', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'midea_guide_seen_v1') throw new DOMException('Blocked', 'SecurityError');
      return original.call(this, key, value);
    };
  });
  const state = await setup(page);
  await page.route('**/guide.css', (r) => r.abort());
  await page.locator('#open-guide').click();
  await expect(page.locator('#toast')).toContainText('guide could not load');
  await expect(page.locator('#open-guide')).toBeEnabled();
  await page.unroute('**/guide.css');
  await page.locator('#start-guide').click();
  await expect(page.locator('#guide-dialog')).toBeVisible();
  await close(page);
  await expect(page.locator('#guide-invitation')).toBeHidden();
  await expect(page.locator('#report-workspace')).toBeVisible();
  expect(state.errors).toEqual([]);
});

test('signed-out and password-change-required users never load or see workspace hints', async ({
  page,
}) => {
  const state = await setup(page, null);
  await expect(page.locator('#open-guide')).toBeHidden();
  await expect(page.locator('#guide-invitation')).toBeHidden();
  expect(state.lazy).toHaveLength(0);
  state.user = { ...user, mustChangePassword: true };
  await page.reload();
  await expect(page.locator('#password-required')).toBeVisible();
  await expect(page.locator('#open-guide')).toBeHidden();
  await expect(page.locator('#guide-invitation')).toBeHidden();
  expect(state.lazy).toHaveLength(0);
});
