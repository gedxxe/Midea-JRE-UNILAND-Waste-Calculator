import { test, expect, openSignIn } from './fixtures.js';
import { LANGUAGE_KEY } from '../../i18n/index.js';

const account = {
  id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
  username: 'welcome-operator',
  role: 'operator',
  mustChangePassword: false,
};
async function setup(page, options = {}) {
  let user = options.user || null;
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/time', (route) =>
    route.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
  );
  await page.route('**/api/auth', (route) => {
    if (route.request().method() === 'POST')
      user = route.request().postDataJSON().action === 'login' ? account : null;
    return route.fulfill({ json: { available: true, user } });
  });
  return errors;
}
async function countTextFrames(page) {
  await page.addInitScript(() => {
    window.textFrames = 0;
    window.glyphRasters = 0;
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas.className === 'energy-tech-canvas') window.textFrames++;
      return clear.apply(this, args);
    };
    for (const name of ['strokeText', 'fillText']) {
      const draw = CanvasRenderingContext2D.prototype[name];
      CanvasRenderingContext2D.prototype[name] = function (...args) {
        if (this.canvas.className === 'energy-tech-sprite') window.glyphRasters++;
        return draw.apply(this, args);
      };
    }
  });
}
async function stopped(page) {
  await expect
    .poll(async () => {
      const before = await page.evaluate(() => window.textFrames);
      await page.waitForTimeout(200);
      return (await page.evaluate(() => window.textFrames)) === before;
    })
    .toBe(true);
}
async function firstGlyph(page) {
  await expect(page.locator('.energy-wordmark')).toHaveAttribute('data-tech-intro', 'complete');
  return page.locator('.energy-tech-canvas').evaluate((el) => {
    const data = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
    const occupied = Array.from({ length: el.width }, (_, x) => {
      for (let y = 0; y < el.height; y++) if (data[(y * el.width + x) * 4 + 3] > 220) return true;
      return false;
    });
    const left = occupied.indexOf(true);
    let right = left;
    while (occupied[right]) right++;
    const x = Math.floor((left + right) / 2),
      rows = [];
    for (let y = 0; y < el.height; y++) if (data[(y * el.width + x) * 4 + 3] > 220) rows.push(y);
    const rect = el.getBoundingClientRect();
    return {
      x: rect.left + (x * rect.width) / el.width,
      y: rect.top + (rows[Math.floor(rows.length / 2)] * rect.height) / el.height,
    };
  });
}
const titlePixels = (page) =>
  page.locator('.energy-tech-canvas').evaluate((el) => {
    const data = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
    let hash = 2166136261;
    for (const x of data) hash = Math.imul(hash ^ x, 16777619);
    return hash >>> 0;
  });

test('dark welcome hides the form until keyboard entry and preserves its circle transition and back action', async ({
  page,
}, info) => {
  const errors = await setup(page);
  await page.goto('/');
  await expect(page.locator('#energy-title')).toHaveText('Energy Record');
  await expect(page.locator('#welcome-hero')).toBeVisible();
  await expect(page.locator('#application-surface')).toHaveAttribute('inert', '');
  await expect(page.locator('#login-form')).toBeHidden();
  await expect(page.locator('#report-workspace')).toBeHidden();
  await expect(page.locator('.energy-brand img')).toHaveJSProperty('naturalWidth', 1448);
  await page.locator('#login-username').evaluate((el) => el.focus());
  await expect(page.locator('#login-username')).not.toBeFocused();
  for (const language of ['zh-CN', 'id', 'en']) {
    await page.locator('#welcome-language').selectOption(language);
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    await expect(page.locator('#energy-title')).toHaveText(
      { en: 'Energy Record', 'zh-CN': '能源记录', id: 'Catatan Energi' }[language],
    );
    await expect(page.locator('#login-form')).toBeHidden();
  }
  await page.screenshot({ path: info.outputPath('energy-welcome.png'), fullPage: true });
  await page.locator('#open-login').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#application-surface')).toHaveClass('welcome-revealing');
  await expect(page.locator('#application-surface')).toHaveAttribute('inert', '');
  await expect(page.locator('#welcome-hero')).toBeHidden();
  await expect(page.locator('#login-username')).toBeFocused();
  await page.fill('#login-username', 'synthetic-name');
  await page.fill('#login-password', 'Synthetic password for welcome');
  await page.locator('#back-welcome').click();
  await expect(page.locator('#open-login')).toBeFocused();
  await expect(page.locator('#login-form')).toBeHidden();
  await openSignIn(page);
  await expect(page.locator('#login-username')).toHaveValue('synthetic-name');
  await expect(page.locator('#login-password')).toHaveValue('Synthetic password for welcome');
  await page.locator('#login-submit').click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.locator('#report-workspace')).toBeVisible();
  await expect(page.locator('#welcome-hero')).toBeHidden();
  expect(errors).toEqual([]);
});

test('TechText intro follows elapsed time when animation frames are sparse', async ({ page }) => {
  await setup(page);
  await page.addInitScript(() => {
    const native = requestAnimationFrame,
      cancel = cancelAnimationFrame;
    const frames = new Map();
    let sequence = 0;
    window.requestAnimationFrame = (callback) => {
      const id = ++sequence,
        entry = { timer: 0, frame: 0 };
      entry.timer = setTimeout(() => {
        entry.frame = native((time) => {
          frames.delete(id);
          callback(time);
        });
      }, 150);
      frames.set(id, entry);
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      const entry = frames.get(id);
      if (entry) {
        clearTimeout(entry.timer);
        cancel(entry.frame);
        frames.delete(id);
      }
    };
  });
  await page.goto('/');
  await expect(page.locator('.energy-wordmark')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('.energy-wordmark')).toHaveAttribute('data-tech-intro', 'complete', {
    timeout: 3500,
  });
  expect(
    await page.locator('.energy-tech-canvas').evaluate((el) =>
      el
        .getContext('2d')
        .getImageData(0, 0, el.width, el.height)
        .data.some((v, i) => i % 4 === 3 && v > 220),
    ),
  ).toBe(true);
  await openSignIn(page);
});

test('supplied TechText shows metrics intro, a selected glyph with specks and restores solid text on exit', async ({
  page,
}, info) => {
  const errors = await setup(page);
  await countTextFrames(page);
  await page.goto('/');
  const word = page.locator('.energy-wordmark');
  await expect(word).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('.energy-welcome-frame')).toHaveCount(0);
  const point = await firstGlyph(page);
  await stopped(page);
  const baseline = await titlePixels(page);
  const rasters = await page.evaluate(() => window.glyphRasters);
  expect(rasters).toBeGreaterThan(12);
  await page.mouse.move(point.x, point.y);
  await expect(word).toHaveAttribute('data-active-letter', '0');
  await expect.poll(() => titlePixels(page)).not.toBe(baseline);
  const before = await page.evaluate(() => window.textFrames);
  await expect.poll(() => page.evaluate(() => window.textFrames)).toBeGreaterThan(before + 2);
  expect(await page.evaluate(() => window.glyphRasters)).toBe(rasters);
  await page.screenshot({ path: info.outputPath('tech-selection.png') });
  const box = await word.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 1);
  await expect(word).not.toHaveAttribute('data-active-letter');
  await stopped(page);
  expect(await titlePixels(page)).toBe(baseline);
  await page.mouse.move(2, 2);
  await stopped(page);
  expect(await titlePixels(page)).toBe(baseline);
  expect(errors).toEqual([]);
});
test('TechText click kick and mouse drag spring home while pause cancels a captured drag', async ({
  page,
}) => {
  const errors = await setup(page);
  await countTextFrames(page);
  await page.goto('/');
  const word = page.locator('.energy-wordmark');
  const point = await firstGlyph(page);
  await stopped(page);
  const baseline = await titlePixels(page);
  await page.mouse.click(point.x, point.y);
  await page.mouse.move(2, 2);
  await expect.poll(() => titlePixels(page)).not.toBe(baseline);
  await stopped(page);
  expect(await titlePixels(page)).toBe(baseline);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await expect(word).toHaveAttribute('data-dragging-letter', '0');
  await page.mouse.move(point.x + 40, point.y + 20, { steps: 5 });
  expect(await titlePixels(page)).not.toBe(baseline);
  await page.mouse.up();
  await page.mouse.move(2, 2);
  await expect(word).not.toHaveAttribute('data-dragging-letter');
  await stopped(page);
  expect(await titlePixels(page)).toBe(baseline);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 20, point.y + 10);
  await page.locator('#pause-welcome').evaluate((el) => el.click());
  await expect(word).not.toHaveAttribute('data-dragging-letter');
  await page.mouse.up();
  await stopped(page);
  expect(await titlePixels(page)).toBe(baseline);
  expect(errors).toEqual([]);
});

async function asciiScene(page) {
  const errors = await setup(page);
  await page.addInitScript(() => {
    window.asciiDraws = 0;
    const draw = WebGL2RenderingContext.prototype.drawArrays;
    WebGL2RenderingContext.prototype.drawArrays = function (...args) {
      if (this.canvas.classList.contains('energy-ascii-canvas')) window.asciiDraws++;
      return draw.apply(this, args);
    };
  });
  await page.goto('/');
  const ascii = page.locator('.energy-ascii-canvas');
  await expect(ascii).toHaveAttribute('data-ready', 'true');
  const count = () => page.evaluate(() => window.asciiDraws);
  const still = async () => {
    await page.waitForTimeout(100);
    const before = await count();
    await page.waitForTimeout(200);
    expect(await count()).toBe(before);
  };
  const active = async () => {
    const before = await count();
    await expect.poll(count).toBeGreaterThan(before + 1);
  };
  return { errors, ascii, still, active };
}

test('ASCII rendering obeys resolution, frame bounds, pause, visibility, preferences and modal suspension', async ({
  page,
}) => {
  const { errors, ascii, still, active } = await asciiScene(page);
  expect(await ascii.evaluate((el) => el.width <= 1200 && el.height <= 720)).toBe(true);
  const cadence = await page.evaluate(async () => {
    const started = performance.now(),
      before = window.asciiDraws;
    await new Promise((resolve) => setTimeout(resolve, 600));
    return { draws: window.asciiDraws - before, elapsed: performance.now() - started };
  });
  // Two draws per frame; allow two one-time resize/font paints, measured in the browser clock.
  expect(cadence.draws).toBeLessThanOrEqual(Math.ceil(cadence.elapsed / (1000 / 60 - 1)) * 2 + 4);
  await page.click('#pause-welcome');
  await still();
  await page.click('#pause-welcome');
  await active();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await still();
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await active();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await still();
  await expect(page.locator('#energy-title')).toHaveCSS('opacity', '1');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await active();
  await page.locator('[data-open-raw-template]:visible').click();
  await still();
  await page.locator('[data-close-dialog="raw-template-dialog"]').click();
  await active();
  await page.locator('#welcome-hero').evaluate((el) => {
    el.dataset.motion = 'off';
  });
  await still();
  await page.locator('#welcome-hero').evaluate((el) => {
    el.dataset.motion = 'on';
  });
  await active();
  expect(errors).toEqual([]);
});

test('ASCII lifecycle recreates Back views and stops behind login and authenticated accounts', async ({
  page,
}) => {
  const { errors, ascii, still, active } = await asciiScene(page);
  for (let i = 0; i < 2; i++) {
    await openSignIn(page);
    await still();
    await page.click('#back-welcome');
    await expect(ascii).toHaveAttribute('data-ready', 'true');
    await active();
  }
  await openSignIn(page);
  await page.fill('#login-username', account.username);
  await page.fill('#login-password', 'Synthetic password for welcome');
  await page.click('#login-submit');
  await expect(page.locator('#report-workspace')).toBeVisible();
  await still();
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#account-session > summary').click();
  await page.click('#logout');
  await expect(page.locator('#open-login')).toBeFocused();
  await expect(ascii).toHaveAttribute('data-ready', 'true');
  await active();
  await expect(page.locator('.meter-input').first()).toHaveValue('');
  expect(errors).toEqual([]);
});

for (const failure of ['module', 'canvas', 'webgl'])
  test(`${failure} failure retains the HTML title and functional sign-in`, async ({ page }) => {
    const errors = await setup(page);
    if (failure === 'module')
      await page.route('**/ui/welcome-tech.js', (route) => route.abort('failed'));
    else if (failure === 'webgl')
      await page.addInitScript(() => {
        const get = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (type, ...args) {
          return type === 'webgl2' ? null : get.call(this, type, ...args);
        };
      });
    else
      await page.addInitScript(() => {
        HTMLCanvasElement.prototype.getContext = () => {
          throw new Error('Synthetic unavailable canvas');
        };
      });
    await page.goto('/');
    if (failure === 'webgl') {
      await expect(page.locator('.energy-wordmark')).toHaveAttribute('data-ready', 'true');
      await expect(page.locator('.energy-ascii-canvas')).toHaveCSS('opacity', '0');
    } else await expect(page.locator('#energy-title')).toHaveCSS('opacity', '1');
    await expect(page.locator('#login-form')).toBeHidden();
    await openSignIn(page);
    await page.fill('#login-username', account.username);
    await page.fill('#login-password', 'Synthetic password for welcome');
    await page.click('#login-submit');
    await expect(page.locator('#report-workspace')).toBeVisible();
    expect(errors).toEqual([]);
  });

test('reduced motion and interrupted circle reveals leave a usable form without horizontal overflow', async ({
  page,
}) => {
  const errors = await setup(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  for (const size of [
    { width: 320, height: 568 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(size);
    for (const language of ['en', 'zh-CN', 'id']) {
      await page.selectOption('#welcome-language', language);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await openSignIn(page);
      await expect(page.locator('#application-surface')).not.toHaveClass('welcome-revealing');
      await expect(page.locator('#login-username')).toBeFocused();
      await page.click('#back-welcome');
    }
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => {
    const button = document.getElementById('open-login');
    button.click();
    button.click();
  });
  await expect(page.locator('#application-surface')).toHaveClass('welcome-revealing');
  await page.setViewportSize({ width: 720, height: 500 });
  await expect(page.locator('#login-username')).toBeFocused();
  await expect(page.locator('#application-surface')).not.toHaveClass('welcome-revealing');
  await page.click('#back-welcome');
  await expect(page.locator('#open-login')).toBeFocused();
  await page.evaluate(() => document.getElementById('open-login').click());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('#login-username')).toBeFocused();
  expect(errors).toEqual([]);
});

test('required password gates bypass the welcome while an existing session opens its requested route', async ({
  page,
}) => {
  const errors = await setup(page, { user: { ...account, mustChangePassword: true } });
  await page.goto('/app/monitoring');
  await expect(page.locator('#password-required')).toBeVisible();
  await expect(page.locator('#welcome-hero')).toBeHidden();
  await expect(page.locator('#back-welcome')).toBeHidden();
  await expect(page.locator('#report-workspace')).toBeHidden();
  await expect(page.locator('#current-password')).toBeFocused();
  await expect(page).toHaveURL(/\/$/);
  expect(errors).toEqual([]);
});

test('HTML motion-off leaves visible controls and offscreen text does not keep drawing', async ({
  page,
}) => {
  const errors = await setup(page);
  await countTextFrames(page);
  await page.goto('/');
  await expect(page.locator('.energy-wordmark')).toHaveAttribute('data-ready', 'true');
  expect(await page.evaluate(() => window.textFrames)).toBeGreaterThan(2);
  await page.setViewportSize({ width: 900, height: 180 });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect
    .poll(() =>
      page.locator('.energy-wordmark').evaluate((el) => el.getBoundingClientRect().bottom),
    )
    .toBeLessThan(0);
  await stopped(page);
  await page.locator('.energy-wordmark').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1800);
  await stopped(page);
  await page.locator('#welcome-hero').evaluate((el) => {
    el.dataset.motion = 'off';
  });
  await stopped(page);
  await expect(page.locator('.energy-topline')).toHaveCSS('opacity', '1');
  await expect(page.locator('.energy-bottomline')).toHaveCSS('opacity', '1');
  await expect(page.locator('#pause-welcome')).toBeHidden();
  await openSignIn(page);
  await expect(page.locator('#application-surface')).not.toHaveClass('welcome-revealing');
  expect(errors).toEqual([]);
});

test('pausing before decoration finishes loading keeps the complete title visible', async ({
  page,
}) => {
  await setup(page);
  let release;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  await page.route('**/ui/welcome-tech.js', async (route) => {
    await hold;
    await route.continue();
  });
  await page.goto('/');
  await page.click('#pause-welcome');
  release();
  await expect(page.locator('.energy-wordmark')).toHaveAttribute('data-ready', 'true');
  expect(
    await page.locator('.energy-tech-canvas').evaluate((el) => {
      const data = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
      return data.some((value, index) => index % 4 === 3 && value > 220);
    }),
  ).toBe(true);
  await expect(page.locator('#pause-welcome')).toHaveAttribute('aria-pressed', 'true');
  await openSignIn(page);
});

test('ASCII remains a single controller when both text and magnet modules fail', async ({
  page,
}) => {
  const errors = await setup(page);
  await page.addInitScript(() => {
    window.asciiContexts = 0;
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      if (type === 'webgl2' && this.classList.contains('energy-ascii-canvas'))
        window.asciiContexts++;
      return get.call(this, type, ...args);
    };
  });
  await page.route('**/ui/welcome-tech.js', (route) => route.abort('failed'));
  await page.route('**/ui/welcome-magnet.js', (route) => route.abort('failed'));
  await page.goto('/');
  await expect(page.locator('.energy-ascii-canvas')).toHaveAttribute('data-ready', 'true');
  await page.selectOption('#welcome-language', 'zh-CN');
  await page.click('#pause-welcome');
  await page.click('#pause-welcome');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.asciiContexts)).toBe(1);
  await expect(page.locator('#energy-title')).toHaveCSS('opacity', '1');
  await openSignIn(page);
  expect(errors).toEqual([]);
});

// welcome motion
{
  const account = {
    id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
    username: 'motion-operator',
    role: 'operator',
    mustChangePassword: false,
  };
  async function setup(page) {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/api/time', (r) =>
      r.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
    );
    await page.route('**/api/auth', (r) => r.fulfill({ json: { available: true, user: null } }));
    return errors;
  }
  test('Back contracts the same circle, keeps both surfaces inert and preserves form values', async ({
    page,
  }, info) => {
    const errors = await setup(page);
    await page.goto('/');
    await page.locator('#open-login').evaluate((el) => el.click());
    const forward = await page.locator('#application-surface').evaluate((el) =>
      el
        .getAnimations()[0]
        .effect.getKeyframes()
        .map((k) => k.clipPath),
    );
    await expect(page.locator('#login-username')).toBeFocused();
    await page.fill('#login-username', 'synthetic-name');
    await page.fill('#login-password', 'Synthetic test password');
    await page.locator('#back-welcome').evaluate((el) => el.click());
    const surface = page.locator('#application-surface');
    const reverse = await surface.evaluate((el) =>
      el
        .getAnimations()[0]
        .effect.getKeyframes()
        .map((k) => k.clipPath),
    );
    expect(reverse).toEqual([...forward].reverse());
    await expect(surface).toHaveAttribute('inert', '');
    await expect(page.locator('#welcome-hero')).toHaveAttribute('inert', '');
    await expect(page.locator('#report-workspace')).toBeHidden();
    await page.screenshot({ path: info.outputPath('reverse-circle.png') });
    await expect(page.locator('#open-login')).toBeFocused();
    await expect(surface).toBeHidden();
    await expect(page.locator('#welcome-hero')).not.toHaveAttribute('inert', '');
    await openSignIn(page);
    await expect(page.locator('#login-username')).toHaveValue('synthetic-name');
    await expect(page.locator('#login-password')).toHaveValue('Synthetic test password');
    expect(errors).toEqual([]);
  });
  for (const interruption of ['resize', 'reduced', 'hidden', 'motion-off'])
    test('reverse reveal settles safely after ' + interruption, async ({ page }) => {
      const errors = await setup(page);
      await page.goto('/');
      await openSignIn(page);
      await page.locator('#back-welcome').evaluate((el) => el.click());
      await expect(page.locator('#application-surface')).toHaveClass('welcome-revealing');
      if (interruption === 'resize') await page.setViewportSize({ width: 720, height: 500 });
      else if (interruption === 'reduced') await page.emulateMedia({ reducedMotion: 'reduce' });
      else if (interruption === 'hidden')
        await page.evaluate(() => {
          Object.defineProperty(document, 'hidden', { configurable: true, value: true });
          document.dispatchEvent(new Event('visibilitychange'));
        });
      else
        await page.locator('#welcome-hero').evaluate((el) => {
          el.dataset.motion = 'off';
        });
      await expect(page.locator('body')).toHaveAttribute('data-welcome', 'hero');
      await expect(page.locator('#application-surface')).toBeHidden();
      await expect(page.locator('#application-surface')).not.toHaveClass('welcome-revealing');
      await expect(page.locator('#welcome-hero')).not.toHaveAttribute('inert', '');
      if (interruption === 'hidden')
        await page.evaluate(() => {
          delete document.hidden;
          document.dispatchEvent(new Event('visibilitychange'));
        });
      else await expect(page.locator('#open-login')).toBeFocused();
      await openSignIn(page);
      await expect(page.locator('#login-username')).toBeFocused();
      expect(errors).toEqual([]);
    });
  test('a real session update supersedes an in-flight reverse reveal', async ({ page }) => {
    const errors = await setup(page);
    let release;
    await page.route('**/api/auth', async (r) => {
      if (r.request().method() === 'GET')
        return r.fulfill({ json: { available: true, user: null } });
      await new Promise((resolve) => {
        release = resolve;
      });
      return r.fulfill({ json: { available: true, user: account } });
    });
    await page.goto('/app');
    await openSignIn(page);
    await page.fill('#login-username', account.username);
    await page.fill('#login-password', 'Synthetic test password');
    await page.click('#login-submit');
    await expect(page.locator('#signin-transition')).toBeVisible();
    await page.locator('#back-welcome').evaluate((el) => el.click());
    await expect(page.locator('#application-surface')).toHaveAttribute('inert', '');
    release();
    await expect(page.locator('#report-workspace')).toBeVisible();
    await expect(page.locator('#welcome-hero')).toBeHidden();
    await expect(page.locator('#application-surface')).not.toHaveAttribute('inert', '');
    await expect(page.locator('#application-surface')).not.toHaveClass('welcome-revealing');
    await expect(page).toHaveURL(/\/app$/);
    await page.waitForTimeout(900);
    await expect(page.locator('#welcome-hero')).toBeHidden();
    await expect(page.locator('#back-welcome')).toBeHidden();
    expect(errors).toEqual([]);
  });
  test('ASCII cursor scrambling changes rendered pixels and settles without an autonomous-clock difference', async ({
    page,
  }) => {
    const errors = await setup(page);
    await page.addInitScript(() => {
      const proto = WebGL2RenderingContext.prototype,
        names = new WeakMap();
      const locate = proto.getUniformLocation,
        scalar = proto.uniform1f,
        draw = proto.drawArrays;
      proto.getUniformLocation = function (program, name) {
        const location = locate.call(this, program, name);
        if (location) names.set(location, name);
        return location;
      };
      proto.uniform1f = function (location, value) {
        const name = names.get(location);
        if (['uTime', 'uGlyphTime', 'uFrame'].includes(name)) value = 0;
        if (name === 'uIntro') value = 1;
        return scalar.call(this, location, value);
      };
      window.captureAscii = false;
      proto.drawArrays = function (...args) {
        const result = draw.apply(this, args);
        if (
          window.captureAscii &&
          this.canvas.classList.contains('energy-ascii-canvas') &&
          !this.getParameter(this.FRAMEBUFFER_BINDING)
        ) {
          const pixels = new Uint8Array(this.canvas.width * this.canvas.height * 4);
          this.readPixels(
            0,
            0,
            this.canvas.width,
            this.canvas.height,
            this.RGBA,
            this.UNSIGNED_BYTE,
            pixels,
          );
          let hash = 2166136261,
            bright = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            hash = Math.imul(hash ^ pixels[i], 16777619);
            hash = Math.imul(hash ^ pixels[i + 1], 16777619);
            if (pixels[i + 2] > 80) bright++;
          }
          window.asciiSample = { hash: hash >>> 0, bright };
          window.captureAscii = false;
        }
        return result;
      };
    });
    await page.goto('/');
    await expect(page.locator('.energy-ascii-canvas')).toHaveAttribute('data-ready', 'true');
    await expect(page.locator('.energy-ascii-canvas')).toHaveCSS('opacity', '1');
    async function sample() {
      await page.evaluate(() => {
        window.captureAscii = true;
      });
      await expect.poll(() => page.evaluate(() => window.captureAscii)).toBe(false);
      return page.evaluate(() => window.asciiSample);
    }
    const baseline = await sample();
    expect(baseline.bright).toBeGreaterThan(100);
    expect((await sample()).hash).toBe(baseline.hash);
    const box = await page.locator('#welcome-hero').boundingBox();
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.2);
    await expect.poll(async () => (await sample()).hash).not.toBe(baseline.hash);
    await page.mouse.move(-1, -1);
    await expect.poll(async () => (await sample()).hash).toBe(baseline.hash);
    expect(errors).toEqual([]);
  });
}

test.describe('welcome startup', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/time', (r) =>
      r.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
    );
    await page.route('**/api/auth', (r) => r.fulfill({ json: { available: true, user: null } }));
  });

  for (const [language, title] of [
    ['en', 'Energy Record'],
    ['zh-CN', '能源记录'],
    ['id', 'Catatan Energi'],
  ]) {
    test(`first-paint title is blank until its animation is ready in ${language}`, async ({
      page,
    }) => {
      await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
        key: LANGUAGE_KEY,
        value: language,
      });
      let startApp, startTitle;
      const appHeld = new Promise((resolve) => {
        startApp = resolve;
      });
      const titleHeld = new Promise((resolve) => {
        startTitle = resolve;
      });
      await page.route('**/app.js', async (r) => {
        await appHeld;
        await r.continue();
      });
      await page.route('**/ui/welcome-tech.js', async (r) => {
        await titleHeld;
        await r.continue();
      });
      try {
        await page.goto('/', { waitUntil: 'commit' });
        await expect(page.locator('#energy-title')).toHaveCSS('opacity', '0');
        await expect(page.locator('.energy-tech-canvas')).toHaveCSS('opacity', '0');
        startApp();
        await expect(page.locator('#energy-title')).toHaveText(title);
        await expect(page.locator('#energy-title')).toHaveCSS('opacity', '0');
        await expect(page.locator('.energy-tech-canvas')).toHaveCSS('opacity', '0');
        // The title stays semantic for assistive technology even while visually blank.
        await expect(page.getByRole('heading', { name: title, exact: true })).toHaveCount(1);
        startTitle();
        await expect(page.locator('.energy-wordmark')).toHaveAttribute('data-ready', 'true');
        await expect(page.locator('.energy-wordmark')).toHaveAttribute(
          'data-tech-intro',
          'complete',
        );
        await expect(page.locator('.energy-tech-canvas')).toHaveCSS('opacity', '1');
        await expect(page.locator('#energy-title')).toHaveCSS('opacity', '0');
      } finally {
        startApp();
        startTitle();
      }
    });
  }

  test('Back button is already laid out in the first circle frame without moving the form afterward', async ({
    page,
  }) => {
    await page.goto('/');
    const before = await page.locator('#open-login').evaluate((el) => {
      el.click();
      const surface = document.querySelector('#application-surface');
      surface.getAnimations()[0].pause();
      const rect = (selector) => {
        const b = document.querySelector(selector).getBoundingClientRect();
        return { x: b.x, y: b.y, width: b.width, height: b.height };
      };
      return {
        back: rect('#back-welcome'),
        card: rect('.account-card'),
        field: rect('#login-username'),
        inert: surface.inert,
      };
    });
    expect(before.inert).toBe(true);
    expect(before.back.width).toBeGreaterThan(100);
    expect(before.back.height).toBeGreaterThanOrEqual(40);
    await expect(page.locator('#back-welcome svg')).toHaveCount(1);
    await page.locator('#application-surface').evaluate((el) => el.getAnimations()[0].finish());
    await expect(page.locator('#login-username')).toBeFocused();
    const after = await page.evaluate(() => {
      const rect = (selector) => {
        const b = document.querySelector(selector).getBoundingClientRect();
        return { x: b.x, y: b.y, width: b.width, height: b.height };
      };
      return {
        back: rect('#back-welcome'),
        card: rect('.account-card'),
        field: rect('#login-username'),
      };
    });
    for (const name of ['back', 'card', 'field'])
      for (const key of ['x', 'y', 'width', 'height'])
        expect(after[name][key]).toBeCloseTo(before[name][key], 1);
    await page.getByRole('button', { name: 'Back to welcome', exact: true }).click();
    await expect(page.locator('#open-login')).toBeFocused();
  });

  test('a delayed background cannot hold the title animation or sign-in hostage', async ({
    page,
  }) => {
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    await page.route('**/ui/welcome-ascii.js', async (r) => {
      await held;
      await r.continue();
    });
    try {
      await page.goto('/');
      await expect(page.locator('.energy-wordmark')).toHaveAttribute('data-tech-intro', 'complete');
      await openSignIn(page);
      release();
      await expect(page.locator('#report-workspace')).toBeHidden();
      await expect(page.locator('#login-username')).toBeFocused();
    } finally {
      release();
    }
  });

  test('a stalled title falls back once and a late response cannot restart the intro', async ({
    page,
  }) => {
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    await page.route('**/ui/welcome-tech.js', async (r) => {
      await held;
      await r.continue();
    });
    try {
      await page.goto('/');
      await expect(page.locator('#energy-title')).toHaveCSS('opacity', '0');
      await expect(page.locator('.energy-wordmark')).toHaveAttribute('data-title-fallback', 'true');
      await expect(page.locator('#energy-title')).toHaveCSS('opacity', '1');
      const arrived = page.waitForResponse((r) => r.url().endsWith('/ui/welcome-tech.js'));
      release();
      await arrived;
      await openSignIn(page);
      await page.locator('#back-welcome').click();
      await expect(page.locator('#open-login')).toBeFocused();
      await expect(page.locator('#energy-title')).toHaveCSS('opacity', '1');
      await expect(page.locator('.energy-wordmark')).not.toHaveAttribute('data-ready');
      await expect(page.locator('#report-workspace')).toBeHidden();
    } finally {
      release();
    }
  });

  test('without JavaScript a plain title remains available', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    try {
      const page = await context.newPage();
      await page.goto(baseURL);
      await expect(page.locator('.energy-title-noscript')).toBeVisible();
      await expect(page.locator('.energy-title-noscript')).toHaveText('Energy Record');
      await expect(page.locator('#report-workspace')).toBeHidden();
    } finally {
      await context.close();
    }
  });

  test('late effect imports cannot reopen welcome or disturb an authenticated workspace', async ({
    page,
  }) => {
    const user = {
      id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
      username: 'startup-operator',
      role: 'operator',
      mustChangePassword: false,
    };
    let signedIn = false,
      release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    await page.route('**/api/auth', (r) => {
      if (r.request().method() === 'POST') signedIn = r.request().postDataJSON().action === 'login';
      return r.fulfill({ json: { available: true, user: signedIn ? user : null } });
    });
    for (const name of ['welcome-tech', 'welcome-ascii'])
      await page.route('**/ui/' + name + '.js', async (r) => {
        await held;
        await r.continue();
      });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await page.goto('/app');
      await openSignIn(page);
      await page.fill('#login-username', user.username);
      await page.fill('#login-password', 'Synthetic startup password');
      await page.click('#login-submit');
      await expect(page.locator('#report-workspace')).toBeVisible();
      release();
      await page.evaluate(() =>
        Promise.all([import('/ui/welcome-tech.js'), import('/ui/welcome-ascii.js')]).then(
          () => true,
        ),
      );
      await expect(page.locator('body')).toHaveAttribute('data-welcome', 'workspace');
      await expect(page.locator('#welcome-hero')).toBeHidden();
      await expect(page.locator('#back-welcome')).toBeHidden();
      await expect(page.locator('.energy-wordmark')).not.toHaveAttribute('data-ready');
      await expect(page.locator('.energy-ascii-canvas')).not.toHaveAttribute('data-ready');
      await expect(page.locator('#login-password')).toHaveValue('');
      page.once('dialog', (d) => d.accept());
      await page.locator('#account-session > summary').click();
      await page.click('#logout');
      await expect(page.locator('#report-workspace')).toBeHidden();
      await expect(page.locator('#welcome-hero')).toBeVisible();
      await expect(page.locator('#back-welcome')).toBeHidden();
      expect(errors).toEqual([]);
    } finally {
      release();
    }
  });
});

test.describe('signin effects', () => {
  const account = {
    id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
    username: 'test-operator',
    role: 'operator',
    mustChangePassword: false,
  };
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/time', (route) =>
      route.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
    );
  });

  test('a right-hand glass form and greeting adapt to narrow screens in three languages', async ({
    page,
  }, info) => {
    await page.addInitScript(() => {
      Math.random = () => 0;
    });
    await page.route('**/api/auth', (route) =>
      route.fulfill({ json: { available: true, user: null } }),
    );
    await page.goto('/');
    await openSignIn(page);
    await expect(page.locator('#energy-title')).toBeHidden();
    await expect(page.locator('.welcome-copy, #logo-intro, #welcome-title')).toHaveCount(0);
    await expect(page.locator('.release-footer')).toBeHidden();
    for (const size of [
      { width: 1440, height: 900 },
      { width: 320, height: 568 },
      { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(size);
      for (const lang of ['en', 'zh-CN', 'id']) {
        await page.selectOption('#language-select', lang);
        const box = await page.locator('.account-card').boundingBox();
        const greeting = await page.locator('#signin-greeting').boundingBox();
        if (size.width > 900 || (size.width >= 720 && size.height <= 520))
          expect(box.x).toBeGreaterThan(greeting.x + greeting.width);
        else {
          expect(box.y).toBeGreaterThan(greeting.y + greeting.height);
          expect(Math.abs(box.x + box.width / 2 - size.width / 2)).toBeLessThanOrEqual(2);
        }
        await expect(page.locator('#signin-greeting-label')).toHaveAccessibleName(/👋/);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await page.locator('#login-username').focus();
        await page.keyboard.press('Tab');
        await expect(page.locator('#login-password')).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(page.locator('#login-submit')).toBeFocused();
        await expect(page.locator('#login-submit')).toBeInViewport();
        await expect(page.locator('#login-raw-template')).toBeVisible();
      }
      await page.selectOption('#language-select', 'en');
      await expect
        .poll(() =>
          page
            .locator('#signin-greeting')
            .evaluate((el) => el.getAnimations({ subtree: true }).length),
        )
        .toBe(0);
      await page.screenshot({
        path: info.outputPath('login-' + size.width + '.png'),
        fullPage: true,
      });
    }
  });

  test('blocked greeting storage, unavailable segmentation and a failed font leave readable native sign-in', async ({
    page,
  }) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route('**/api/auth', (route) =>
      route.fulfill({ json: { available: true, user: null } }),
    );
    await page.route('**/asset/fonts/**', (route) => route.abort());
    await page.addInitScript(() => {
      const read = Storage.prototype.getItem,
        write = Storage.prototype.setItem;
      Storage.prototype.getItem = function (key) {
        if (key === 'midea_signin_greeting') throw new Error('blocked');
        return read.call(this, key);
      };
      Storage.prototype.setItem = function (key, value) {
        if (key === 'midea_signin_greeting') throw new Error('blocked');
        return write.call(this, key, value);
      };
      Intl.Segmenter = undefined;
      Math.random = () => 0;
    });
    await page.goto('/');
    await openSignIn(page);
    await expect(page.locator('#signin-greeting-label')).toHaveAccessibleName(
      /ENGINEERS CAN’T BE TIRED/,
    );
    await expect(page.locator('.signin-greeting-line').nth(1)).toHaveText(
      /ENGINEERS CAN’T BE TIRED/,
    );
    await expect(page.locator('.signin-reveal-character')).toHaveCount(0);
    await page.fill('#login-username', 'test-operator');
    await page.keyboard.press('Tab');
    await expect(page.locator('#login-password')).toBeFocused();
    await expect(page.locator('#login-submit')).toBeEnabled();
    expect(errors).toEqual([]);
  });

  test('greetings stay stable while typing and navigating, change on refresh, and stop motion immediately', async ({
    page,
  }) => {
    await page.route('**/api/auth', (route) =>
      route.fulfill({ json: { available: true, user: null } }),
    );
    await page.addInitScript(() => {
      Math.random = () => 0;
    });
    await page.goto('/');
    await openSignIn(page);
    const greeting = page.locator('#signin-greeting');
    await expect(greeting).toHaveAttribute('data-greeting', 'signinGreeting01');
    await expect(page.locator('#signin-greeting-label')).toHaveAccessibleName(
      /ENGINEERS CAN’T BE TIRED, RIGHT\? 😂/,
    );
    expect(
      await greeting.evaluate((el) => el.getAnimations({ subtree: true }).length),
    ).toBeGreaterThan(0);
    await page.fill('#login-username', 'test-operator');
    await page.selectOption('#language-select', 'id');
    await expect(greeting).toHaveAttribute('data-greeting', 'signinGreeting01');
    await expect(page.locator('#signin-greeting-label')).toHaveAccessibleName(
      /ENGINEER NGGAK BOLEH CAPEK/,
    );
    await expect(page.locator('#login-username')).toHaveValue('test-operator');
    await page.locator('#welcome-hero').evaluate((el) => (el.dataset.motion = 'off'));
    await expect
      .poll(() => greeting.evaluate((el) => el.getAnimations({ subtree: true }).length))
      .toBe(0);
    const glyph = greeting.locator('.signin-reveal-character').first();
    await expect(glyph).toHaveCSS('transform', 'none');
    await page.click('#back-welcome');
    await expect(greeting).toBeHidden();
    await openSignIn(page);
    await expect(greeting).toHaveAttribute('data-greeting', 'signinGreeting01');
    await page.reload();
    await openSignIn(page);
    await expect(greeting).toHaveAttribute('data-greeting', 'signinGreeting02');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect
      .poll(() => greeting.evaluate((el) => el.getAnimations({ subtree: true }).length))
      .toBe(0);
    await expect(page.locator('#login-username')).toBeFocused();
  });

  test('lattice follows a pending request, clears on failure and fades into the authenticated workspace', async ({
    page,
  }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    let respond,
      calls = 0;
    await page.route('**/api/auth', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true, user: null } });
      calls++;
      const response = await new Promise((resolve) => {
        respond = resolve;
      });
      await route.fulfill(response);
    });
    await page.goto('/');
    await openSignIn(page);
    await page.fill('#login-username', account.username);
    await page.fill('#login-password', 'Synthetic test password');
    await page.click('#login-submit');
    await expect(page.locator('#signin-transition')).toBeVisible();
    await expect(page.locator('.lattice-loader')).toHaveAttribute('data-status', 'working');
    await expect(page.locator('#report-workspace')).toBeHidden();
    await expect(page.locator('#login-submit')).toBeDisabled();
    await page.waitForTimeout(300);
    expect(calls).toBe(1);
    respond({ status: 401, json: { error: 'INVALID_CREDENTIALS' } });
    await expect(page.locator('#signin-transition')).toBeHidden();
    await expect(page.locator('#account-status')).not.toBeEmpty();
    await expect(page.locator('#report-workspace')).toBeHidden();
    await expect(page.locator('#login-submit')).toBeEnabled();
    await page.click('#login-submit');
    await expect(page.locator('#signin-transition')).toBeVisible();
    respond({ json: { available: true, user: account } });
    await expect(page.locator('#report-workspace')).toBeVisible();
    await expect(page.locator('#signin-greeting')).toBeHidden();
    await expect(page.locator('#signin-transition')).toBeHidden();
    await expect(page).toHaveURL(/\/app$/);
    await expect(page.locator('#login-password')).toHaveValue('');
    expect(calls).toBe(2);
    expect(errors).toEqual([]);
  });

  test('required password and reduced motion never wait for decorative completion', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    let user = null;
    await page.route('**/api/auth', (route) => {
      if (route.request().method() === 'POST') {
        const action = route.request().postDataJSON().action;
        user = { ...account, mustChangePassword: action === 'login' };
      }
      return route.fulfill({ json: { available: true, user } });
    });
    await page.goto('/');
    await openSignIn(page);
    await page.fill('#login-username', account.username);
    await page.fill('#login-password', 'Synthetic test password');
    await page.click('#login-submit');
    await expect(page.locator('#password-required')).toBeVisible();
    await expect(page.locator('#report-workspace')).toBeHidden();
    await expect(page.locator('#signin-transition')).toBeHidden();
    await expect(page.locator('#current-password')).toBeFocused();
    await expect(page.locator('#back-welcome')).toBeHidden();
    await expect(page.locator('#signin-greeting')).toBeHidden();
  });

  test('lost WebGL context leaves a dark static fallback, and Back creates a fresh background', async ({
    page,
  }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/api/auth', (route) =>
      route.fulfill({ json: { available: true, user: null } }),
    );
    await page.goto('/');
    const canvas = page.locator('.energy-ascii-canvas');
    await expect(canvas).toHaveAttribute('data-ready', 'true');
    await canvas.evaluate((el) =>
      el.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext(),
    );
    await expect(canvas).not.toHaveAttribute('data-ready');
    await expect(canvas).toHaveCSS('opacity', '0');
    await expect(page.locator('#energy-title')).toBeVisible();
    await openSignIn(page);
    await page.click('#back-welcome');
    await expect(canvas).toHaveAttribute('data-ready', 'true');
    await expect(canvas).toHaveCSS('opacity', '1');
    expect(errors).toEqual([]);
  });

  test('Back during a pending sign-in clears decoration and a failed response leaves native controls usable', async ({
    page,
  }) => {
    let release;
    await page.route('**/api/auth', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true, user: null } });
      await new Promise((resolve) => {
        release = resolve;
      });
      await route.fulfill({ status: 401, json: { error: 'INVALID_CREDENTIALS' } });
    });
    await page.goto('/');
    await openSignIn(page);
    await page.fill('#login-username', account.username);
    await page.fill('#login-password', 'Synthetic test password');
    await page.click('#login-submit');
    await expect(page.locator('#signin-transition')).toBeVisible();
    await page.click('#back-welcome');
    await expect(page.locator('#signin-transition')).toBeHidden();
    await expect(page.locator('#welcome-hero')).toBeVisible();
    release();
    await openSignIn(page);
    await expect(page.locator('#account-status')).not.toBeEmpty();
    await expect(page.locator('#login-submit')).toBeEnabled();
    await expect(page.locator('#report-workspace')).toBeHidden();
  });

  test('missing loader markup cannot prevent native authentication', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        const overlay = document.getElementById('signin-transition');
        if (overlay) {
          overlay.remove();
          observer.disconnect();
        }
      });
      observer.observe(document, { childList: true, subtree: true });
    });
    let user = null;
    await page.route('**/api/auth', (route) => {
      if (route.request().method() === 'POST') user = account;
      return route.fulfill({ json: { available: true, user } });
    });
    await page.goto('/');
    await openSignIn(page);
    await expect(page.locator('#signin-transition')).toHaveCount(0);
    await page.fill('#login-username', account.username);
    await page.fill('#login-password', 'Synthetic test password');
    await page.click('#login-submit');
    await expect(page.locator('#report-workspace')).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test.describe('glass surface', () => {
  const account = {
    id: 'b89c2b90-bbee-4a90-bd68-a0e9fc761352',
    username: 'glass-operator',
    role: 'operator',
    mustChangePassword: false,
  };
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/time', (r) =>
      r.fulfill({ status: 503, json: { error: 'TIME_UNAVAILABLE' } }),
    );
    await page.route('**/api/auth', (r) =>
      r.fulfill({
        json: { available: true, user: r.request().method() === 'POST' ? account : null },
      }),
    );
  });

  test('glass template has icon-only close, reversible native motion and bounded resource lifetime', async ({
    page,
  }, info) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => {
      window.glassUrls = new Set();
      window.cspViolations = [];
      document.addEventListener('securitypolicyviolation', (e) =>
        window.cspViolations.push(e.violatedDirective),
      );
      const create = URL.createObjectURL,
        revoke = URL.revokeObjectURL;
      URL.createObjectURL = function (blob) {
        const url = create.call(this, blob);
        if (blob.type === 'image/svg+xml') window.glassUrls.add(url);
        return url;
      };
      URL.revokeObjectURL = function (url) {
        window.glassUrls.delete(url);
        return revoke.call(this, url);
      };
    });
    await page.goto('/');
    await page.selectOption('#welcome-language', 'zh-CN');
    await expect(page.locator('#energy-title')).toHaveText('能源记录');
    expect(
      await page
        .locator('.energy-language')
        .evaluate((el) => getComputedStyle(el, '::after').right),
    ).toBe('18px');
    const opener = page.locator('#welcome-hero [data-open-raw-template]');
    const dialog = page.locator('#raw-template-dialog');
    const close = dialog.locator('[data-close-dialog]');
    await opener.click();
    await expect(dialog).toHaveAttribute('data-glass', 'svg');
    await expect(dialog).not.toHaveAttribute('data-motion', 'opening');
    await expect(close).toHaveAccessibleName('关闭');
    expect((await close.textContent()).trim()).toBe('');
    await expect(close.locator('svg')).toHaveCount(1);
    await page.screenshot({ path: info.outputPath('template-glass-dark.png') });
    await page.locator('#download-raw-template').scrollIntoViewIfNeeded();
    await expect(page.locator('#download-raw-template')).toBeInViewport();
    await close.scrollIntoViewIfNeeded();
    // Snapshot within the click task verifies the native dialog remains modal during exit.
    expect(
      await close.evaluate((el) => {
        el.click();
        const d = el.closest('dialog');
        return { open: d.open, inert: d.inert, motion: d.dataset.motion };
      }),
    ).toEqual({ open: true, inert: true, motion: 'closing' });
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.glassUrls.size)).toBe(0);
    await opener.click();
    // A stale close event must not cancel a freshly opened dialog or its glass effect.
    await page.evaluate(() => {
      document.getElementById('raw-template-dialog').close();
      document.querySelector('#welcome-hero [data-open-raw-template]').click();
    });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveClass(/energy-glass/);
    await expect(dialog).toHaveAttribute('data-glass', 'svg');
    await page.keyboard.press('Escape');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
    await openSignIn(page);
    await expect(page.locator('.account-card')).toHaveAttribute('data-glass', 'svg');
    expect(
      await page
        .locator('.language-control')
        .evaluate((el) => getComputedStyle(el, '::after').right),
    ).toBe('18px');
    await page.locator('#login-raw-template').click();
    await expect(dialog).toHaveAttribute('data-glass', 'svg');
    await page.screenshot({ path: info.outputPath('template-glass-light.png') });
    await close.click();
    await expect(dialog).toBeHidden();
    await page.locator('#back-welcome').click();
    await expect(page.locator('#open-login')).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.glassUrls.size)).toBe(0);
    expect(await page.evaluate(() => window.cspViolations)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('missing optional glass keeps native templates and sign-in usable', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/ui/glass-surface.js', (r) => r.abort('failed'));
    await page.goto('/');
    await page.locator('#welcome-hero [data-open-raw-template]').click();
    const dialog = page.locator('#raw-template-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveClass(/energy-glass/);
    await expect(dialog.locator('svg.glass-filter-defs')).toHaveCount(0);
    await expect(page.locator('#raw-template-preview')).toHaveValue(/DD\/MM\/YYYY/);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await openSignIn(page);
    await expect(page.locator('.account-card')).toHaveClass(/energy-glass/);
    await page.fill('#login-username', account.username);
    await page.fill('#login-password', 'Synthetic test password');
    await page.click('#login-submit');
    await expect(page.locator('#report-workspace')).toBeVisible();
    await expect(page.locator('.account-card')).not.toHaveClass(/energy-glass/);
    expect(errors).toEqual([]);
  });

  test('short-screen template keeps its frame and actions visible while native scrolling chains', async ({
    page,
  }, info) => {
    await page.setViewportSize(
      info.project.name === 'mobile' ? { width: 390, height: 600 } : { width: 1280, height: 540 },
    );
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await page.locator('#welcome-hero [data-open-raw-template]').click();
    const dialog = page.locator('#raw-template-dialog');
    const body = dialog.locator('.raw-template-body');
    const preview = page.locator('#raw-template-preview');
    const heading = dialog.locator('.dialog-heading');
    const actions = dialog.locator('.raw-export-actions');
    await expect(dialog).toBeVisible();
    await expect(heading).toBeInViewport();
    await expect(page.locator('#copy-raw-template')).toBeInViewport();
    await expect(page.locator('#download-raw-template')).toBeInViewport();
    const frame = { heading: await heading.boundingBox(), actions: await actions.boundingBox() };
    const position = await body.evaluate((el) => {
      const p = el.querySelector('textarea');
      el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 40);
      p.scrollTop = 0;
      return el.scrollTop;
    });
    const p = await preview.boundingBox(),
      b = await body.boundingBox();
    await page.mouse.move(
      p.x + p.width / 2,
      (Math.max(p.y, b.y) + Math.min(p.y + p.height, b.y + b.height)) / 2,
    );
    await page.mouse.wheel(0, 300);
    await expect.poll(() => preview.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await page.mouse.wheel(500, 0);
    await expect.poll(() => preview.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    await preview.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await page.mouse.wheel(0, 600);
    await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(position);
    expect(await heading.boundingBox()).toEqual(frame.heading);
    expect(await actions.boundingBox()).toEqual(frame.actions);
    const bounds = await dialog.boundingBox(),
      viewport = page.viewportSize();
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
});
