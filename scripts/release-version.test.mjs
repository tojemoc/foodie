import assert from 'node:assert/strict';
import test from 'node:test';
import {
  latestProductionVersion,
  nextProductionVersion,
  nextStagingVersion,
  parseVersion,
} from './release-version.mjs';

test('uses the app version as the current release when no production tags exist', () => {
  assert.equal(latestProductionVersion([], '3.0.0'), '3.0.0');
  assert.equal(nextProductionVersion([], '3.0.0', 'patch'), '3.0.1');
});


test('uses legacy development store versions as the pre-release baseline', () => {
  const tags = ['development-v3.0.2-build2', 'development-v3.0.11-build11'];
  assert.equal(latestProductionVersion(tags, '3.0.0'), '3.0.11');
  assert.equal(nextProductionVersion(tags, '3.0.0', 'patch'), '3.0.12');
  assert.deepEqual(nextStagingVersion(tags, '3.0.0'), {
    baseVersion: '3.0.12',
    buildNumber: 1,
    version: '3.0.12-staging1',
  });
});

test('bumps production versions semantically', () => {
  const tags = ['v3.0.1'];
  assert.equal(nextProductionVersion(tags, '3.0.0', 'patch'), '3.0.2');
  assert.equal(nextProductionVersion(tags, '3.0.0', 'minor'), '3.1.0');
  assert.equal(nextProductionVersion(tags, '3.0.0', 'major'), '4.0.0');
});

test('ignores prerelease tags and compares numeric version parts', () => {
  const tags = ['v3.9.0', 'v3.10.0', 'v3.11.0-staging4', 'not-a-version'];
  assert.equal(latestProductionVersion(tags, '3.0.0'), '3.10.0');
});

test('never regresses below a legacy store version when production tags coexist', () => {
  const tags = ['v3.0.1', 'development-v3.0.11-build11'];
  assert.equal(latestProductionVersion(tags, '3.0.0'), '3.0.11');
  assert.equal(nextProductionVersion(tags, '3.0.0', 'patch'), '3.0.12');
});

test('keeps a higher app fallback version ahead of legacy store versions', () => {
  assert.equal(latestProductionVersion(['development-v3.0.11-build11'], '3.1.0'), '3.1.0');
});

test('numbers staging builds within the next patch base version', () => {
  const tags = [
    'v3.0.0',
    'v3.0.0-staging1',
    'v3.0.0-staging2',
    'v3.0.1',
    'v3.0.1-staging7',
  ];
  assert.deepEqual(nextStagingVersion(tags, '3.0.0'), {
    baseVersion: '3.0.2',
    buildNumber: 1,
    version: '3.0.2-staging1',
  });
});

test('continues staging build numbers within the selected base', () => {
  assert.deepEqual(nextStagingVersion(['v3.0.1-staging12'], '3.0.0'), {
    baseVersion: '3.0.1',
    buildNumber: 13,
    version: '3.0.1-staging13',
  });
});

test('rejects malformed versions and bump types', () => {
  assert.throws(() => parseVersion('3.0'), /Invalid MAJOR/);
  assert.throws(() => nextProductionVersion([], '3.0.0', 'hotfix'), /Invalid bump/);
});
