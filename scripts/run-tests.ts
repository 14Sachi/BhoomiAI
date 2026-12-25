import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEST_DIRS = ['src/pipeline', 'src/server'];
const DEFAULT_TEST_SCRYPT_COST = '4096';

// Schedule heaviest integration/OCR suites first (LPT) to minimize tail idle time
const PRIORITY_ORDER = [
  'pipeline.test.ts',
  'authGuards.integration.test.ts',
  'authProvisioning.test.ts',
  'storageProvider.test.ts',
  'ocrRerun.test.ts',
  'documentQueue.test.ts',
  'forgotPassword.test.ts',
  'sessionPersistence.test.ts',
  'routesModules.test.ts',
  'tableDocumentQueue.test.ts',
  'rateLimiter.test.ts',
];

function collectTestFiles(): string[] {
  const files: string[] = [];
  for (const dir of TEST_DIRS) {
    const absDir = path.resolve(process.cwd(), dir);
    if (!fs.existsSync(absDir)) continue;
    for (const entry of fs.readdirSync(absDir).sort()) {
      if (entry.endsWith('.test.ts')) {
        files.push(path.join(dir, entry));
      }
    }
  }
  const rank = (filePath: string): number => {
    const idx = PRIORITY_ORDER.indexOf(path.basename(filePath));
    return idx === -1 ? PRIORITY_ORDER.length : idx;
  };
  return files.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

const extraArgs = process.argv.slice(2);
const testFiles = extraArgs.some((arg) => arg.endsWith('.test.ts')) ? [] : collectTestFiles();

const env: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_ENV: process.env['NODE_ENV'] || 'test',
};

if ((env['NODE_ENV'] || '').trim().toLowerCase() === 'test' && !env['BHOOMI_TEST_SCRYPT_COST']) {
  env['BHOOMI_TEST_SCRYPT_COST'] = DEFAULT_TEST_SCRYPT_COST;
}

const hasConcurrencyFlag = extraArgs.some(
  (arg) => arg === '--test-concurrency' || arg.startsWith('--test-concurrency='),
);
const concurrency =
  typeof os.availableParallelism === 'function'
    ? Math.max(1, os.availableParallelism())
    : Math.max(1, os.cpus().length);

const nodeArgs = [
  '--import',
  'tsx',
  '--test',
  ...(hasConcurrencyFlag ? [] : [`--test-concurrency=${concurrency}`]),
  ...extraArgs,
  ...testFiles,
];

const child = spawn(process.execPath, nodeArgs, {
  stdio: 'inherit',
  env,
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});

child.on('error', (err) => {
  console.error('Failed to start test runner:', err);
  process.exit(1);
});
