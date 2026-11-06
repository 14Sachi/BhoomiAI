/**
 * BhoomiAI - Security & Integrity Test Runner
 * Executes the full test suite and reports exact test counts and pass rates.
 */

import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function runAllTests() {
  console.log('===========================================================');
  console.log('  BhoomiAI Government Edition: Security & Audit Test Suite');
  console.log('===========================================================');

  const testFile = path.resolve(__dirname, '../tests/suite.test.ts');

  const testStream = run({
    files: [testFile],
    concurrency: 1,
  });

  testStream.compose(spec).pipe(process.stdout);

  let passedCount = 0;
  let failedCount = 0;

  for await (const event of testStream) {
    if (event.type === 'test:pass') {
      passedCount++;
    } else if (event.type === 'test:fail') {
      failedCount++;
    }
  }

  console.log('\n-----------------------------------------------------------');
  console.log(`Test Execution Summary: ${passedCount} passed, ${failedCount} failed.`);
  console.log('-----------------------------------------------------------');

  if (failedCount > 0) {
    process.exit(1);
  }
}

runAllTests().catch((err) => {
  console.error('Test runner execution failed:', err);
  process.exit(1);
});
