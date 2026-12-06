import { test, expect } from './fixtures.js';

const editor = {
  id: '25f00cef-87a7-4366-a915-40febce0c8fe',
  username: 'power-engineer',
  role: 'admin',
  mustChangePassword: false,
  canEditMeterConfig: true,
};

test.beforeEach(async ({ page }) => {
  await page.route('**/api/auth', (route) =>
    route.fulfill({ json: { available: true, user: editor } }),
  );
  await page.route('**/api/time', (route) => route.fulfill({ status: 503, json: {} }));
  await page.route('**/api/reports**', (route) => route.fulfill({ json: { reports: [] } }));
  await page.goto('/');
  await expect(page.locator('#report-workspace')).toBeVisible();
  await page.evaluate(async () => {
    const { confirmMeterConfigChange } = await import('/ui/step-up-confirm.js');
    const opener = document.createElement('button');
    opener.textContent = 'Review meter changes';
    opener.type = 'button';
    const result = document.createElement('output');
    result.id = 'meter-config-test-result';
    opener.addEventListener('click', async () => {
      result.textContent = '';
      const confirmation = await confirmMeterConfigChange({
        title: 'Review JRE meter configuration',
        summaryLines: [
          'JRE, 12 December 2026 at 08:00 WIB',
          document.documentElement.lang === 'en'
            ? 'Main Total meter ratio: Direct (×1)'
            : '<img src=x onerror=alert(1)>',
        ],
        warning: 'This version applies to periods starting at the effective time.',
      });
      result.textContent =
        confirmation === null
          ? 'cancelled'
          : confirmation.password === 'test-only'
            ? 'submitted'
            : 'unexpected';
    });
    document.querySelector('#report-workspace').prepend(opener, result);
  });
});

test('localizes the warning and supports a complete keyboard-only confirmation', async ({
  page,
}, testInfo) => {
  const opener = page.getByRole('button', { name: 'Review meter changes' });
  const dialog = page.getByRole('dialog', { name: 'Review JRE meter configuration' });
  const password = dialog.locator('input[type=password]');
  const result = page.locator('#meter-config-test-result');
  for (const [language, warning, question, submitText, cancelText] of [
    ['zh-CN', '警告', '确定要提交此更改吗？', '提交更改', '取消'],
    ['id', 'Peringatan', 'Anda yakin ingin mengirim perubahan ini?', 'Kirim perubahan', 'Batal'],
    ['en', 'Warning', 'Are you sure you want to submit this change?', 'Submit change', 'Cancel'],
  ]) {
    await page.locator('#language-select').selectOption(language);
    await opener.focus();
    await page.keyboard.press('Enter');
    const submit = dialog.getByRole('button', { name: submitText, exact: true });
    const cancel = dialog.getByRole('button', { name: cancelText, exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    const heading = dialog.getByRole('heading', { name: warning, exact: true });
    await expect(heading).toBeVisible();
    await expect(heading.locator('svg.panel-svg')).toHaveAttribute('aria-hidden', 'true');
    await expect(heading.locator('svg path')).toHaveCount(3);
    await expect(dialog.getByText(question, { exact: true })).toBeVisible();
    if (language !== 'en') {
      await expect(dialog.getByText('<img src=x onerror=alert(1)>', { exact: true })).toBeVisible();
    }
    await expect(dialog.locator('img')).toHaveCount(0);
    await expect(password).toBeFocused();
    await expect(password).toHaveValue('');
    await expect(password).toHaveAttribute('autocomplete', 'current-password');
    await expect(submit).toBeDisabled();
    await page.keyboard.press('Shift+Tab');
    await expect(cancel).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(password).toBeFocused();
    if (language === 'en') {
      await expect(password).toHaveCSS('outline-style', 'none');
      await expect(password).toHaveCSS('border-top-color', 'rgb(38, 149, 189)');
      await expect(password).toHaveCSS('box-shadow', 'rgba(38, 149, 189, 0.09) 0px 0px 0px 4px');
      await page.screenshot({
        path: testInfo.outputPath('meter-config-confirm.png'),
        animations: 'disabled',
      });
    }
    await page.keyboard.type('test-only');
    await expect(submit).toBeEnabled();
    await page.keyboard.press('Shift+Tab');
    await expect(submit).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(password).toBeFocused();
    await page.keyboard.press(language === 'en' ? 'Enter' : 'Escape');
    await expect(dialog).toHaveCount(0);
    await expect(result).toHaveText(language === 'en' ? 'submitted' : 'cancelled');
    await expect(opener).toBeFocused();
  }
});

test('account changes clear the password, and both motion preferences suppress the animation', async ({
  page,
}) => {
  const opener = page.getByRole('button', { name: 'Review meter changes' });
  const dialog = page.getByRole('dialog', { name: 'Review JRE meter configuration' });
  const password = dialog.locator('input[type=password]');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await opener.click();
  await expect(dialog).toHaveCSS('animation-name', 'none');
  await password.fill('test-only');
  await page.evaluate(() =>
    dispatchEvent(new StorageEvent('storage', { key: 'midea_account_changed' })),
  );
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#meter-config-test-result')).toHaveText('cancelled');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('#application-surface').evaluate((surface) => {
    surface.dataset.panelMotion = 'off';
  });
  await opener.click();
  await expect(dialog).toHaveCSS('animation-name', 'none');
  await expect(password).toHaveValue('');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
});
