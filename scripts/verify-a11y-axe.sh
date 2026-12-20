#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:3000}"
TEST_EMAIL="${A11Y_ADMIN_EMAIL:-a11y-audit-admin@bhoomi.test}"
TEST_PASS="${A11Y_ADMIN_PASSWORD:-A11yAuditPass!2026}"
SAMPLE_DATA_INSERTED="false"
SEED_INFO_FILE="$(mktemp)"

cleanup() {
  rm -f "${SEED_INFO_FILE}"
  TEST_EMAIL="${TEST_EMAIL}" SAMPLE_DATA_INSERTED="${SAMPLE_DATA_INSERTED}" npx tsx -e "
    import 'dotenv/config';
    import { eq } from 'drizzle-orm';
    import { db, pool } from './src/db/index.ts';
    import { auditLogs, documents, extractedFields, landRecords, ocrResults, users, validationResults, verificationHistory } from './src/db/schema.ts';
    async function clean() {
      const testEmail = process.env['TEST_EMAIL'];
      if (process.env['SAMPLE_DATA_INSERTED'] === 'true') {
        await db.delete(verificationHistory);
        await db.delete(validationResults);
        await db.delete(extractedFields);
        await db.delete(landRecords);
        await db.delete(ocrResults);
        await db.delete(documents);
        await db.delete(auditLogs);
      }
      if (testEmail) {
        await db.delete(users).where(eq(users.email, testEmail));
      }
      await pool.end();
    }
    clean().catch((e) => { console.error(e); process.exit(1); });
  " >/dev/null 2>&1 || true
}
trap cleanup EXIT

mkdir -p test-results

# Seed temporary admin account directly in Postgres for the duration of the a11y audit
TEST_EMAIL="${TEST_EMAIL}" TEST_PASS="${TEST_PASS}" npx tsx -e "
  import 'dotenv/config';
  import { eq } from 'drizzle-orm';
  import { db, pool } from './src/db/index.ts';
  import { landRecords, users } from './src/db/schema.ts';
  import { hashPassword } from './src/server/authService.ts';
  async function seed() {
    const testEmail = process.env['TEST_EMAIL'];
    const testPass = process.env['TEST_PASS'];
    if (!testEmail || !testPass) throw new Error('Missing audit seed env vars');
    const existing = await db.select().from(users).where(eq(users.email, testEmail));
    if (existing.length === 0) {
      await db.insert(users).values({
        uid: 'local_a11y_audit_admin',
        email: testEmail,
        fullName: 'A11y Audit Admin',
        role: 'administrator',
        department: 'Accessibility Audit',
        passwordHash: await hashPassword(testPass),
        authProvider: 'local',
        isActive: true,
      });
    }
    const recs = await db.select({ id: landRecords.id }).from(landRecords);
    console.log('EXISTING_RECORDS=' + recs.length);
    await pool.end();
  }
  seed();
" > "${SEED_INFO_FILE}"

EXISTING_RECORDS="$(grep 'EXISTING_RECORDS=' "${SEED_INFO_FILE}" | cut -d= -f2)"
NEED_SAMPLE_BATCH="false"
if [ "${EXISTING_RECORDS}" = "0" ]; then
  SAMPLE_DATA_INSERTED="true"
  NEED_SAMPLE_BATCH="true"
fi

BASE_URL="${BASE_URL}" \
A11Y_ADMIN_EMAIL="${TEST_EMAIL}" \
A11Y_ADMIN_PASSWORD="${TEST_PASS}" \
A11Y_NEED_SAMPLE_BATCH="${NEED_SAMPLE_BATCH}" \
node scripts/verify-a11y-axe.mjs
