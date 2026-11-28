import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inventoryOwner } from '../src/lib/kv.ts';

const envWithUser = (user: unknown) => ({
  FOODIE_KV: { get: async () => user },
});

describe('inventoryOwner', () => {
  it('resolves household members to the shared hh: owner', async () => {
    const env = envWithUser({ id: 'u1', household: 'K7P2QX' });
    assert.equal(await inventoryOwner(env as never, 'u1'), 'hh:K7P2QX');
  });

  it('falls back to the userId for solo users', async () => {
    const env = envWithUser({ id: 'u2' });
    assert.equal(await inventoryOwner(env as never, 'u2'), 'u2');
  });

  it('falls back to the userId when the user record is missing', async () => {
    const env = envWithUser(null);
    assert.equal(await inventoryOwner(env as never, 'ghost'), 'ghost');
  });
});
