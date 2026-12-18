import assert from 'node:assert/strict';
import test from 'node:test';
import { interpolateTemplate } from '../context/I18nContext.tsx';
import { enMessages } from '../i18n/en.ts';
import { hiMessages } from '../i18n/hi.ts';
import { mrMessages } from '../i18n/mr.ts';
import { LAND_FIELD_ORDER } from '../types/bhoomi.ts';

function extractPlaceholders(value: string): string[] {
  const matches = value.match(/\{(\w+)\}/g) ?? [];
  return [...new Set(matches)].sort();
}

test('all LAND_FIELD_ORDER fields have translation keys across locales', () => {
  for (const fieldName of LAND_FIELD_ORDER) {
    const key = `fields.${fieldName}` as keyof typeof enMessages;
    assert.ok(enMessages[key], `Missing enMessages key for ${key}`);
    assert.ok(hiMessages[key], `Missing hiMessages key for ${key}`);
    assert.ok(mrMessages[key], `Missing mrMessages key for ${key}`);
  }
});

test('en, hi, and mr locale dictionaries share identical keys, non-empty strings, and matching placeholders', () => {
  const enKeys = Object.keys(enMessages).sort();
  const hiKeys = Object.keys(hiMessages).sort();
  const mrKeys = Object.keys(mrMessages).sort();

  assert.deepEqual(hiKeys, enKeys, 'Hindi dictionary keys must match English keys');
  assert.deepEqual(mrKeys, enKeys, 'Marathi dictionary keys must match English keys');

  for (const key of enKeys as Array<keyof typeof enMessages>) {
    const enVal = enMessages[key];
    const hiVal = hiMessages[key];
    const mrVal = mrMessages[key];

    assert.equal(typeof enVal, 'string');
    assert.ok(enVal.trim().length > 0, `Empty en value for key ${key}`);
    assert.ok(hiVal.trim().length > 0, `Empty hi value for key ${key}`);
    assert.ok(mrVal.trim().length > 0, `Empty mr value for key ${key}`);

    const enVars = extractPlaceholders(enVal);
    assert.deepEqual(
      extractPlaceholders(hiVal),
      enVars,
      `Placeholder mismatch in hi for key ${key}`,
    );
    assert.deepEqual(
      extractPlaceholders(mrVal),
      enVars,
      `Placeholder mismatch in mr for key ${key}`,
    );
  }
});

test('interpolateTemplate replaces variable tokens and leaves unknown tokens intact', () => {
  assert.equal(
    interpolateTemplate('Page {page} of {totalPages} · {total} {itemsLabel}', {
      page: 2,
      totalPages: 5,
      total: 48,
      itemsLabel: 'records',
    }),
    'Page 2 of 5 · 48 records',
  );
  assert.equal(
    interpolateTemplate('Hello {missing}', { page: 1 }),
    'Hello {missing}',
  );
});
