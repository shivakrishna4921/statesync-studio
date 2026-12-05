import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT ?? '3101'}`;
const seedDevice = (deviceId: string) => ({
  storageState: { cookies: [], origins: [{ origin: baseURL, localStorage: [{ name: 'statesync_device_id', value: deviceId }] }] },
});

async function signIn(page: Page, name = 'editor', password = 'editor-demo') {
  await page.getByLabel('Account').fill(name);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Signed in as ${name}.` })).toBeVisible();
  const pumpStationReport = page.getByRole('button', { name: 'Pump Station 7 Pump station inspection' });
  if (await pumpStationReport.getAttribute('aria-pressed') !== 'true') await pumpStationReport.click();
}

test('shows passwords, creates an account, and changes its password', async ({ page }) => {
  const username = `browser-account-${randomUUID()}`;
  await page.goto('/');

  const loginPassword = page.getByLabel('Password');
  await expect(loginPassword).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(loginPassword).toHaveAttribute('type', 'text');
  await expect(loginPassword).toHaveValue('editor-demo');
  await page.getByRole('button', { name: 'Hide', exact: true }).click();
  await expect(loginPassword).toHaveAttribute('type', 'password');

  await page.getByRole('button', { name: 'Create new account or change password' }).click();
  await page.getByLabel('New username').fill(username);
  await page.getByLabel('New password').fill('custom-password');
  await page.getByRole('button', { name: 'Create account', exact: true }).last().click();
  await expect(page.getByRole('status').filter({ hasText: `Signed in as ${username}.` })).toBeVisible();

  await page.getByRole('button', { name: 'User menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await page.getByRole('button', { name: 'Create new account or change password' }).click();
  await page.getByRole('button', { name: 'Change password', exact: true }).click();
  await page.getByLabel('Account').fill(username);
  await page.getByLabel('Current password').fill('custom-password');
  await page.getByLabel('New password').fill('updated-password');
  await page.getByRole('button', { name: 'Update password' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Signed in as ${username}.` })).toBeVisible();
});

test('adds a checklist item without a client-side exception', async ({ page }) => {
  const clientErrors: string[] = [];
  const label = `Checklist item ${randomUUID()}`;
  page.on('pageerror', (error) => clientErrors.push(error.stack ?? error.message));
  await page.goto('/');
  await signIn(page);
  await page.getByRole('button', { name: /^Checklist/ }).click();
  await page.getByPlaceholder('New checklist item').fill(label);
  await page.getByRole('button', { name: 'Add item', exact: true }).click();
  await expect(page.getByRole('heading', { name: label, exact: true })).toBeVisible();
  const addedItem = page.getByRole('article').filter({ has: page.getByRole('heading', { name: label, exact: true }) });
  await addedItem.getByRole('button', { name: 'Remove item' }).click();
  await expect(addedItem).toHaveCount(0);
  expect(clientErrors).toEqual([]);
});

test('two isolated devices resume, conflict, reconnect, converge, and reject viewer writes', async ({ browser, request }) => {
  const laptopDeviceId = `browser-laptop-a-${randomUUID()}`;
  const tabletDeviceId = `browser-tablet-b-${randomUUID()}`;
  const laptop = await browser.newContext(seedDevice(laptopDeviceId));
  const tablet = await browser.newContext(seedDevice(tabletDeviceId));
  const laptopPage = await laptop.newPage();
  const tabletPage = await tablet.newPage();

  await laptopPage.goto('/');
  await signIn(laptopPage);
  await laptopPage.getByRole('button', { name: /^Checklist/ }).click();
  await expect(laptopPage.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
  await laptopPage.getByRole('button', { name: 'Select Check for pump leaks' }).click();
  await laptopPage.getByLabel('Text size').selectOption('large');
  await laptopPage.getByLabel('High contrast').click();
  await expect(laptopPage.getByLabel('High contrast')).toBeChecked();
  await laptopPage.getByLabel('Reduced motion').click();
  await expect(laptopPage.getByLabel('Reduced motion')).toBeChecked();
  await expect(laptopPage.getByText(`Device: ${laptopDeviceId}`, { exact: true })).toBeVisible();

  await laptopPage.getByRole('button', { name: 'Take sync offline' }).click();
  await expect(laptopPage.getByRole('button', { name: 'Offline mode is on' })).toBeVisible();
  const pumpLeakItem = laptopPage.getByRole('article').filter({ hasText: 'Check for pump leaks' });
  const laptopNote = pumpLeakItem.getByPlaceholder('Add a note for this check');
  await laptopNote.fill('Laptop A offline inspection note');
  await laptopNote.blur();
  await expect(laptopPage.getByText('1 waiting')).toBeVisible();

  await tabletPage.goto('/');
  await signIn(tabletPage);
  await expect(tabletPage.getByText('Checklist · 1 selected').first()).toBeVisible();
  const laptopContext = tabletPage.getByRole('button', { name: new RegExp(laptopDeviceId) });
  await expect(laptopContext).toContainText('Pending offline changes stay on source device');
  await laptopContext.click();
  await expect.poll(() => tabletPage.locator('#workspace-band').evaluate((element) => element.getBoundingClientRect().top)).toBeLessThan(200);
  await expect(tabletPage.getByRole('status').filter({ hasText: `Restored from ${laptopDeviceId}` })).toBeVisible();
  await expect(tabletPage.getByRole('button', { name: /^Checklist/ })).toHaveClass(/stage-tab-active/);
  await expect(tabletPage.getByRole('button', { name: 'Select Check for pump leaks' })).toHaveAttribute('aria-pressed', 'true');
  await expect(tabletPage.getByLabel('Text size')).toHaveValue('large');
  await expect(tabletPage.getByLabel('High contrast')).toBeChecked();
  await expect(tabletPage.getByLabel('Reduced motion')).toBeChecked();
  await expect(tabletPage.locator('#check-item-pump-leak')).toBeFocused();

  const tabletPumpLeakItem = tabletPage.getByRole('article').filter({ hasText: 'Check for pump leaks' });
  const tabletNote = tabletPumpLeakItem.getByPlaceholder('Add a note for this check');
  await tabletNote.fill('Tablet B concurrent inspection note');
  await tabletNote.blur();
  await expect(tabletPage.getByText('0 waiting')).toBeVisible();

  await laptopPage.getByRole('button', { name: 'Offline mode is on' }).click();
  await expect(laptopPage.getByText(/online|syncing/).first()).toBeVisible();
  await expect(laptopPage.getByText('Laptop A offline inspection note')).toBeVisible();
  await expect(laptopPage.getByText('conflict', { exact: false }).first()).toBeVisible({ timeout: 10_000 });
  await expect(tabletPage.getByText('Winner ·', { exact: false }).first()).toBeVisible({ timeout: 10_000 });
  await expect(tabletPage.getByText(laptopDeviceId, { exact: true }).first()).toBeVisible();
  await expect(tabletPage.getByText(tabletDeviceId, { exact: true }).first()).toBeVisible();
  await tabletPage.getByRole('button', { name: 'Restore other value' }).click();
  await expect(tabletPage.getByText('0 waiting')).toBeVisible();
  await expect(laptopPage.getByText('0 waiting')).toBeVisible({ timeout: 10_000 });

  const viewerSession = await request.post('/api/session', { data: { name: 'viewer', password: 'viewer-demo' } });
  expect(viewerSession.ok()).toBeTruthy();
  const viewerToken = (await viewerSession.json() as { token: string }).token;
  const viewerWrite = await request.post('/api/docs/inspection-report-1/events', { headers: { authorization: `Bearer ${viewerToken}` }, data: { events: [] } });
  expect(viewerWrite.status()).toBe(403);
  expect(await viewerWrite.json()).toMatchObject({ error: 'viewer_cannot_write' });

  await laptop.close();
  await tablet.close();
});

test('recovers a cleared browser from the server and treats a retry as idempotent', async ({ browser, request }) => {
  const context = await browser.newContext(seedDevice(`browser-recovery-${randomUUID()}`));
  const page = await context.newPage();
  await page.goto('/');
  await signIn(page);
  await expect(page.getByRole('heading', { name: /^Pump Station 7(?: Inspection)?$/ })).toBeVisible();
  await page.evaluate(async () => {
    for (const database of await indexedDB.databases()) if (database.name) indexedDB.deleteDatabase(database.name);
  });
  await page.reload();
  await signIn(page);
  await expect(page.getByRole('heading', { name: /^Pump Station 7(?: Inspection)?$/ })).toBeVisible();

  const session = await request.post('/api/session', { data: { name: 'editor', password: 'editor-demo' } });
  const token = (await session.json() as { token: string }).token;
  const retry = await request.post('/api/docs/inspection-report-1/events', {
    headers: { authorization: `Bearer ${token}` },
    data: { events: [{ event_id: '10000000-0000-4000-8000-000000000001', device_id: 'editor-laptop', device_seq: 1, hlc: '0000000000001:000000:editor-laptop', seen: {}, doc_id: 'inspection-report-1', kind: 'document', path: 'title', op: 'set', value: 'Pump Station 7 Inspection', server_seq: null }] },
  });
  expect(retry.ok()).toBeTruthy();
  expect(await retry.json()).toMatchObject({ accepted: [], duplicates: ['10000000-0000-4000-8000-000000000001'] });
  await context.close();
});

test('restores an authenticated session after a normal page reload', async ({ page }) => {
  await page.goto('/');
  await signIn(page);
  await page.reload();

  await expect(page.getByRole('button', { name: 'User menu' })).toContainText('Account · editor');
  await expect(page.getByRole('heading', { name: /^Pump Station 7(?: Inspection)?$/ })).toBeVisible();
});
