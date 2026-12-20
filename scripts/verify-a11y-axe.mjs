import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const BASE_URL = process.env['BASE_URL'] || 'http://127.0.0.1:3000';
const TEST_EMAIL = process.env['A11Y_ADMIN_EMAIL'] || 'a11y-audit-admin@bhoomi.test';
const TEST_PASS = process.env['A11Y_ADMIN_PASSWORD'] || 'A11yAuditPass!2026';
const NEED_SAMPLE_BATCH = process.env['A11Y_NEED_SAMPLE_BATCH'] === 'true';
const EXECUTABLE_PATH = process.env['PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH'] || undefined;
const RESULTS_DIR = path.resolve(process.cwd(), 'test-results');
const AXE_SCRIPT_PATH = path.resolve(process.cwd(), 'node_modules/axe-core/axe.min.js');
const BLOCKING_IMPACTS = new Set(['serious', 'critical']);

function sanitizeFilename(label) {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

async function main() {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });

  const browser = await chromium.launch({
    headless: true,
    ...(EXECUTABLE_PATH ? { executablePath: EXECUTABLE_PATH } : {}),
  });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();

  const allResults = [];
  const axeSource = fs.readFileSync(AXE_SCRIPT_PATH, 'utf8');

  async function runAxe(label) {
    const hasAxe = await page.evaluate(() => typeof window.axe?.run === 'function');
    if (!hasAxe) {
      await page.evaluate(axeSource);
    }
    const audit = await page.evaluate(async () => {
      return await window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
      });
    });

    const mapped = audit.violations.map((v) => ({
      id: v.id,
      impact: v.impact || 'unknown',
      help: v.help,
      nodes: v.nodes.slice(0, 5).map((n) => ({
        html: n.html,
        summary: n.failureSummary,
      })),
    }));
    const blocking = mapped.filter((v) => BLOCKING_IMPACTS.has(v.impact));
    const warnings = mapped.filter((v) => !BLOCKING_IMPACTS.has(v.impact));

    allResults.push({
      label,
      total: mapped.length,
      blockingCount: blocking.length,
      warningCount: warnings.length,
      blocking,
      warnings,
    });

    if (blocking.length > 0) {
      const screenshotPath = path.join(RESULTS_DIR, `a11y-failure-${sanitizeFilename(label)}.png`);
      await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => {});
    }
  }

  try {
    // 1. Audit AuthPage across English, Hindi, and Marathi
    await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('form', { timeout: 15_000 });
    await runAxe('AuthPage (en)');

    const langSelect = page.locator('select:visible').first();
    await langSelect.selectOption('hi');
    await page.waitForTimeout(150);
    const langHi = await page.evaluate(() => document.documentElement.lang);
    if (langHi !== 'hi') throw new Error(`Expected html lang=hi, got ${langHi}`);
    await runAxe('AuthPage (hi)');

    await langSelect.selectOption('mr');
    await page.waitForTimeout(150);
    const langMr = await page.evaluate(() => document.documentElement.lang);
    if (langMr !== 'mr') throw new Error(`Expected html lang=mr, got ${langMr}`);
    await runAxe('AuthPage (mr)');

    await langSelect.selectOption('en');
    await page.waitForTimeout(150);

    // Sign in with temporary audit administrator account
    await page.fill('#auth-email', TEST_EMAIL);
    await page.fill('#auth-password', TEST_PASS);
    await page.click('button[type="submit"]');
    await page.waitForSelector('nav[aria-label="Primary Navigation"]', { timeout: 15_000 });

    // Seed synthetic sample batch if database had no records
    if (NEED_SAMPLE_BATCH) {
      await page.goto(`${BASE_URL}/upload`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('h2', { timeout: 15_000 });
      await page.click('button:has-text("Load & Process Sample Batch")');
      await page.waitForSelector('[role="status"] a[href="/verification"]', { timeout: 60_000 });
    }

    // 2. Dashboard (/) + skip link Tab check
    await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('h2', { timeout: 15_000 });
    await page.waitForTimeout(400);
    await page.keyboard.press('Tab');
    const activeText = await page.evaluate(() => document.activeElement?.textContent || '');
    if (!activeText.includes('Skip to main content')) {
      throw new Error(`Expected first Tab target to be skip link, got: ${activeText}`);
    }
    await runAxe('Dashboard (en)');

    // 3. Land Records (hi, mr, en)
    const headerLangSelect = page.locator('header select:visible').first();
    await headerLangSelect.selectOption('hi');
    await page.goto(`${BASE_URL}/records`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('table', { timeout: 15_000 });
    await runAxe('LandRecords (hi)');

    await headerLangSelect.selectOption('mr');
    await page.waitForTimeout(150);
    await runAxe('LandRecords (mr)');

    await headerLangSelect.selectOption('en');
    await page.waitForTimeout(150);
    await runAxe('LandRecords (en)');

    // 4. Upload
    await page.goto(`${BASE_URL}/upload`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#ocr-language-select', { timeout: 15_000 });
    await runAxe('Upload (en)');

    // 5. Verification Queue + keyboard tablist navigation
    await page.goto(`${BASE_URL}/verification`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[role="tablist"]', { timeout: 15_000 });
    await page.focus('#queue-tab-all');
    await page.keyboard.press('ArrowRight');
    const selectedPending = await page.getAttribute('#queue-tab-pending', 'aria-selected');
    if (selectedPending !== 'true') {
      throw new Error('Expected ArrowRight on queue tabs to select Pending');
    }
    await runAxe('VerificationQueue (en)');

    // 6. Processing History
    await page.goto(`${BASE_URL}/history`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#history-search', { timeout: 15_000 });
    await runAxe('ProcessingHistory (en)');

    // 7. Audit Logs
    await page.goto(`${BASE_URL}/audit`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#audit-search', { timeout: 15_000 });
    await runAxe('AuditLogs (en)');

    // 8. Settings
    await page.goto(`${BASE_URL}/settings`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#setting-ocr-mode', { timeout: 15_000 });
    await runAxe('Settings (en)');

    // 9. Record Details & Verification Workspace
    const firstId = await page.evaluate(async () => {
      const res = await fetch('/api/records?page=1&pageSize=1');
      const data = await res.json();
      return data.records?.[0]?.id ?? null;
    });
    if (!firstId) {
      throw new Error('Expected at least one record for detail/workspace a11y audit');
    }

    await page.goto(`${BASE_URL}/records/${firstId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('h2', { timeout: 15_000 });
    await runAxe('RecordDetails (en)');

    await page.goto(`${BASE_URL}/verification/${firstId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#inspector-tab-original', { timeout: 15_000 });
    await page.focus('#inspector-tab-original');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    const selectedOcr = await page.getAttribute('#inspector-tab-ocr', 'aria-selected');
    if (selectedOcr !== 'true') {
      throw new Error('Expected ArrowRight on workspace inspector tabs to select Raw OCR Text');
    }
    await runAxe('VerificationWorkspace (en)');

    // ConfirmDialog Escape behavior
    await page.click('button:has-text("Reject")');
    await page.waitForSelector('[role="dialog"]', { timeout: 15_000 });
    await runAxe('VerificationWorkspace ConfirmDialog');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    const dialogCount = await page.locator('[role="dialog"]').count();
    if (dialogCount !== 0) {
      throw new Error('Expected Escape to close ConfirmDialog');
    }

    // 10. Mobile drawer a11y check
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('button[aria-label="Open navigation menu"]', { timeout: 15_000 });
    await page.click('button[aria-label="Open navigation menu"]');
    await page.waitForSelector('[role="dialog"]', { timeout: 15_000 });
    await runAxe('MobileDrawer (390x844)');
    await page.keyboard.press('Escape');

    const summary = allResults.map((r) => ({
      label: r.label,
      blocking: r.blockingCount,
      warnings: r.warningCount,
    }));
    console.log('AXE_PASS_SUMMARY=' + JSON.stringify(summary));

    const warningsFound = allResults.filter((r) => r.warningCount > 0);
    if (warningsFound.length > 0) {
      console.warn(
        'AXE_NON_BLOCKING_WARNINGS=' +
          JSON.stringify(
            warningsFound.map((r) => ({
              label: r.label,
              violations: r.warnings.map((w) => ({ id: w.id, impact: w.impact, help: w.help })),
            })),
            null,
            2,
          ),
      );
    }

    const failed = allResults.filter((r) => r.blockingCount > 0);
    if (failed.length > 0) {
      throw new Error(
        'AXE_SERIOUS_CRITICAL_VIOLATIONS=' +
          JSON.stringify(
            failed.map((r) => ({
              label: r.label,
              violations: r.blocking,
            })),
            null,
            2,
          ),
      );
    }

    console.log('ALL_AXE_AUDITS_PASSED');
  } catch (err) {
    const fallbackScreenshot = path.join(RESULTS_DIR, 'a11y-runtime-failure.png');
    await page.screenshot({ path: fallbackScreenshot, fullPage: true }).catch(() => {});
    throw err;
  } finally {
    await context.close();
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
