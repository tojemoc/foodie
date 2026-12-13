import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { issueToken } from '../src/auth/jwt.ts';
import {
  createHousehold,
  deleteHouseholdByCreator,
  joinHousehold,
  leaveHousehold,
} from '../src/household.ts';
import { getItems as getItemsEndpoint, setItems as setItemsEndpoint } from '../src/items.ts';
import { copyInventory, inventoryOwner, mergeItemsByVersion, putItems } from '../src/lib/kv.ts';
import type { User } from '../src/types.ts';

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


class MemoryKV {
  data = new Map<string, string>();

  async get(key: string, type?: string) {
    const value = this.data.get(key);
    if (value === undefined) return null;
    return type === 'json' ? JSON.parse(value) : value;
  }

  async put(key: string, value: string) {
    this.data.set(key, value);
  }

  async delete(key: string) {
    this.data.delete(key);
  }

  async list({ prefix }: { prefix: string }) {
    return {
      keys: [...this.data.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name })),
      list_complete: true,
    };
  }
}

class GatedFenceKV extends MemoryKV {
  releaseFence!: () => void;
  fenceGate = new Promise<void>((resolve) => {
    this.releaseFence = resolve;
  });
  fenceSeen = false;

  override async get(key: string, type?: string) {
    if (key === 'userwritefence:u1' && !this.fenceSeen) {
      this.fenceSeen = true;
      await this.fenceGate;
    }
    return super.get(key, type);
  }
}

function envWith(kv: MemoryKV) {
  return { FOODIE_KV: kv, JWT_SECRET: 'test-secret' } as never;
}

function seed(kv: MemoryKV, key: string, value: unknown) {
  kv.data.set(key, typeof value === 'string' ? value : JSON.stringify(value));
}

function importedBackupKey(code: string, id: string, updatedAt: string): string {
  return `hhimported:u1:${code}:${encodeURIComponent(id)}:${encodeURIComponent(updatedAt)}`;
}

function importedVersionRecorded(kv: MemoryKV, code: string, id: string, updatedAt: string): boolean {
  const prefix = `hhimported:u1:${code}:`;
  for (const [key, value] of kv.data) {
    if (!key.startsWith(prefix)) continue;
    if (key.slice(prefix.length).startsWith('#batch:')) {
      const rows = JSON.parse(value) as Array<{ id: string; updatedAt: string }>;
      if (rows.some((row) => row.id === id && row.updatedAt === updatedAt)) return true;
    } else if (key === importedBackupKey(code, id, updatedAt)) {
      return true;
    }
  }
  return false;
}

const householdUser: User = {
  id: 'u1',
  username: 'jakub',
  email: 'jakub@example.com',
  createdAt: '2026-01-01T00:00:00.000Z',
};

describe('household inventory ownership', () => {
  it('moves the creator inventory into the new household and retains a personal backup', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'items:u1', [item('milk', '2026-01-01T00:00:00Z')]);
    seed(kv, 'tombstones:u1', []);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await createHousehold(new Request('https://worker.test/household/create', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    assert.equal(res.status, 200);
    const storedUser = JSON.parse(kv.data.get('user:u1')!) as User;
    const owner = storedUser.household!;
    assert.match(owner, /^[A-Z2-9]{6}$/);
    assert.deepEqual(
      (JSON.parse(kv.data.get(`items:hh:${owner}`)!) as Array<{ id: string }>).map((i) => i.id),
      ['milk'],
    );
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).map((i) => i.id),
      ['milk'],
    );
    assert.equal(kv.data.has('cards:u1'), false);
    assert.deepEqual(JSON.parse(kv.data.get('tombstones:u1')!), []);
  });



  it('checkpoints a large import with one resumable batch record', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'items:u1', Array.from({ length: 1001 }, (_, index) =>
      item(`item-${index}`, '2026-01-01T00:00:00Z'),
    ));
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await createHousehold(new Request('https://worker.test/household/create', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    assert.equal(res.status, 200);
    const { household } = await res.json() as { household: { code: string } };
    const checkpointKeys = [...kv.data.keys()].filter((key) =>
      key.startsWith(`hhimported:u1:${household.code}:`),
    );
    assert.equal(checkpointKeys.length, 1);
    assert.equal(checkpointKeys[0]!.includes(':#batch:'), true);
    assert.equal(
      importedVersionRecorded(kv, household.code, 'item-1000', '2026-01-01T00:00:00Z'),
      true,
    );
  });

  it('still imports a genuinely late personal write that was not checkpointed', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'items:u1', [item('milk', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const created = await createHousehold(new Request('https://worker.test/household/create', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }), env);
    const { household } = await created.json() as { household: { code: string } };
    seed(kv, 'items:u1', [
      item('milk', '2026-01-01T00:00:00Z'),
      item('late-write', '2026-01-02T00:00:00Z'),
    ]);

    const res = await getItemsEndpoint(new Request('https://worker.test/items', {
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    assert.equal(res.status, 200);
    const body = await res.json() as { items: Array<{ id: string }> };
    assert.deepEqual(body.items.map((i) => i.id).sort(), ['late-write', 'milk']);
    assert.equal(
      importedVersionRecorded(kv, household.code, 'late-write', '2026-01-02T00:00:00Z'),
      true,
    );
  });

  it('does not replay an imported backup after its household deletion tombstone expires', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'items:u1', [item('milk', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const created = await createHousehold(new Request('https://worker.test/household/create', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }), env);
    const { household } = await created.json() as { household: { code: string } };
    // A newer imported version also suppresses the older retained backup copy.
    seed(kv, importedBackupKey(household.code, 'milk', '2026-01-02T00:00:00Z'), '1');
    const expired = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    seed(kv, `items:hh:${household.code}`, []);
    seed(kv, `tombstones:hh:${household.code}`, [{ id: 'milk', deletedAt: expired }]);

    const res = await getItemsEndpoint(new Request('https://worker.test/items', {
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    assert.equal(res.status, 200);
    const body = await res.json() as { items: Array<{ id: string }> };
    assert.deepEqual(body.items, []);
    assert.deepEqual(JSON.parse(kv.data.get(`items:hh:${household.code}`)!), []);
    assert.deepEqual(JSON.parse(kv.data.get('items:u1')!), []);
    assert.equal(
      importedVersionRecorded(kv, household.code, 'milk', '2026-01-02T00:00:00Z'),
      true,
    );
  });

  it('does not reactivate an imported backup when leaving with a copy after tombstone expiry', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'items:u1', [item('milk', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const created = await createHousehold(new Request('https://worker.test/household/create', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }), env);
    const { household } = await created.json() as { household: { code: string } };
    const expired = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    seed(kv, `items:hh:${household.code}`, []);
    seed(kv, `tombstones:hh:${household.code}`, [{ id: 'milk', deletedAt: expired }]);

    const res = await leaveHousehold(new Request('https://worker.test/household/leave', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ copy: true }),
    }), env);

    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(kv.data.get('items:u1')!), []);
  });

  it('keeps an unimported personal write when leaving with a copy', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'items:u1', [item('milk', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const created = await createHousehold(new Request('https://worker.test/household/create', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }), env);
    const { household } = await created.json() as { household: { code: string } };
    const expired = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    seed(kv, `items:hh:${household.code}`, []);
    seed(kv, `tombstones:hh:${household.code}`, [{ id: 'milk', deletedAt: expired }]);
    seed(kv, 'items:u1', [
      item('milk', '2026-01-01T00:00:00Z'),
      item('late-write', '2026-01-02T00:00:00Z'),
    ]);

    const res = await leaveHousehold(new Request('https://worker.test/household/leave', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ copy: true }),
    }), env);

    assert.equal(res.status, 200);
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).map((i) => i.id),
      ['late-write'],
    );
  });

  it('removes checkpointed backups on no-copy leave after tombstone expiry but keeps new writes', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'items:u1', [item('milk', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const created = await createHousehold(new Request('https://worker.test/household/create', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }), env);
    const { household } = await created.json() as { household: { code: string } };
    seed(kv, 'items:u1', [
      item('milk', '2026-01-01T00:00:00Z'),
      item('late-write', '2026-01-02T00:00:00Z'),
    ]);
    const expired = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    seed(kv, `items:hh:${household.code}`, []);
    seed(kv, `tombstones:hh:${household.code}`, [{ id: 'milk', deletedAt: expired }]);

    const res = await leaveHousehold(new Request('https://worker.test/household/leave', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ copy: false }),
    }), env);

    assert.equal(res.status, 200);
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).map((i) => i.id),
      ['late-write'],
    );
    const tombstones = JSON.parse(kv.data.get('tombstones:u1')!) as Array<{ id: string; householdLeave?: boolean; purged?: boolean }>;
    assert.equal(tombstones.some((t) => t.id === 'milk'), false);
    assert.equal(tombstones.some((t) => t.id === 'late-write'), false);
  });

  it('keeps a newer same-id personal write racing checkpointed backup cleanup', async () => {
    class RacingKV extends MemoryKV {
      armed = false;
      raced = false;

      override async get(key: string, type?: string) {
        const value = await super.get(key, type);
        if (this.armed && key === 'items:u1' && !this.raced) {
          this.raced = true;
          seed(this, key, [item('milk', '2026-01-03T00:00:00Z')]);
        }
        return value;
      }
    }
    const kv = new RacingKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'items:u1', [item('milk', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const created = await createHousehold(new Request('https://worker.test/household/create', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }), env);
    const { household } = await created.json() as { household: { code: string } };
    seed(kv, 'items:u1', [item('milk', '2026-01-01T00:00:00Z')]);
    const expired = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    seed(kv, `items:hh:${household.code}`, []);
    seed(kv, `tombstones:hh:${household.code}`, [{ id: 'milk', deletedAt: expired }]);

    kv.armed = true;
    const res = await leaveHousehold(new Request('https://worker.test/household/leave', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ copy: false }),
    }), env);

    assert.equal(res.status, 200);
    assert.equal(kv.raced, true);
    const items = JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string; updatedAt: string }>;
    assert.deepEqual(items.map((i) => [i.id, i.updatedAt]), [['milk', '2026-01-03T00:00:00Z']]);
  });

  it('reimports an active personal kept copy after leaving and rejoining', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'items:u1', [item('milk', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const created = await createHousehold(new Request('https://worker.test/household/create', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }), env);
    const { household } = await created.json() as { household: { code: string } };
    seed(kv, `hhmember:${household.code}:u2`, '1');
    const leave = await leaveHousehold(new Request('https://worker.test/household/leave', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ copy: true }),
    }), env);
    assert.equal(leave.status, 200);

    const expired = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    seed(kv, `items:hh:${household.code}`, []);
    seed(kv, `tombstones:hh:${household.code}`, [{ id: 'milk', deletedAt: expired }]);
    const rejoin = await joinHousehold(new Request('https://worker.test/household/join', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: household.code }),
    }), env);

    assert.equal(rejoin.status, 200);
    assert.deepEqual(
      (JSON.parse(kv.data.get(`items:hh:${household.code}`)!) as Array<{ id: string }>).map((i) => i.id),
      ['milk'],
    );
  });

  it('retires backup markers when a copy-back leave retry finds the household gone', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'leavecleanup:u1', { code: 'ABC123', copy: true });
    const marker = importedBackupKey('ABC123', 'milk', '2026-01-01T00:00:00Z');
    seed(kv, marker, '1');
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await leaveHousehold(new Request('https://worker.test/household/leave', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ copy: true }),
    }), env);

    assert.equal(res.status, 200);
    assert.equal(kv.data.has(marker), false);
    assert.equal(kv.data.has('leavecleanup:u1'), false);
  });

  it('makes both members see the union of their former personal inventories', async () => {
    const kv = new MemoryKV();
    const secondUser: User = {
      id: 'u2',
      username: 'member',
      email: 'member@example.com',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'user:u2', secondUser);
    seed(kv, 'items:u1', [item('creator-item', '2026-01-01T00:00:00Z')]);
    seed(kv, 'items:u2', [item('member-item', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const creatorToken = await issueToken('u1', env);
    const memberToken = await issueToken('u2', env);

    const created = await createHousehold(new Request('https://worker.test/household/create', {
      method: 'POST',
      headers: { Authorization: `Bearer ${creatorToken}` },
    }), env);
    const { household } = await created.json() as { household: { code: string } };
    const joined = await joinHousehold(new Request('https://worker.test/household/join', {
      method: 'POST',
      headers: { Authorization: `Bearer ${memberToken}` },
      body: JSON.stringify({ code: household.code }),
    }), env);
    assert.equal(joined.status, 200);

    for (const token of [creatorToken, memberToken]) {
      const res = await getItemsEndpoint(new Request('https://worker.test/items', {
        headers: { Authorization: `Bearer ${token}` },
      }), env);
      const body = await res.json() as { items: Array<{ id: string }> };
      assert.deepEqual(body.items.map((i) => i.id).sort(), ['creator-item', 'member-item']);
    }
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).map((i) => i.id),
      ['creator-item'],
    );
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u2')!) as Array<{ id: string }>).map((i) => i.id),
      ['member-item'],
    );
  });
  it('honors leave without copying and deletes the inventory of an empty household', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await leaveHousehold(new Request('https://worker.test/household/leave', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ copy: false }),
    }), env);

    assert.equal(res.status, 200);
    assert.equal((JSON.parse(kv.data.get('user:u1')!) as User).household, undefined);
    assert.equal(kv.data.has('items:u1'), false);
    assert.equal(kv.data.has('household:ABC123'), false);
    assert.equal(kv.data.has('items:hh:ABC123'), false);
    const personalTombstones = JSON.parse(kv.data.get('tombstones:u1')!) as Array<{ id: string; purged?: boolean }>;
    assert.deepEqual(personalTombstones.map((t) => [t.id, t.purged]), [['shared', true]]);

    // A stale signed-in device may still hold the old shared cache. Its next push
    // must lose to the purge tombstone instead of recreating a personal copy.
    await putItems(env, 'u1', [item('shared', '2026-01-02T00:00:00Z')]);
    assert.deepEqual(JSON.parse(kv.data.get('items:u1') ?? '[]'), []);
    await putItems(env, 'u1', [item('shared', '2026-01-02T00:00:00Z')], []);
    assert.deepEqual(JSON.parse(kv.data.get('items:u1') ?? '[]'), []);
    const retained = JSON.parse(kv.data.get('tombstones:u1')!) as Array<{ id: string; householdLeave?: boolean }>;
    assert.equal(retained.find((t) => t.id === 'shared')?.householdLeave, true);
  });

  it('removes only suppressed personal items when applying leave markers', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u2' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'hhmember:ABC123:u2', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    seed(kv, 'tombstones:hh:ABC123', [
      { id: 'deleted-shared', deletedAt: new Date().toISOString() },
    ]);
    seed(kv, 'items:u1', [
      item('shared', '2026-01-01T00:00:00Z'),
      item('deleted-shared', '2026-01-01T00:00:00Z'),
      item('personal', '2026-01-01T00:00:00Z'),
    ]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await leaveHousehold(new Request('https://worker.test/household/leave', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ copy: false }),
    }), env);

    assert.equal(res.status, 200);
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).map((i) => i.id),
      ['personal'],
    );
    const tombstones = JSON.parse(kv.data.get('tombstones:u1')!) as Array<{ id: string; householdLeave?: boolean }>;
    assert.equal(tombstones.find((t) => t.id === 'shared')?.householdLeave, true);
  });

  it('lets the creator delete a household after copying its final inventory to every member', async () => {
    const kv = new MemoryKV();
    const secondUser: User = {
      id: 'u2',
      username: 'member',
      email: 'member@example.com',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'user:u2', { ...secondUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'hhmember:ABC123:u2', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await deleteHouseholdByCreator(new Request('https://worker.test/household/delete', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    assert.equal(res.status, 200);
    for (const userId of ['u1', 'u2']) {
      assert.deepEqual(
        (JSON.parse(kv.data.get(`items:${userId}`)!) as Array<{ id: string }>).map((i) => i.id),
        ['shared'],
      );
      assert.equal((JSON.parse(kv.data.get(`user:${userId}`)!) as User).household, undefined);
      assert.equal(kv.data.has(`hhmember:ABC123:${userId}`), false);
    }
    assert.equal(kv.data.has('household:ABC123'), false);
    assert.equal(kv.data.has('items:hh:ABC123'), false);
    assert.equal(kv.data.has('deletehouseholdcleanup:u1'), false);
  });

  it('delivers shared items despite obsolete personal leave-suppression markers', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'user:u2', {
      id: 'u2',
      username: 'member',
      email: 'member@example.com',
      createdAt: '2026-01-01T00:00:00.000Z',
      household: 'ABC123',
    });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'hhmember:ABC123:u2', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const deletedAt = new Date().toISOString();
    seed(kv, 'tombstones:u2', [
      {
        id: 'shared',
        deletedAt,
        purged: true,
        householdLeave: true,
      },
      { id: 'ordinary-delete', deletedAt },
    ]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await deleteHouseholdByCreator(new Request('https://worker.test/household/delete', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    assert.equal(res.status, 200);
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u2')!) as Array<{ id: string }>).map((i) => i.id),
      ['shared'],
    );
    const tombstones = JSON.parse(kv.data.get('tombstones:u2')!) as Array<{ id: string; householdLeave?: boolean }>;
    assert.equal(tombstones.some((t) => t.id === 'shared' && t.householdLeave), false);
    assert.equal(tombstones.some((t) => t.id === 'ordinary-delete'), true);
  });

  it('resumes household deletion from persisted cleanup after membership was detached', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'deletehouseholdcleanup:u1', {
      code: 'ABC123',
      createdBy: 'u1',
      memberIds: ['u1'],
    });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await deleteHouseholdByCreator(new Request('https://worker.test/household/delete', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    assert.equal(res.status, 200);
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).map((i) => i.id),
      ['shared'],
    );
    assert.equal(kv.data.has('household:ABC123'), false);
    assert.equal(kv.data.has('items:hh:ABC123'), false);
    assert.equal(kv.data.has('deletehouseholdcleanup:u1'), false);
  });
  it('rejects household deletion by a non-creator', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u2' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await deleteHouseholdByCreator(new Request('https://worker.test/household/delete', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    assert.equal(res.status, 403);
    assert.equal(kv.data.has('household:ABC123'), true);
    assert.equal(kv.data.has('items:hh:ABC123'), true);
    assert.equal(kv.data.has('items:u1'), false);
  });
  it('does not let leave suppression tombstones delete shared items after rejoining', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u2' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'hhmember:ABC123:u2', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const leave = await leaveHousehold(new Request('https://worker.test/household/leave', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ copy: false }),
    }), env);
    assert.equal(leave.status, 200);
    assert.equal(kv.data.has('household:ABC123'), true);
    assert.equal(kv.data.has('items:hh:ABC123'), true);

    const rejoin = await joinHousehold(new Request('https://worker.test/household/join', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ code: 'ABC123' }),
    }), env);
    assert.equal(rejoin.status, 200);
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:hh:ABC123')!) as Array<{ id: string }>).map((i) => i.id),
      ['shared'],
    );
    const sharedTombstones = JSON.parse(kv.data.get('tombstones:hh:ABC123') ?? '[]') as Array<{ householdLeave?: boolean }>;
    assert.equal(sharedTombstones.some((t) => t.householdLeave), false);

    // Even if an older signed-in device still carries the suppression marker, the
    // items write boundary must not let it enter the rejoined household.
    const post = await setItemsEndpoint(new Request('https://worker.test/items', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        items: [item('shared', '2026-01-02T00:00:00Z')],
        tombstones: [{
          id: 'shared',
          deletedAt: '2026-01-02T00:00:00Z',
          purged: true,
          householdLeave: true,
        }],
      }),
    }), env, { waitUntil: (promise: Promise<unknown>) => void promise } as never);
    assert.equal(post.status, 200);
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:hh:ABC123')!) as Array<{ id: string }>).map((i) => i.id),
      ['shared'],
    );
  });
  it('unions coalesced item batches instead of dropping a copied item', async () => {
    class GatedKV extends MemoryKV {
      releaseFence!: () => void;
      fenceGate = new Promise<void>((resolve) => {
        this.releaseFence = resolve;
      });
      fenceSeen = false;
      itemWrites = 0;

      async put(key: string, value: string) {
        if (key === 'items:u1') this.itemWrites += 1;
        return super.put(key, value);
      }

      async get(key: string, type?: string) {
        if (key === 'userwritefence:u1' && !this.fenceSeen) {
          this.fenceSeen = true;
          await this.fenceGate;
        }
        return super.get(key, type);
      }
    }
    const kv = new GatedKV();
    seed(kv, 'user:u1', householdUser);
    const env = envWith(kv);

    const first = putItems(env, 'u1', [item('first', '2026-01-01T00:00:00Z')], []);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const copied = putItems(env, 'u1', [item('copied', '2026-01-01T00:00:00Z')], []);
    const client = putItems(env, 'u1', [item('client', '2026-01-01T00:00:00Z')], []);
    await new Promise((resolve) => setTimeout(resolve, 0));
    kv.releaseFence();
    await Promise.all([first, copied, client]);

    assert.equal(kv.itemWrites, 2);
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).map((i) => i.id).sort(),
      ['client', 'copied', 'first'],
    );
  });

  it('unions tombstones across coalesced merge-mode writes', async () => {
    class GatedKV extends MemoryKV {
      releaseFence!: () => void;
      fenceGate = new Promise<void>((resolve) => {
        this.releaseFence = resolve;
      });
      fenceSeen = false;
      itemWrites = 0;

      async put(key: string, value: string) {
        if (key === 'items:u1') this.itemWrites += 1;
        return super.put(key, value);
      }

      async get(key: string, type?: string) {
        if (key === 'userwritefence:u1' && !this.fenceSeen) {
          this.fenceSeen = true;
          await this.fenceGate;
        }
        return super.get(key, type);
      }
    }
    const kv = new GatedKV();
    seed(kv, 'user:u1', householdUser);
    const env = envWith(kv);
    const deletedAt = new Date().toISOString();

    const first = putItems(env, 'u1', [item('first', '2026-01-01T00:00:00Z')], []);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const withDelete = putItems(env, 'u1', [item('first', '2026-01-01T00:00:00Z')], [
      { id: 'deleted-elsewhere', deletedAt },
    ]);
    const withoutDelete = putItems(env, 'u1', [item('first', '2026-01-01T00:00:00Z')], []);
    await new Promise((resolve) => setTimeout(resolve, 0));
    kv.releaseFence();
    await Promise.all([first, withDelete, withoutDelete]);

    assert.equal(kv.itemWrites, 2);
    const tombstones = JSON.parse(kv.data.get('tombstones:u1')!) as Array<{ id: string }>;
    assert.equal(tombstones.some((t) => t.id === 'deleted-elsewhere'), true);
  });

  it('invalidates an earlier pending leave marker when copy-back is coalesced', async () => {
    const kv = new GatedFenceKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);

    const plusOneHour = new Date(Date.now() - 1000 + 60 * 60 * 1000)
      .toISOString()
      .replace('Z', '+01:00');
    const leaveWrite = putItems(env, 'u1', [], [{
      id: 'shared',
      deletedAt: plusOneHour,
      purged: true,
      householdLeave: true,
    }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const copyBack = copyInventory(env, 'hh:ABC123', 'u1', 'u1');
    await new Promise((resolve) => setTimeout(resolve, 0));
    kv.releaseFence();
    await Promise.all([leaveWrite, copyBack]);

    const items = JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>;
    assert.deepEqual(items.map((i) => i.id), ['shared']);
    const tombstones = JSON.parse(kv.data.get('tombstones:u1') ?? '[]') as Array<{ id: string; householdLeave?: boolean }>;
    assert.equal(tombstones.some((t) => t.id === 'shared' && t.householdLeave), false);
  });

  it('keeps a later pending leave marker when it follows copy-back', async () => {
    const kv = new GatedFenceKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);

    const copyBack = copyInventory(env, 'hh:ABC123', 'u1', 'u1');
    await new Promise((resolve) => setTimeout(resolve, 0));
    const leaveWrite = putItems(env, 'u1', [], [{
      id: 'shared',
      deletedAt: new Date().toISOString(),
      purged: true,
      householdLeave: true,
    }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    kv.releaseFence();
    await Promise.all([copyBack, leaveWrite]);

    assert.deepEqual(JSON.parse(kv.data.get('items:u1')!), []);
    const tombstones = JSON.parse(kv.data.get('tombstones:u1')!) as Array<{ id: string; householdLeave?: boolean }>;
    assert.equal(tombstones.some((t) => t.id === 'shared' && t.householdLeave), true);
  });

  it('does not let an expired pending marker defeat a fresh leave marker', async () => {
    const kv = new GatedFenceKV();
    seed(kv, 'user:u1', householdUser);
    const env = envWith(kv);
    const expired = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    const fresh = new Date().toISOString();

    const oldWrite = putItems(env, 'u1', [], [{
      id: 'shared',
      deletedAt: expired,
      purged: true,
      householdLeave: true,
    }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const freshWrite = putItems(env, 'u1', [], [{
      id: 'shared',
      deletedAt: fresh,
      purged: true,
      householdLeave: true,
    }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    kv.releaseFence();
    await Promise.all([oldWrite, freshWrite]);

    const tombstones = JSON.parse(kv.data.get('tombstones:u1')!) as Array<{ id: string; deletedAt: string }>;
    assert.equal(tombstones.find((t) => t.id === 'shared')?.deletedAt, fresh);
  });

  it('filters leave-suppression markers from a complete household write payload', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    const env = envWith(kv);
    const deletedAt = new Date().toISOString();

    await putItems(env, 'u1', [item('shared', '2026-01-01T00:00:00Z')], [
      {
        id: 'shared',
        deletedAt,
        purged: true,
        householdLeave: true,
      },
      { id: 'ordinary-delete', deletedAt },
    ]);

    assert.deepEqual(
      (JSON.parse(kv.data.get('items:hh:ABC123')!) as Array<{ id: string }>).map((i) => i.id),
      ['shared'],
    );
    const tombstones = JSON.parse(kv.data.get('tombstones:hh:ABC123')!) as Array<{ id: string; householdLeave?: boolean }>;
    assert.equal(tombstones.some((t) => t.householdLeave), false);
    assert.equal(tombstones.some((t) => t.id === 'ordinary-delete'), true);
  });

  it('rolls back a join when teardown begins while membership commits', async () => {
    class TeardownRacingKV extends MemoryKV {
      override async put(key: string, value: string) {
        if (key === 'hhmember:ABC123:u1') this.data.set('hhdeleting:ABC123', '1');
        return super.put(key, value);
      }
    }
    const kv = new TeardownRacingKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u2' });
    seed(kv, 'items:u1', [item('personal', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await joinHousehold(new Request('https://worker.test/household/join', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ code: 'ABC123' }),
    }), env);

    assert.equal(res.status, 409);
    assert.equal(kv.data.has('hhmember:ABC123:u1'), false);
    assert.equal((JSON.parse(kv.data.get('user:u1')!) as User).household, undefined);
  });

  it('keeps an existing member registered when a join retry races teardown', async () => {
    class TeardownRacingKV extends MemoryKV {
      override async put(key: string, value: string) {
        if (key === 'hhmember:ABC123:u1') this.data.set('hhdeleting:ABC123', '1');
        return super.put(key, value);
      }
    }
    const kv = new TeardownRacingKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u2' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await joinHousehold(new Request('https://worker.test/household/join', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ code: 'ABC123' }),
    }), env);

    assert.equal(res.status, 409);
    assert.equal(kv.data.has('hhmember:ABC123:u1'), true);
    assert.equal((JSON.parse(kv.data.get('user:u1')!) as User).household, 'ABC123');
  });

  it('completes join rollback when the user write is rate limited once', async () => {
    class RateLimitedRollbackKV extends MemoryKV {
      deletionChecks = 0;
      userWrites = 0;

      override async get(key: string, type?: string) {
        if (key === 'hhdeleting:ABC123') {
          this.deletionChecks += 1;
          // Initial check, post-copy recheck, post-membership check, then the
          // move destination check all pass. Teardown begins before the final
          // post-move rollback check.
          if (this.deletionChecks === 4) this.data.set('hhdeleting:ABC123', '1');
        }
        return super.get(key, type);
      }

      override async put(key: string, value: string) {
        if (key === 'user:u1') {
          this.userWrites += 1;
          if (this.userWrites === 2) throw new Error('KV PUT failed: 429 Too Many Requests');
        }
        return super.put(key, value);
      }
    }
    const kv = new RateLimitedRollbackKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u2' });
    seed(kv, 'items:u1', [item('personal', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await joinHousehold(new Request('https://worker.test/household/join', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ code: 'ABC123' }),
    }), env);

    assert.equal(res.status, 409);
    assert.equal(kv.userWrites, 3);
    assert.equal(kv.data.has('hhmember:ABC123:u1'), false);
    assert.equal((JSON.parse(kv.data.get('user:u1')!) as User).household, undefined);
  });

  it('rejects a join while household deletion is active without moving personal items', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u2' });
    seed(kv, 'hhdeleting:ABC123', '1');
    seed(kv, 'items:u1', [item('personal', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await joinHousehold(new Request('https://worker.test/household/join', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ code: 'ABC123' }),
    }), env);

    assert.equal(res.status, 409);
    assert.equal((JSON.parse(kv.data.get('user:u1')!) as User).household, undefined);
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).map((i) => i.id),
      ['personal'],
    );
    assert.equal(kv.data.has('hhmember:ABC123:u1'), false);
  });

  it('keeps stranded personal inventory intact while household deletion is active', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhdeleting:ABC123', '1');
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    seed(kv, 'items:u1', [item('personal', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await getItemsEndpoint(new Request('https://worker.test/items', {
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    assert.equal(res.status, 200);
    const body = await res.json() as { items: Array<{ id: string }> };
    assert.deepEqual(body.items.map((i) => i.id), ['shared']);
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).map((i) => i.id),
      ['personal'],
    );
  });

  it('self-heals an existing member by moving legacy personal inventory before reading items', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    seed(kv, 'cards:u1', [item('legacy-personal', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await getItemsEndpoint(new Request('https://worker.test/items', {
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    assert.equal(res.status, 200);
    const body = await res.json() as { items: Array<{ id: string }> };
    assert.deepEqual(body.items.map((i) => i.id).sort(), ['legacy-personal', 'shared']);
    assert.deepEqual(
      (JSON.parse(kv.data.get('cards:u1')!) as Array<{ id: string }>).map((i) => i.id),
      ['legacy-personal'],
    );
  });
});
