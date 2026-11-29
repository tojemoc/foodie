import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isNewerVersion } from '../src/updates/check.ts';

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
});
