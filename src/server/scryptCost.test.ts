import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  DEFAULT_SCRYPT_COST,
  getScryptCost,
  hashPassword,
  SCRYPT_COST_ENV_VAR,
  verifyPassword,
} from './authService.ts';

test('scrypt cost override is ignored outside NODE_ENV=test and production keeps DEFAULT_SCRYPT_COST', async () => {
  // Production must ignore any test override env var
  assert.equal(
    getScryptCost({ NODE_ENV: 'production', [SCRYPT_COST_ENV_VAR]: '1024' }),
    DEFAULT_SCRYPT_COST,
  );
  assert.equal(DEFAULT_SCRYPT_COST, 16384);

  // Development and unset NODE_ENV must also ignore the override
  assert.equal(
    getScryptCost({ NODE_ENV: 'development', [SCRYPT_COST_ENV_VAR]: '1024' }),
    DEFAULT_SCRYPT_COST,
  );
  assert.equal(
    getScryptCost({ [SCRYPT_COST_ENV_VAR]: '1024' }),
    DEFAULT_SCRYPT_COST,
  );

  // Test environment honors valid power-of-two costs within bounds and rejects invalid values
  assert.equal(getScryptCost({ NODE_ENV: 'test', [SCRYPT_COST_ENV_VAR]: '4096' }), 4096);
  assert.equal(getScryptCost({ NODE_ENV: 'test', [SCRYPT_COST_ENV_VAR]: '1024' }), 1024);
  assert.equal(
    getScryptCost({ NODE_ENV: 'test', [SCRYPT_COST_ENV_VAR]: '512' }),
    DEFAULT_SCRYPT_COST,
  );
  assert.equal(
    getScryptCost({ NODE_ENV: 'test', [SCRYPT_COST_ENV_VAR]: '3000' }),
    DEFAULT_SCRYPT_COST,
  );
  assert.equal(
    getScryptCost({ NODE_ENV: 'test', [SCRYPT_COST_ENV_VAR]: 'abc' }),
    DEFAULT_SCRYPT_COST,
  );
  assert.equal(
    getScryptCost({ NODE_ENV: 'test', [SCRYPT_COST_ENV_VAR]: '131072' }),
    DEFAULT_SCRYPT_COST,
  );

  // End-to-end check: under NODE_ENV=production with BHOOMI_TEST_SCRYPT_COST=1024,
  // hashPassword/verifyPassword actually derive using N=16384 (production cost).
  const prevNodeEnv = process.env['NODE_ENV'];
  const prevOverride = process.env[SCRYPT_COST_ENV_VAR];
  try {
    process.env['NODE_ENV'] = 'production';
    process.env[SCRYPT_COST_ENV_VAR] = '1024';

    const pw = 'ProdCostVerification123!';
    const stored = await hashPassword(pw);
    const parts = stored.split('$');
    assert.equal(parts.length, 3);
    assert.equal(parts[0], 'scrypt');

    const [, salt, hexDigest] = parts;
    const expectedProdDigest = crypto
      .scryptSync(pw, salt, 64, { N: DEFAULT_SCRYPT_COST, maxmem: 32 * 1024 * 1024 })
      .toString('hex');
    assert.equal(hexDigest, expectedProdDigest);
    assert.equal(await verifyPassword(pw, stored), true);
    assert.equal(await verifyPassword('WrongPassword!', stored), false);
  } finally {
    if (prevNodeEnv === undefined) delete process.env['NODE_ENV'];
    else process.env['NODE_ENV'] = prevNodeEnv;
    if (prevOverride === undefined) delete process.env[SCRYPT_COST_ENV_VAR];
    else process.env[SCRYPT_COST_ENV_VAR] = prevOverride;
  }
});
