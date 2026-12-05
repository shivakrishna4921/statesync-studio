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

test('two-device demo resumes Tablet B, syncs risk, resolves an offline conflict, and converges', async ({ browser, request }) => {
  test.setTimeout(60_000);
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
  const laptopPumpLeakItem = laptopPage.getByRole('article').filter({ has: laptopPage.getByRole('heading', { name: 'Check for pump leaks', exact: true }) });
  await expect(laptopPumpLeakItem).toHaveCount(1);

  await tabletPage.goto('/');
  await signIn(tabletPage);
  await tabletPage.getByRole('button', { name: /^Checklist/ }).click();
  const tabletPumpLeakItem = tabletPage.getByRole('article').filter({ has: tabletPage.getByRole('heading', { name: 'Check for pump leaks', exact: true }) });
  await expect(tabletPumpLeakItem).toHaveCount(1);
  await laptopPumpLeakItem.getByRole('radio', { name: 'Fail' }).click();
  await expect(laptopPage.getByLabel(/^Live risk:/)).toContainText('2 failed');
  await expect(tabletPumpLeakItem.getByRole('radio', { name: 'Fail' })).toBeChecked();
  await expect(tabletPage.getByLabel(/^Live risk:/)).toContainText('2 failed');
  await laptopPumpLeakItem.getByRole('radio', { name: 'Pass' }).click();
  await expect(tabletPumpLeakItem.getByRole('radio', { name: 'Pass' })).toBeChecked();
  await expect(tabletPage.getByLabel(/^Live risk:/)).toContainText('1 failed');

  await tabletPage.getByRole('button', { name: 'Select Check for pump leaks' }).click();
  await tabletPage.getByLabel('Text size').selectOption('large');
  await tabletPage.getByLabel('High contrast').click();
  await expect(tabletPage.getByLabel('High contrast')).toBeChecked();
  await tabletPage.getByLabel('Reduced motion').click();
  await expect(tabletPage.getByLabel('Reduced motion')).toBeChecked();
  await expect(tabletPage.getByText(`Device: ${tabletDeviceId}`, { exact: true })).toBeVisible();
  await expect(tabletPage.getByText('0 waiting')).toBeVisible();

  await laptopPage.evaluate(() => {
    const scrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (options) {
      window.sessionStorage.setItem(
        'resume-scroll-behavior',
        typeof options === 'object' && options ? options.behavior ?? 'auto' : 'auto',
      );
      scrollIntoView.call(this, options);
    };
  });
  const tabletContext = laptopPage.getByRole('button', { name: new RegExp(tabletDeviceId) });
  await expect(tabletContext).toContainText('Pending offline changes stay on source device');
  await tabletContext.click();
  await expect.poll(() => laptopPage.locator('#workspace-band').evaluate((element) => element.getBoundingClientRect().top)).toBeLessThan(200);
  await expect(laptopPage.getByRole('heading', { name: /^Restored from Tablet B · / })).toBeVisible();
  await expect(laptopPage.getByRole('status').filter({ hasText: 'Restored to Checklist, item 3 of 5. 4 changes recovered.' })).toHaveText('Restored to Checklist, item 3 of 5. 4 changes recovered.');
  await expect(laptopPage.getByRole('button', { name: /^Checklist/ })).toHaveClass(/stage-tab-active/);
  await expect(laptopPage.getByRole('button', { name: 'Select Check for pump leaks' })).toHaveAttribute('aria-pressed', 'true');
  await expect(laptopPage.getByLabel('Text size')).toHaveValue('large');
  await expect(laptopPage.getByLabel('High contrast')).toBeChecked();
  await expect(laptopPage.getByLabel('Reduced motion')).toBeChecked();
  await expect(laptopPage.locator('html')).toHaveAttribute('data-text-size', 'large');
  await expect(laptopPage.locator('main.app-shell')).toHaveClass(/high-contrast/);
  await expect(laptopPage.locator('main.app-shell')).toHaveClass(/reduced-motion/);
  await expect(laptopPage.getByLabel('Reduced motion')).toBeFocused();
  expect(await laptopPage.evaluate(() => window.sessionStorage.getItem('resume-scroll-behavior'))).toBe('auto');
  await expect(laptopPage.getByText('0 waiting')).toBeVisible();

  await tabletPage.getByRole('button', { name: 'Take sync offline' }).click();
  await expect(tabletPage.getByRole('button', { name: 'Offline mode is on' })).toBeVisible();
  const tabletNote = tabletPumpLeakItem.getByPlaceholder('Add a note for this check');
  await tabletNote.fill('Tablet B offline inspection note');
  await tabletNote.blur();
  await expect(tabletPage.getByRole('status').filter({ hasText: 'Offline' })).toContainText('(2 changes waiting)');

  const laptopNote = laptopPumpLeakItem.getByPlaceholder('Add a note for this check');
  await laptopNote.fill('Laptop A concurrent inspection note');
  await laptopNote.blur();
  await expect(laptopPage.getByText('0 waiting')).toBeVisible();

  await tabletPage.getByRole('button', { name: 'Offline mode is on' }).click();
  await expect(tabletPage.getByRole('button', { name: 'Take sync offline' })).toBeVisible();
  await expect(tabletPage.getByText('0 waiting')).toBeVisible();
  await expect(tabletPage.getByText('1 conflict to review', { exact: false })).toBeVisible({ timeout: 10_000 });
  await expect(tabletPage.getByRole('button', { name: 'Preview conflict' })).toHaveCount(1);
  await tabletPage.getByRole('button', { name: 'Preview conflict' }).click();
  const conflictPreview = tabletPage.getByRole('dialog');
  await expect(conflictPreview.getByRole('heading', { name: 'Conflict preview' })).toBeVisible();
  await expect(conflictPreview.getByText(/^Winning value · (Laptop A|Tablet B)$/)).toBeVisible();
  await expect(conflictPreview.locator('time')).toHaveCount(2);
  await expect(conflictPreview.getByText('Tablet B offline inspection note', { exact: true })).toBeVisible();
  await expect(conflictPreview.getByText('Laptop A concurrent inspection note', { exact: true })).toBeVisible();
  await conflictPreview.getByRole('button', { name: 'Close conflict preview' }).click();
  await tabletPage.getByRole('button', { name: 'Restore other value' }).click();
  await expect(tabletPage.getByRole('status').filter({ hasText: 'Conflict choice saved.' })).toBeVisible();
  await expect(tabletPage.getByText('Choice saved', { exact: true })).toBeVisible();
  await expect(tabletPage.getByRole('button', { name: 'Restore superseded value' })).toBeVisible();
  await tabletPage.getByText('Previous / superseded value').click();
  await expect(tabletPage.getByText('Laptop A concurrent inspection note', { exact: true }).last()).toBeVisible();

  await laptopPage.getByRole('button', { name: 'Run 80-operation convergence test' }).click();
  const chaosResult = laptopPage.getByRole('status', { name: 'Chaos test result' });
  await expect(laptopPage.getByRole('button', { name: 'Run 80-operation convergence test' })).toHaveText('Run Chaos Test');
  await expect(chaosResult).toContainText('Converged successfully');
  await expect(chaosResult).toContainText('80 randomized operations');
  await expect(chaosResult).toContainText('Both devices have matching state hashes.');
  for (const label of ['Delayed', 'Dropped', 'Duplicated', 'Reordered']) {
    await expect(laptopPage.getByText(label, { exact: true })).toBeVisible();
  }
  const hashes = chaosResult.locator('code.hash-value');
  await expect(hashes).toHaveCount(2);
  const laptopHash = (await hashes.nth(0).textContent())?.trim() ?? '';
  expect(laptopHash).not.toBe('');
  await expect(hashes.nth(1)).toHaveText(laptopHash);

  const viewerSession = await request.post('/api/session', { data: { name: 'viewer', password: 'viewer-demo' } });
  expect(viewerSession.ok()).toBeTruthy();
  const viewerToken = (await viewerSession.json() as { token: string }).token;
  const viewerWrite = await request.post('/api/docs/inspection-report-1/events', { headers: { authorization: `Bearer ${viewerToken}` }, data: { events: [] } });
  expect(viewerWrite.status()).toBe(403);
  expect(await viewerWrite.json()).toMatchObject({ error: 'viewer_cannot_write' });

  await laptop.close();
  await tablet.close();
});

test('viewer can browse stages but cannot change report or accessibility data', async ({ page }) => {
  await page.goto('/');
  await signIn(page, 'viewer', 'viewer-demo');

  await page.getByRole('button', { name: /^Checklist/ }).click();
  await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
  const checklistItem = page.getByRole('article').filter({ hasText: 'Check for pump leaks' });
  await expect(page.getByRole('button', { name: 'Select Check for pump leaks' })).toBeDisabled();
  await expect(checklistItem.getByRole('radio', { name: 'Fail' })).toBeDisabled();
  await expect(checklistItem.getByPlaceholder('Add a note for this check')).toBeDisabled();
  await expect(checklistItem.getByRole('button', { name: 'Remove item' })).toBeDisabled();
  await expect(page.getByPlaceholder('New checklist item')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Add item', exact: true })).toBeDisabled();
  await expect(page.getByLabel('Text size')).toBeDisabled();
  await expect(page.getByLabel('High contrast')).toBeDisabled();
  await expect(page.getByLabel('Reduced motion')).toBeDisabled();

  await page.getByRole('button', { name: /^Notes/ }).click();
  await expect(page.getByLabel('Inspection notes')).toBeDisabled();
  await expect(page.getByLabel(/Evidence note/)).toBeDisabled();
  await page.getByRole('button', { name: /^Sign-off/ }).click();
  await expect(page.getByLabel('Inspector name')).toBeDisabled();
  await expect(page.getByLabel('Declaration')).toBeDisabled();
  await expect(page.getByLabel(/I confirm that this inspection/)).toBeDisabled();
  await page.getByRole('button', { name: /^Site/ }).click();
  await expect(page.getByLabel('Site name')).toBeDisabled();
  await expect(page.getByLabel('Visit date')).toBeDisabled();
  await expect(page.getByLabel('Address')).toBeDisabled();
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
