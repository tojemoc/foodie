import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMagicEmailHtml } from '../src/auth/magic.ts';

test('magic email has one app handoff link plus the visible passcode', () => {
  const html = buildMagicEmailHtml({
    appUrl: 'https://foodie.tjm.sk/auth/verify?token=abc123',
    code: '123456',
  });

  assert.equal((html.match(/<a\s/g) ?? []).length, 1);
  assert.match(html, /href="https:\/\/foodie\.tjm\.sk\/auth\/verify\?token=abc123"/);
  assert.match(html, />\s*123456\s*<\/p>/);
  assert.doesNotMatch(html, /foodie:\/\//);
  assert.doesNotMatch(html, /\/\?magic=/);
});
