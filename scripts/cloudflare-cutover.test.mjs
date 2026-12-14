import assert from 'node:assert/strict';
import test from 'node:test';
import { copySnapshotEqual, hasMinimumTtl, reconciliationPlan, redactDiagnosticPath, shouldCopyKvKey } from './cloudflare-cutover.mjs';

test('copies persistent account and inventory keys', () => {
  for (const key of ['user:u1', 'email:a@example.com', 'prefs:u1', 'items:u1', 'household:ABC', 'pushsub:u1:abc']) {
    assert.equal(shouldCopyKvKey(key), true);
  }
});

test('skips transient authentication credential and rate-limit keys', () => {
  for (const key of ['magiclink:token', 'magiccode:a@example.com:123456', 'magicfail:ip:a%40example.com:1', 'challenge:token']) {
    assert.equal(shouldCopyKvKey(key), false);
  }
});

test('redacts credential-bearing KV key paths from diagnostics', () => {
  assert.equal(
    redactDiagnosticPath('/accounts/a/storage/kv/namespaces/n/values/user%3Aada%40example.com?x=1'),
    '/accounts/a/storage/kv/namespaces/n/values/[redacted]?x=1',
  );
});

test('requires more than sixty seconds of remaining KV TTL', () => {
  assert.equal(hasMinimumTtl(undefined, 1000), true);
  assert.equal(hasMinimumTtl(1061, 1000), true);
  assert.equal(hasMinimumTtl(1060, 1000), false);
  assert.equal(hasMinimumTtl(1000, 1000), false);
});

test('compares only persistent snapshot entries independent of order and metadata key order', () => {
  const before = [
    { key: 'magiclink:token', value: 'transient' },
    { key: 'user:u1', value: '{"id":"u1"}', metadata: { b: 2, a: 1 } },
    { key: 'items:u1', value: '[]' },
  ];
  const after = [
    { key: 'items:u1', value: '[]' },
    { key: 'user:u1', value: '{"id":"u1"}', metadata: { a: 1, b: 2 } },
    { key: 'magiclink:token', value: 'changed-transient' },
  ];
  assert.equal(copySnapshotEqual(before, after), true);
});

test('detects persistent writes during the KV copy', () => {
  const before = [{ key: 'items:u1', value: '[]' }];
  assert.equal(copySnapshotEqual(before, [{ key: 'items:u1', value: '[{"id":"late"}]' }]), false);
  assert.equal(copySnapshotEqual(before, []), false);
  assert.equal(copySnapshotEqual(before, [...before, { key: 'prefs:u2', value: '{}' }]), false);
});

test('ignores keys that naturally expired before snapshot comparison', () => {
  const before = [
    { key: 'userwritefence:u1', value: '1', expiration: 1050 },
    { key: 'items:u1', value: '[]' },
  ];
  assert.equal(copySnapshotEqual(before, [{ key: 'items:u1', value: '[]' }], 1100), true);
  assert.equal(copySnapshotEqual(before, [{ key: 'items:u1', value: '[]' }], 1000), false);
});

test('reconciles only tracked migration writes while preserving untouched production keys', () => {
  const baseline = [
    { key: 'items:u1', value: 'original', metadata: { b: 2, a: 1 } },
    { key: 'items:legacy', value: 'legacy-only' },
  ];
  const current = [
    { key: 'items:u1', value: 'overwritten', metadata: { a: 1, b: 2 } },
    { key: 'items:legacy', value: 'legacy-only' },
    { key: 'items:deleted-in-staging', value: 'migration-write' },
    { key: 'items:untracked-production-write', value: 'keep' },
  ];

  const plan = reconciliationPlan(baseline, current, 1000, ['items:u1', 'items:deleted-in-staging']);
  assert.deepEqual(plan.writes, [{ key: 'items:u1', value: 'original', metadata: { b: 2, a: 1 } }]);
  assert.deepEqual(plan.deletes, ['items:deleted-in-staging']);
});

test('treats nearly expired baseline keys as absent during reconciliation', () => {
  const baseline = [{ key: 'userwritefence:u1', value: '1', expiration: 1199 }];
  const current = [{ key: 'userwritefence:u1', value: 'copied', expiration: 1199 }];
  const plan = reconciliationPlan(baseline, current, 1100, ['userwritefence:u1']);
  assert.deepEqual(plan.writes, []);
  assert.deepEqual(plan.deletes, ['userwritefence:u1']);
});

test('restores baseline keys with more than the copy safety margin remaining', () => {
  const baseline = [{ key: 'userwritefence:u1', value: '1', expiration: 1221 }];
  const plan = reconciliationPlan(baseline, [], 1100, ['userwritefence:u1']);
  assert.deepEqual(plan.writes, baseline);
  assert.deepEqual(plan.deletes, []);
});
