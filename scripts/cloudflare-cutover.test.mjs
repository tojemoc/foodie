import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldCopyKvKey } from './cloudflare-cutover.mjs';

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
