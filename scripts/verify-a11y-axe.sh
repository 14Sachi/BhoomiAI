#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:3000}"
TEST_EMAIL="a11y-audit-admin@bhoomi.test"
TEST_PASS="A11yAuditPass!2026"
SAMPLE_DATA_INSERTED="false"

cleanup() {
  playwright-cli close >/dev/null 2>&1 || true
  playwright-cli kill-all >/dev/null 2>&1 || true
  npx tsx -e "
    import 'dotenv/config';
    import { eq } from 'drizzle-orm';
    import { db, pool } from './src/db/index.ts';
    import { auditLogs, documents, extractedFields, landRecords, ocrResults, users, validationIssues, verificationHistory } from './src/db/schema.ts';
    async function clean() {
      if ('${SAMPLE_DATA_INSERTED}' === 'true') {
        await db.delete(verificationHistory);
        await db.delete(validationIssues);
        await db.delete(extractedFields);
        await db.delete(landRecords);
        await db.delete(ocrResults);
        await db.delete(documents);
        await db.delete(auditLogs);
      }
      await db.delete(users).where(eq(users.email, '${TEST_EMAIL}'));
      await pool.end();
    }
    clean().catch((e) => { console.error(e); process.exit(1); });
  " >/dev/null 2>&1 || true
}
trap cleanup EXIT

mkdir -p .playwright-cli

# Seed temporary admin account directly in Postgres for the duration of the a11y audit
npx tsx -e "
  import 'dotenv/config';
  import { eq } from 'drizzle-orm';
  import { db, pool } from './src/db/index.ts';
  import { landRecords, users } from './src/db/schema.ts';
  import { hashPassword } from './src/server/authService.ts';
  async function seed() {
    const existing = await db.select().from(users).where(eq(users.email, '${TEST_EMAIL}'));
    if (existing.length === 0) {
      await db.insert(users).values({
        uid: 'local_a11y_audit_admin',
        email: '${TEST_EMAIL}',
        fullName: 'A11y Audit Admin',
        role: 'administrator',
        department: 'Accessibility Audit',
        passwordHash: await hashPassword('${TEST_PASS}'),
        authProvider: 'local',
        isActive: true,
      });
    }
    const recs = await db.select({ id: landRecords.id }).from(landRecords);
    console.log('EXISTING_RECORDS=' + recs.length);
    await pool.end();
  }
  seed();
" > .playwright-cli/seed_info.txt

EXISTING_RECORDS=$(grep 'EXISTING_RECORDS=' .playwright-cli/seed_info.txt | cut -d= -f2)

playwright-cli open --browser=chromium "${BASE_URL}/" >/dev/null
playwright-cli resize 1440 900 >/dev/null

# 1. Audit AuthPage across English, Hindi, and Marathi
playwright-cli run-code "async (page) => {
  await page.waitForSelector('form');
  const results = [];

  async function runAxe(label) {
    await page.addScriptTag({ path: 'node_modules/axe-core/axe.min.js' });
    const audit = await page.evaluate(async () => {
      return await window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
      });
    });
    results.push({ label, count: audit.violations.length, violations: audit.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 5).map(n => n.html) })) });
  }

  await runAxe('AuthPage (en)');

  const langSelect = page.locator('select:visible').first();
  await langSelect.selectOption('hi');
  await page.waitForTimeout(150);
  const langHi = await page.evaluate(() => document.documentElement.lang);
  if (langHi !== 'hi') throw new Error('Expected html lang=hi, got ' + langHi);
  await runAxe('AuthPage (hi)');

  await langSelect.selectOption('mr');
  await page.waitForTimeout(150);
  const langMr = await page.evaluate(() => document.documentElement.lang);
  if (langMr !== 'mr') throw new Error('Expected html lang=mr, got ' + langMr);
  await runAxe('AuthPage (mr)');

  await langSelect.selectOption('en');
  await page.waitForTimeout(150);

  // Sign in using visible form labels
  await page.fill('#auth-email', '${TEST_EMAIL}');
  await page.fill('#auth-password', '${TEST_PASS}');
  await page.click('button[type=\"submit\"]');
  await page.waitForSelector('nav[aria-label=\"Primary Navigation\"]', { timeout: 15000 });

  const failed = results.filter(r => r.count > 0);
  console.log('AUTH_AXE_SUMMARY=' + JSON.stringify(results.map(r => ({ label: r.label, violations: r.count }))));
  if (failed.length > 0) {
    throw new Error('AUTH_AXE_VIOLATIONS=' + JSON.stringify(failed, null, 2));
  }
}"

# Ensure there are documents & records so RecordDetailsPage and VerificationWorkspacePage are audited too
if [ "${EXISTING_RECORDS}" = "0" ]; then
  SAMPLE_DATA_INSERTED="true"
  playwright-cli run-code "async (page) => {
    await page.goto('${BASE_URL}/upload');
    await page.waitForSelector('h2');
    await page.click('button:has-text(\"Load & Process Sample Batch\")');
    await page.waitForSelector('[role=\"status\"] a[href=\"/verification\"]', { timeout: 60000 });
  }"
fi

# 2. Audit all authenticated pages, keyboard tab interactions, dialog Escape, mobile viewport, and i18n
playwright-cli run-code "async (page) => {
  const results = [];

  async function runAxe(label) {
    await page.addScriptTag({ path: 'node_modules/axe-core/axe.min.js' });
    const audit = await page.evaluate(async () => {
      return await window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
      });
    });
    results.push({
      label,
      count: audit.violations.length,
      violations: audit.violations.map(v => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.slice(0, 5).map(n => ({ html: n.html, summary: n.failureSummary }))
      }))
    });
  }

  // Dashboard (/)
  await page.goto('${BASE_URL}/');
  await page.waitForSelector('h2');
  await page.waitForTimeout(400);
  await page.keyboard.press('Tab');
  const activeText = await page.evaluate(() => document.activeElement?.textContent || '');
  if (!activeText.includes('Skip to main content')) {
    throw new Error('Expected first Tab target to be skip link, got: ' + activeText);
  }
  await runAxe('Dashboard (en)');

  // Verify Hindi & Marathi UI switching preserves domain data on Land Records
  const headerLangSelect = page.locator('header select:visible').first();
  await headerLangSelect.selectOption('hi');
  await page.goto('${BASE_URL}/records');
  await page.waitForSelector('table');
  await runAxe('LandRecords (hi)');

  await headerLangSelect.selectOption('mr');
  await page.waitForTimeout(150);
  await runAxe('LandRecords (mr)');

  await headerLangSelect.selectOption('en');
  await page.waitForTimeout(150);
  await runAxe('LandRecords (en)');

  // Upload
  await page.goto('${BASE_URL}/upload');
  await page.waitForSelector('#ocr-language-select');
  await runAxe('Upload (en)');

  // Verification Queue + keyboard tablist navigation
  await page.goto('${BASE_URL}/verification');
  await page.waitForSelector('[role=\"tablist\"]');
  await page.focus('#queue-tab-all');
  await page.keyboard.press('ArrowRight');
  const selectedPending = await page.getAttribute('#queue-tab-pending', 'aria-selected');
  if (selectedPending !== 'true') {
    throw new Error('Expected ArrowRight on queue tabs to select Pending');
  }
  await runAxe('VerificationQueue (en)');

  // Processing History + pagination controls
  await page.goto('${BASE_URL}/history');
  await page.waitForSelector('#history-search');
  await runAxe('ProcessingHistory (en)');

  // Audit Logs + pagination controls
  await page.goto('${BASE_URL}/audit');
  await page.waitForSelector('#audit-search');
  await runAxe('AuditLogs (en)');

  // Settings (including admin OpenAPI link)
  await page.goto('${BASE_URL}/settings');
  await page.waitForSelector('#setting-ocr-mode');
  await runAxe('Settings (en)');

  // Get first record ID for RecordDetails & VerificationWorkspace
  const firstId = await page.evaluate(async () => {
    const res = await fetch('/api/records?page=1&pageSize=1');
    const data = await res.json();
    return data.records?.[0]?.id ?? null;
  });
  if (!firstId) throw new Error('Expected at least one record for detail/workspace a11y audit');

  await page.goto('${BASE_URL}/records/' + firstId);
  await page.waitForSelector('h2');
  await runAxe('RecordDetails (en)');

  await page.goto('${BASE_URL}/verification/' + firstId);
  await page.waitForSelector('#inspector-tab-original');
  await page.focus('#inspector-tab-original');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  const selectedOcr = await page.getAttribute('#inspector-tab-ocr', 'aria-selected');
  if (selectedOcr !== 'true') {
    throw new Error('Expected ArrowRight on workspace inspector tabs to select Raw OCR Text');
  }
  await runAxe('VerificationWorkspace (en)');

  // Test ConfirmDialog Escape behavior
  await page.click('button:has-text(\"Reject\")');
  await page.waitForSelector('[role=\"dialog\"]');
  await runAxe('VerificationWorkspace ConfirmDialog');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  const dialogCount = await page.locator('[role=\"dialog\"]').count();
  if (dialogCount !== 0) throw new Error('Expected Escape to close ConfirmDialog');

  // Mobile drawer a11y check
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('${BASE_URL}/');
  await page.waitForSelector('button[aria-label=\"Open navigation menu\"]');
  await page.click('button[aria-label=\"Open navigation menu\"]');
  await page.waitForSelector('[role=\"dialog\"]');
  await runAxe('MobileDrawer (390x844)');
  await page.keyboard.press('Escape');

  const failed = results.filter(r => r.count > 0);
  console.log('AXE_PASS_SUMMARY=' + JSON.stringify(results.map(r => ({ label: r.label, violations: r.count }))));
  if (failed.length > 0) {
    throw new Error('AXE_VIOLATIONS_FOUND=' + JSON.stringify(failed, null, 2));
  }
}"

echo "ALL_AXE_AUDITS_PASSED"
