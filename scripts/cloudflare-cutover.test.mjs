import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeErrorMessage, shouldCopyKvKey } from './cloudflare-cutover.mjs';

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

test('sanitizes bearer and configured API tokens from error output', () => {
  process.env.CLOUDFLARE_API_TOKEN = 'secret-token';
  const message = sanitizeErrorMessage(new Error('Bearer secret-token failed'));
  assert.equal(message.includes('secret-token'), false);
  assert.match(message, /\[redacted\]/);
  delete process.env.CLOUDFLARE_API_TOKEN;
});
