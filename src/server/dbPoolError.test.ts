import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatPoolErrorDetail,
  handleIdlePoolError,
  isTransientIdleDisconnect,
} from '../db/index.ts';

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
