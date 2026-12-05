import { expect, test } from '@playwright/test';

test.describe('Milestone 4 browser shell', () => {
  test('supports keyboard navigation, report selection, and stable device identity', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Resume the work, not just the report.' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Skip to report workspace' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Resume', exact: true })).toHaveAttribute('href', '#resume-band');
    await expect(page.getByRole('link', { name: 'Workspace', exact: true })).toHaveAttribute('href', '#workspace-band');
    await expect(page.getByRole('link', { name: 'Sync', exact: true })).toHaveAttribute('href', '#sync-band');
    await expect(page.getByRole('link', { name: 'Chaos', exact: true })).toHaveAttribute('href', '#chaos-band');
    await expect(page.getByRole('button', { name: 'Pump Station 7 Pump station inspection' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Water treatment unit Water treatment inspection' })).toBeVisible();

    const firstDeviceId = await page.evaluate(() => localStorage.getItem('statesync_device_id'));
    expect(firstDeviceId).toMatch(/^browser-/);
    await page.getByRole('button', { name: 'Water treatment unit Water treatment inspection' }).click();
    await expect(page.getByRole('button', { name: 'Water treatment unit Water treatment inspection' })).toHaveClass(/context-card-active/);

    await page.reload();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('statesync_device_id'))).toBe(firstDeviceId);
    await expect(page.getByRole('button', { name: 'Water treatment unit Water treatment inspection' })).toBeVisible();
  });

  test('keeps the shell usable at a phone viewport', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.locator('#report-workspace')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await context.close();
  });

  test('quick login applies accessibility settings to the root layout', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Quick Login as Editor' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Signed in as editor.' })).toBeVisible();

    await page.getByLabel('Text size').selectOption('large');
    await page.getByLabel('High contrast').click();
    await expect(page.getByLabel('High contrast')).toBeChecked();
    await page.getByLabel('Reduced motion').click();
    await expect(page.getByLabel('Reduced motion')).toBeChecked();
    await expect(page.locator('html')).toHaveAttribute('data-text-size', 'large');
    await expect(page.locator('main.app-shell')).toHaveClass(/high-contrast/);
    await expect(page.locator('main.app-shell')).toHaveClass(/reduced-motion/);

    await page.getByRole('button', { name: 'User menu' }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await page.getByRole('button', { name: 'Quick Login as Viewer' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Signed in as viewer.' })).toBeVisible();
    await expect(page.getByLabel('Site name')).toBeDisabled();
  });

  test('keeps the sync inspector collapsible without horizontal overflow on mobile and tablet', async ({ page }) => {
    await page.goto('/');
    for (const width of [375, 768]) {
      await page.setViewportSize({ width, height: 900 });
      const showInspector = page.getByRole('button', { name: 'Show sync inspector' });
      await expect(showInspector).toBeVisible();
      await showInspector.click();
      await expect(page.getByRole('heading', { name: 'Sync inspector' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      await page.getByRole('button', { name: 'Hide sync inspector' }).click();
    }
  });
});
