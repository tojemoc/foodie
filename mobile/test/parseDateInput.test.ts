import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatEuDate, parseDateInput } from '../src/items/types.ts';

describe('parseDateInput', () => {
  it('parses DD.MM.YYYY and D.M.YYYY to ISO', () => {
    assert.equal(parseDateInput('28.11.2026'), '2026-11-28');
    assert.equal(parseDateInput('6.6.2027'), '2027-06-06');
  });

  it('keeps accepting ISO input', () => {
    assert.equal(parseDateInput('2026-11-28'), '2026-11-28');
  });

  it('rejects impossible and malformed dates', () => {
    assert.equal(parseDateInput('31.02.2026'), null);
    assert.equal(parseDateInput('abc'), null);
    assert.equal(parseDateInput(''), null);
  });
});

describe('formatEuDate', () => {
  it('formats ISO to DD.MM.YYYY', () => {
    assert.equal(formatEuDate('2026-11-28'), '28.11.2026');
  });

  it('passes non-ISO values through', () => {
    assert.equal(formatEuDate('weird'), 'weird');
    assert.equal(formatEuDate(undefined), '');
  });
});
