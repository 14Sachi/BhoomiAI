import assert from 'node:assert/strict';
import test from 'node:test';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import {
  createExplicitDbError,
  formatDbConnectionError,
  formatDbErrorMessage,
  formatPoolErrorDetail,
  handleIdlePoolError,
  isTransientIdleDisconnect,
} from '../db/index.ts';
import { runDatabaseMigrations } from '../db/migrate.ts';

test('isTransientIdleDisconnect detects expected idle socket/shutdown errors', () => {
  assert.equal(
    isTransientIdleDisconnect(new Error('Connection terminated unexpectedly')),
    true,
  );
  assert.equal(
    isTransientIdleDisconnect(
      Object.assign(new Error('terminating connection due to administrator command'), {
        code: '57P01',
      }),
    ),
    true,
  );
  assert.equal(
    isTransientIdleDisconnect(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })),
    true,
  );
  assert.equal(
    isTransientIdleDisconnect(Object.assign(new Error('syntax error'), { code: '42601' })),
    false,
  );
  assert.equal(isTransientIdleDisconnect(null), false);
});

test('handleIdlePoolError logs concise warning for transient disconnects without dumping raw object properties', () => {
  const warnings: unknown[][] = [];
  const errors: unknown[][] = [];
  const logger = {
    warn: (...args: unknown[]) => warnings.push(args),
    error: (...args: unknown[]) => errors.push(args),
  };

  const errWithInternals = Object.assign(new Error('Connection terminated unexpectedly'), {
    _events: { error: () => {} },
    client: { password: 'should-never-be-logged' },
  });

  handleIdlePoolError(errWithInternals, logger);

  assert.equal(errors.length, 0);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.length, 1);
  const line = String(warnings[0]?.[0]);
  assert.match(line, /Connection terminated unexpectedly/);
  assert.doesNotMatch(line, /_events|should-never-be-logged/);
});

test('handleIdlePoolError logs sanitized single-line error for non-transient pool errors', () => {
  const warnings: unknown[][] = [];
  const errors: unknown[][] = [];
  const logger = {
    warn: (...args: unknown[]) => warnings.push(args),
    error: (...args: unknown[]) => errors.push(args),
  };

  const nonTransient = Object.assign(new Error('too many clients already'), {
    code: '53300',
    _events: { error: () => {} },
  });

  assert.equal(formatPoolErrorDetail(nonTransient), '53300: too many clients already');
  handleIdlePoolError(nonTransient, logger);

  assert.equal(warnings.length, 0);
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.length, 1);
  const line = String(errors[0]?.[0]);
  assert.match(line, /53300: too many clients already/);
  assert.doesNotMatch(line, /_events/);
});

test('formatDbConnectionError unwraps DrizzleQueryError and AggregateError without leaking secrets', () => {
  const connRefused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), {
    code: 'ECONNREFUSED',
  });
  const agg = new AggregateError([connRefused], '');
  const drizzleErr = new DrizzleQueryError('insert into users values ($1)', ['secret-pw'], agg);

  const missingEnvMsg = formatDbConnectionError(drizzleErr, {
    SQL_PASSWORD: 'super-secret-password-value',
  });
  assert.ok(missingEnvMsg);
  assert.match(missingEnvMsg, /Database connection failed/);
  assert.match(missingEnvMsg, /ECONNREFUSED/);
  assert.match(missingEnvMsg, /SQL_HOST, SQL_DB_NAME, SQL_USER/);
  assert.doesNotMatch(missingEnvMsg, /Failed query/);
  assert.doesNotMatch(missingEnvMsg, /super-secret-password-value/);
  assert.doesNotMatch(missingEnvMsg, /secret-pw/);

  const configuredMsg = formatDbConnectionError(drizzleErr, {
    SQL_HOST: '127.0.0.1',
    SQL_DB_NAME: 'bhoomiai',
    SQL_USER: 'postgres',
    SQL_PASSWORD: 'super-secret-password-value',
  });
  assert.ok(configuredMsg);
  assert.match(configuredMsg, /Database connection failed/);
  assert.match(configuredMsg, /PostgreSQL is running and reachable/);
  assert.doesNotMatch(configuredMsg, /Missing required environment variable/);
  assert.doesNotMatch(configuredMsg, /super-secret-password-value/);

  const syntaxErr = new DrizzleQueryError(
    'select bad syntax',
    [],
    Object.assign(new Error('syntax error at or near "bad"'), { code: '42601' }),
  );
  assert.equal(formatDbConnectionError(syntaxErr, {}), null);
  assert.equal(formatDbErrorMessage(syntaxErr, {}), syntaxErr.message);

  const explicitErr = createExplicitDbError(drizzleErr, {});
  assert.match(explicitErr.message, /Database connection failed/);
  assert.equal(explicitErr.cause, drizzleErr);
});

test('runDatabaseMigrations surfaces explicit connection error instead of Drizzle Failed query', async () => {
  const fakePool = {
    end: async () => {},
  } as unknown as import('pg').Pool;

  await assert.rejects(
    () =>
      runDatabaseMigrations({
        pool: fakePool,
        env: {},
        migrateFn: (async () => {
          const root = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), {
            code: 'ECONNREFUSED',
          });
          throw new DrizzleQueryError('CREATE SCHEMA IF NOT EXISTS "drizzle"', [], root);
        }) as typeof import('drizzle-orm/node-postgres/migrator').migrate,
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /Database connection failed/);
      assert.match(err.message, /ECONNREFUSED/);
      assert.doesNotMatch(err.message, /Failed query/);
      return true;
    },
  );
});
