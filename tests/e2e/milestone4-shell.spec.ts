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
});
