import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {
  isStartupMigrationsEnabled,
  MIGRATIONS_DIR,
  resolveMigrationDbConfig,
  runDatabaseMigrations,
} from '../db/migrate.ts';

test('committed ./drizzle migrations cover all 9 schema tables, indexes, and foreign keys', async () => {
  const journalRaw = await fs.readFile(path.join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf-8');
  const journal = JSON.parse(journalRaw) as {
    dialect: string;
    entries: Array<{ idx: number; tag: string }>;
  };

  assert.equal(journal.dialect, 'postgresql');
  assert.ok(journal.entries.length >= 1, 'Expected at least one migration entry in _journal.json');

  const firstEntry = journal.entries[0];
  const sqlFilePath = path.join(MIGRATIONS_DIR, `${firstEntry.tag}.sql`);
  const sqlText = await fs.readFile(sqlFilePath, 'utf-8');

  const expectedTables = [
    'users',
    'documents',
    'ocr_results',
    'land_records',
    'extracted_fields',
    'validation_results',
    'verification_history',
    'audit_logs',
    'system_settings',
  ];

  for (const tableName of expectedTables) {
    assert.match(
      sqlText,
      new RegExp(`CREATE TABLE "${tableName}"`),
      `Migration SQL must create table "${tableName}"`,
    );
  }

  const expectedIndexes = [
    'idx_documents_status',
    'idx_documents_created_at',
    'idx_land_records_survey',
    'idx_land_records_village',
    'idx_land_records_district',
    'idx_land_records_verification',
    'idx_land_records_validation',
    'idx_extracted_fields_record',
    'idx_validation_results_record',
    'idx_verification_history_record',
    'idx_audit_logs_created',
    'idx_audit_logs_entity',
  ];

  for (const indexName of expectedIndexes) {
    assert.match(
      sqlText,
      new RegExp(`CREATE INDEX "${indexName}"`),
      `Migration SQL must create index "${indexName}"`,
    );
  }

  const fkCount = (sqlText.match(/ADD CONSTRAINT "/g) ?? []).length;
  assert.equal(fkCount, 10, 'Expected all 10 foreign key constraints in initial migration SQL');

  const allMigrationSql = (
    await Promise.all(
      journal.entries.map((entry) => fs.readFile(path.join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf-8')),
    )
  ).join('\n');
  assert.match(allMigrationSql, /"token_version" integer DEFAULT 0 NOT NULL/);
  assert.match(allMigrationSql, /CREATE TABLE "rate_limits"/);
  assert.match(allMigrationSql, /"reset_at" timestamp with time zone NOT NULL/);
  assert.match(allMigrationSql, /CREATE INDEX "idx_rate_limits_reset_at"/);
  assert.match(allMigrationSql, /CREATE TABLE "document_jobs"/);
  assert.match(allMigrationSql, /CREATE INDEX "idx_document_jobs_claim"/);
  assert.match(allMigrationSql, /ALTER TABLE "land_records" ADD COLUMN "owner_relation" text/);
  assert.match(allMigrationSql, /ALTER TABLE "land_records" ADD COLUMN "buyer_name" text/);
});

test('isStartupMigrationsEnabled only enables startup migrations when BHOOMI_RUN_MIGRATIONS==="true"', () => {
  assert.equal(isStartupMigrationsEnabled({}), false);
  assert.equal(isStartupMigrationsEnabled({ BHOOMI_RUN_MIGRATIONS: '' }), false);
  assert.equal(isStartupMigrationsEnabled({ BHOOMI_RUN_MIGRATIONS: 'false' }), false);
  assert.equal(isStartupMigrationsEnabled({ BHOOMI_RUN_MIGRATIONS: '1' }), false);
  assert.equal(isStartupMigrationsEnabled({ BHOOMI_RUN_MIGRATIONS: 'TRUE' }), false);
  assert.equal(isStartupMigrationsEnabled({ BHOOMI_RUN_MIGRATIONS: 'true' }), true);
});

test('resolveMigrationDbConfig fails closed when credentials are missing and prefers SQL_ADMIN_USER', () => {
  assert.throws(() => resolveMigrationDbConfig({}), /SQL_HOST/);
  assert.throws(() => resolveMigrationDbConfig({ SQL_HOST: 'localhost' }), /SQL_DB_NAME/);
  assert.throws(
    () => resolveMigrationDbConfig({ SQL_HOST: 'localhost', SQL_DB_NAME: 'bhoomi' }),
    /SQL_ADMIN_USER/,
  );
  assert.throws(
    () =>
      resolveMigrationDbConfig({
        SQL_HOST: 'localhost',
        SQL_DB_NAME: 'bhoomi',
        SQL_USER: 'app_user',
      }),
    /SQL_ADMIN_PASSWORD/,
  );

  const fallbackConfig = resolveMigrationDbConfig({
    SQL_HOST: '127.0.0.1',
    SQL_DB_NAME: 'bhoomi_empty',
    SQL_USER: 'postgres',
    SQL_PASSWORD: 'test-password',
  });
  assert.equal(fallbackConfig.user, 'postgres');
  assert.equal(fallbackConfig.database, 'bhoomi_empty');

  const adminConfig = resolveMigrationDbConfig({
    SQL_HOST: '127.0.0.1',
    SQL_DB_NAME: 'bhoomi_empty',
    SQL_USER: 'app_user',
    SQL_PASSWORD: 'app-password',
    SQL_ADMIN_USER: 'ddl_admin',
    SQL_ADMIN_PASSWORD: 'admin-password',
    SQL_PORT: '5433',
  });
  assert.equal(adminConfig.user, 'ddl_admin');
  assert.equal(adminConfig.password, 'admin-password');
  assert.equal(adminConfig.port, 5433);
});

test('runDatabaseMigrations invokes Drizzle migrator with ./drizzle and fails closed on error', async () => {
  let seenFolder = '';
  let ended = false;
  const fakePool = {
    end: async () => {
      ended = true;
    },
  } as unknown as import('pg').Pool;

  await runDatabaseMigrations({
    pool: fakePool,
    migrateFn: (async (_db, config) => {
      seenFolder = typeof config === 'string' ? config : config.migrationsFolder;
    }) as typeof import('drizzle-orm/node-postgres/migrator').migrate,
  });

  assert.equal(seenFolder, MIGRATIONS_DIR);
  assert.equal(ended, false, 'Caller-supplied pool should not be ended by runDatabaseMigrations');

  await assert.rejects(
    () =>
      runDatabaseMigrations({
        pool: fakePool,
        migrateFn: (async () => {
          throw new Error('relation migration failed');
        }) as typeof import('drizzle-orm/node-postgres/migrator').migrate,
      }),
    /relation migration failed/,
  );
});
