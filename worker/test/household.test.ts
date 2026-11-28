import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inventoryOwner, mergeItemsByVersion } from '../src/lib/kv.ts';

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

  it('falls back to personal when the household record is gone', async () => {
    const env = {
      FOODIE_KV: {
        get: async (key: string) =>
          key.startsWith('household:') ? null : { id: 'u3', household: 'ABC123' },
      },
    };
    assert.equal(await inventoryOwner(env as never, 'u3'), 'u3');
  });
});

const item = (id: string, updatedAt: string) =>
  ({ id, updatedAt, name: id, number: '', format: '', category: '', notes: '', color: '', emoji: '', createdAt: updatedAt }) as never;

describe('mergeItemsByVersion', () => {
  it('unions by id and keeps the newer updatedAt', () => {
    const merged = mergeItemsByVersion(
      [item('a', '2026-01-01T00:00:00Z'), item('b', '2026-01-02T00:00:00Z')],
      [item('a', '2026-01-03T00:00:00Z'), item('c', '2026-01-01T00:00:00Z')],
    );
    const byId = new Map(merged.map((c) => [c.id, c]));
    assert.deepEqual([...byId.keys()].sort(), ['a', 'b', 'c']);
    assert.equal(byId.get('a')!.updatedAt, '2026-01-03T00:00:00Z');
  });

  it('keeps the older stored version when incoming is stale', () => {
    const merged = mergeItemsByVersion(
      [item('a', '2026-01-05T00:00:00Z')],
      [item('a', '2026-01-01T00:00:00Z')],
    );
    assert.equal(merged[0]!.updatedAt, '2026-01-05T00:00:00Z');
  });
});
