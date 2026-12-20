import path from 'node:path';
import { expect, test } from '@playwright/test';

const ADMIN_EMAIL = process.env['E2E_ADMIN_EMAIL'] || 'e2e-admin@bhoomi.test';
const ADMIN_PASS = process.env['E2E_ADMIN_PASSWORD'] || 'E2eAdminPass!2026';
const ADMIN_NAME = 'E2E Test Administrator';
const ADMIN_DEPT = 'District E2E Office';
const BOOTSTRAP_PASSCODE = process.env['BHOOMI_ADMIN_PASSCODE'] || '';

const OFFICER_EMAIL = process.env['E2E_OFFICER_EMAIL'] || 'e2e-officer@bhoomi.test';
const OFFICER_PASS = process.env['E2E_OFFICER_PASSWORD'] || 'E2eOfficerPass!2026';
const OFFICER_NAME = 'E2E Verification Officer';
const OFFICER_DEPT = 'Samplepur Tehsil';

const FIXTURE_PATH = path.resolve(process.cwd(), 'tests/fixtures/synthetic_form_7_12_extract.txt');
const CORRECTED_OWNERSHIP = 'Bhumidhar Class I (E2E Corrected)';
const VERIFICATION_NOTES = 'Corrected and verified from synthetic fixture during E2E smoke test.';

test('smoke: bootstrap admin, sign in, create officer, upload fixture, wait for job, correct field, verify record', async ({
  page,
}) => {
  await page.goto('/');

  // 1. Bootstrap initial administrator account
  await expect(page.locator('form')).toBeVisible();
  const bootstrapTab = page.locator('#auth-tab-bootstrap');
  if (await bootstrapTab.isVisible()) {
    await bootstrapTab.click();
    await page.fill('#auth-fullname', ADMIN_NAME);
    await page.fill('#auth-email', ADMIN_EMAIL);
    await page.fill('#auth-password', ADMIN_PASS);
    await page.fill('#auth-department', ADMIN_DEPT);

    const passcodeInput = page.locator('#auth-passcode');
    if (await passcodeInput.isVisible()) {
      expect(
        BOOTSTRAP_PASSCODE.length,
        'BHOOMI_ADMIN_PASSCODE env var must be set when server requires a bootstrap passcode',
      ).toBeGreaterThan(0);
      await passcodeInput.fill(BOOTSTRAP_PASSCODE);
    }

    await page.click('button[type="submit"]');
    await expect(page.locator('nav[aria-label="Primary Navigation"]')).toBeVisible({
      timeout: 90_000,
    });
  } else {
    throw new Error('Expected initial database state with no admin so Admin Bootstrap can be tested.');
  }

  // 2. Sign out and explicitly sign back in as the bootstrapped admin
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.locator('#auth-email')).toBeVisible();

  await page.fill('#auth-email', ADMIN_EMAIL);
  await page.fill('#auth-password', ADMIN_PASS);
  await page.click('button[type="submit"]');
  await expect(page.locator('nav[aria-label="Primary Navigation"]')).toBeVisible();

  // 3. Create an officer account from Settings & Rules
  await page.goto('/settings');
  await expect(page.locator('#new-user-name')).toBeVisible();
  await page.fill('#new-user-name', OFFICER_NAME);
  await page.fill('#new-user-email', OFFICER_EMAIL);
  await page.fill('#new-user-pass', OFFICER_PASS);
  await page.selectOption('#new-user-role', 'officer');
  await page.fill('#new-user-dept', OFFICER_DEPT);
  await page.getByRole('button', { name: 'Create User' }).click();

  await expect(page.locator('[role="status"]')).toContainText(/provisioned/i);
  await expect(page.locator('table')).toContainText(OFFICER_EMAIL);

  // Sign out and sign in as the newly created officer
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.locator('#auth-email')).toBeVisible();

  await page.fill('#auth-email', OFFICER_EMAIL);
  await page.fill('#auth-password', OFFICER_PASS);
  await page.click('button[type="submit"]');
  await expect(page.locator('nav[aria-label="Primary Navigation"]')).toBeVisible();

  // 4. Upload synthetic fixture and assert 202 Accepted queued response
  await page.goto('/upload');
  await expect(page.locator('#document-file-input')).toBeAttached();
  await page.setInputFiles('#document-file-input', FIXTURE_PATH);
  await expect(page.getByText('synthetic_form_7_12_extract.txt')).toBeVisible();

  const uploadResponsePromise = page.waitForResponse(
    (res) => res.url().includes('/api/documents/upload') && res.request().method() === 'POST',
  );
  await page.getByRole('button', { name: /Upload & Run 7-Stage Pipeline/i }).click();
  const uploadResponse = await uploadResponsePromise;
  expect(uploadResponse.status()).toBe(202);

  await expect(page.locator('[role="status"]')).toContainText(/accepted 1 document/i);

  // 5. Wait for the queued background job to complete and expose the verification link
  const verifyLink = page.locator('table a[href^="/verification/"]').first();
  await expect(verifyLink).toBeVisible({ timeout: 60_000 });
  const verifyHref = await verifyLink.getAttribute('href');
  expect(verifyHref).toMatch(/^\/verification\/\d+$/);

  // 6. Open the verification workspace
  await verifyLink.click();
  await expect(page).toHaveURL(/\/verification\/\d+$/);
  await expect(page.locator('#field-ownerName')).toHaveValue(/Demo Holder Alpha/);

  // 7. Correct a field and save corrections
  await page.fill('#field-ownershipDetails', CORRECTED_OWNERSHIP);
  await page.fill('#verification-notes', VERIFICATION_NOTES);
  await page.getByRole('button', { name: 'Save Corrections' }).click();

  await expect(page.locator('[role="status"]')).toBeVisible();
  await expect(page.locator('#field-ownershipDetails')).toHaveValue(CORRECTED_OWNERSHIP);

  // 8. Verify the record via the confirmation dialog and assert persistence across reload
  await page.getByRole('button', { name: 'Verify Record' }).click();
  const confirmDialog = page.locator('[role="dialog"]');
  await expect(confirmDialog).toBeVisible();
  await confirmDialog.getByRole('button', { name: 'Confirm Verification' }).click();
  await expect(confirmDialog).toBeHidden();
  await expect(page.getByText('Verified').first()).toBeVisible();

  await page.reload();
  await expect(page.locator('#field-ownershipDetails')).toHaveValue(CORRECTED_OWNERSHIP);
  await expect(page.getByText('Verified').first()).toBeVisible();
});
