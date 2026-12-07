import { mkdirSync } from 'fs';
import { test, expect, type Page } from '@playwright/test';
import { mockApi } from './fixtures';

// Fake values only — these are never real credentials.
const SHOTS = process.env['SHARE_SHOT_DIR'] ?? 'test-results/share-secret-shots';
const SECRET_PATH = 'secret/payments/db';
const SHARE_ID = '3f9c2b7e-1a4d-4e8f-9b6a-0c2d5e7f8a91';
const MULTI = { username: 'svc-payments', password: 'Example-Pass-123!', host: 'db.example.internal' };

/** Mocks only the secret-read and sharing endpoints; everything else falls through to fixtures.ts. */
async function mockSecretAndSharing(page: Page, values: Record<string, string>) {
  await mockApi(page);
  let posted: { encrypted?: string } | undefined;
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname.replace(/^\/api/, '');
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (p.startsWith('/secrets/read/')) return json({ keys: Object.keys(values), mount: 'secret', version: 1, restricted: false, capabilities: [], canDelete: true });
    if (p.startsWith('/secrets/values/')) return json({ data: values, mount: 'secret', version: 1 });
    if (p === '/vaultlens-audit/sharing-config') return json({ enableOneTime: true, enableOtp: true, enableAuthLogin: true, allowCustomViewCount: false });
    if (p === '/sharing' && route.request().method() === 'POST') {
      posted = route.request().postDataJSON() as { encrypted?: string };
      return json({ id: SHARE_ID, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), shareMode: 'one-time' });
    }
    if (p === `/sharing/${SHARE_ID}`) {
      // Serve back exactly what the client encrypted, so the viewer page must decrypt it with the URL-fragment key.
      return json({ encrypted: posted?.encrypted, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), oneTime: true, shareMode: 'one-time', maxViews: 1, viewCount: 1 });
    }
    return route.fallback();
  });
  return { posted: () => posted };
}

test('Share button prefills the share form, creates a link that decrypts for the recipient', async ({ page }) => {
  mkdirSync(SHOTS, { recursive: true });
  await page.setViewportSize({ width: 1400, height: 900 });
  const api = await mockSecretAndSharing(page, MULTI);

  await page.goto(`/secrets/view/${SECRET_PATH}`);
  const shareBtn = page.getByRole('button', { name: 'Share', exact: true });
  await expect(shareBtn).toBeVisible();
  // Iconify loads icon data over the network; wait for the glyph so the screenshot isn't missing icons
  await expect(page.getByRole('button', { name: 'Edit', exact: true }).locator('path').first()).toBeAttached();
  await page.screenshot({ path: `${SHOTS}/01-secret-view-share-button.png` });
  await page.screenshot({ path: `${SHOTS}/01b-secret-header-actions.png`, clip: { x: 230, y: 100, width: 1170, height: 70 } });

  await shareBtn.click();
  await expect(page).toHaveURL(/\/tools\/share$/);
  const textarea = page.locator('textarea');
  await expect(textarea).toHaveValue(JSON.stringify(MULTI, null, 2));
  // Plaintext must not survive in router history state after the form is prefilled
  await expect.poll(() => page.evaluate(() => (window.history.state?.usr as { prefill?: string } | null)?.prefill ?? null)).toBeNull();
  await page.screenshot({ path: `${SHOTS}/02-share-form-prefilled.png` });

  await page.getByRole('button', { name: 'Create Share' }).click();
  const linkInput = page.locator('input[readonly]');
  await expect(linkInput).toBeVisible();
  await expect(textarea).toHaveCount(0); // form is replaced by the result panel
  await page.screenshot({ path: `${SHOTS}/03-share-link-created.png` });

  // Nothing sent to the server is plaintext
  const body = JSON.stringify(api.posted());
  expect(body).not.toContain(MULTI.password);
  expect(body).not.toContain(MULTI.username);
  expect(api.posted()?.encrypted).toBeTruthy();

  // Recipient opens the link and sees the original values (decrypted in the browser)
  const link = await linkInput.inputValue();
  expect(link).toContain(`/shared/${SHARE_ID}#`);
  await page.goto(link);
  await expect(page.locator('pre')).toContainText(MULTI.password);
  await expect(page.locator('pre')).toContainText(MULTI.username);
  await page.screenshot({ path: `${SHOTS}/04-shared-secret-decrypted.png` });
});

test('Share is hidden for a user without read access to the secret', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await mockApi(page);
  await page.route('**/api/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\/api/, '');
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p.startsWith('/secrets/read/')) return json({ keys: ['password'], mount: 'secret', version: 1, restricted: true, capabilities: ['update'], canDelete: false });
    if (p.startsWith('/secrets/values/')) return json({ error: 'permission denied' }, 403);
    return route.fallback();
  });
  await page.goto(`/secrets/view/${SECRET_PATH}`);
  await expect(page.getByRole('button', { name: 'Partial Update' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);
});

test('single-key secret shares the raw value, not JSON', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await mockSecretAndSharing(page, { token: 'tok_example_123' });
  await page.goto(`/secrets/view/${SECRET_PATH}`);
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page.locator('textarea')).toHaveValue('tok_example_123');
});
