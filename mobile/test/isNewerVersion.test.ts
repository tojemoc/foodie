import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  UPDATE_FALLBACK_URL,
  checkForUpdate,
  isNewerVersion,
} from '../src/updates/check.ts';

describe('isNewerVersion', () => {
  it('flags strictly greater remote versions', () => {
    assert.equal(isNewerVersion('3.0.7', '3.0.0'), true);
    assert.equal(isNewerVersion('3.1.0', '3.0.7'), true);
    assert.equal(isNewerVersion('4.0.0', '3.9.9'), true);
  });

  it('ignores equal or older remote versions', () => {
    assert.equal(isNewerVersion('3.0.7', '3.0.7'), false);
    assert.equal(isNewerVersion('3.0.0', '3.0.7'), false);
    assert.equal(isNewerVersion('2.9.9', '3.0.0'), false);
  });

  it('treats missing components as zero', () => {
    assert.equal(isNewerVersion('3.1', '3.0.7'), true);
    assert.equal(isNewerVersion('3.0.7', '3.0'), true);
    assert.equal(isNewerVersion('3.0', '3.0.0'), false);
  });

  it('rejects malformed versions', () => {
    assert.equal(isNewerVersion('4.invalid', '3.0.0'), false);
    assert.equal(isNewerVersion('3.0.7', '3.x'), false);
    assert.equal(isNewerVersion('v4', '3.0.0'), false);
    assert.equal(isNewerVersion('', '3.0.0'), false);
  });
});

describe('checkForUpdate', () => {
  const originalFetch = globalThis.fetch;
  const feed = (body: unknown) => {
    globalThis.fetch = (async () => ({
      json: async () => body,
    })) as unknown as typeof fetch;
  };
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('returns version and a valid http(s) pagesUrl for a newer feed', async () => {
    feed({ version: '3.0.8', pagesUrl: 'https://example.com/install/' });
    assert.deepEqual(await checkForUpdate('3.0.0'), {
      version: '3.0.8',
      url: 'https://example.com/install/',
    });
  });

  it('falls back on empty, invalid, or unsupported-scheme pagesUrl', async () => {
    for (const bad of ['', 'notaurl', 'javascript:alert(1)', 'foodie://x', 42]) {
      feed({ version: '3.0.8', pagesUrl: bad });
      assert.equal((await checkForUpdate('3.0.0'))?.url, UPDATE_FALLBACK_URL);
    }
  });

  it('returns null for malformed versions or non-newer feeds', async () => {
    feed({ version: '4.invalid' });
    assert.equal(await checkForUpdate('3.0.0'), null);
    feed({ version: '3.0.0' });
    assert.equal(await checkForUpdate('3.0.0'), null);
    feed('oops');
    assert.equal(await checkForUpdate('3.0.0'), null);
  });

  it('returns null when the fetch fails', async () => {
    globalThis.fetch = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    assert.equal(await checkForUpdate('3.0.0'), null);
  });
});
