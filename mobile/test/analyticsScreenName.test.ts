import assert from 'node:assert/strict';
import test from 'node:test';
import { analyticsScreenName } from '../src/analytics/screenName.ts';

test('analytics screen names use route patterns without private values', () => {
  assert.equal(analyticsScreenName(['(tabs)']), '/');
  assert.equal(analyticsScreenName(['(tabs)', 'index']), '/');
  assert.equal(analyticsScreenName(['(tabs)', 'add']), '/add');
  assert.equal(analyticsScreenName(['auth', 'verify']), '/auth/verify');
  assert.equal(analyticsScreenName(['item', '[id]']), '/item/[id]');
});
