import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { issueToken } from '../src/auth/jwt.ts';
import {
  createHousehold,
  deleteHouseholdByCreator,
  getHouseholdInfo,
  joinHousehold,
  leaveHousehold,
} from '../src/household.ts';
import { getItems as getItemsEndpoint, setItems as setItemsEndpoint } from '../src/items.ts';
import {
  clearImportedBackupVersions,
  copyInventory,
  inventoryOwner,
  mergeItemsByVersion,
  mergeTombstones,
  pruneTombstones,
  putItems,
  putTombstones,
} from '../src/lib/kv.ts';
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
  markFenceSeen!: () => void;
  fenceSeenPromise = new Promise<void>((resolve) => {
    this.markFenceSeen = resolve;
  });
  itemWrites = 0;

  override async put(key: string, value: string) {
    if (key === 'items:u1') this.itemWrites += 1;
    return super.put(key, value);
  }

  override async get(key: string, type?: string) {
    if (key === 'userwritefence:u1' && !this.fenceSeen) {
      this.fenceSeen = true;
      this.markFenceSeen();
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

describe('mergeTombstones', () => {
  it('prefers an ordinary deletion over a household leave marker', () => {
    const merged = mergeTombstones([{
      id: 'shared',
      deletedAt: '2026-01-02T00:00:00Z',
      purged: true,
      householdLeave: true,
      itemUpdatedAt: '2026-01-01T00:00:00Z',
    }], [{
      id: 'shared',
      deletedAt: '2026-01-03T00:00:00Z',
    }]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0]?.householdLeave, undefined);
  });

  it('keeps a leave cutoff when an older purged deletion has the same score', () => {
    const merged = mergeTombstones([{
      id: 'shared',
      deletedAt: '2026-01-03T00:00:00Z',
      purged: true,
      householdLeave: true,
      itemUpdatedAt: '2026-01-02T00:00:00Z',
    }], [{
      id: 'shared',
      deletedAt: '2026-01-01T00:00:00Z',
      purged: true,
    }]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0]?.householdLeave, true);
  });
  it('keeps restore suppression and leave cutoff independent through pruning', () => {
    const oldOrdinary = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    const merged = mergeTombstones([{
      id: 'shared',
      deletedAt: new Date().toISOString(),
      purged: true,
      householdLeave: true,
      itemUpdatedAt: '2026-01-02T00:00:00Z',
    }], [{
      id: 'shared',
      deletedAt: oldOrdinary,
      restoredAt: new Date().toISOString(),
    }]);
    assert.equal(merged.length, 2);
    const retained = pruneTombstones(merged);
    assert.equal(retained.length, 1);
    assert.equal(retained[0]?.householdLeave, true);
  });
});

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
    // A newer imported version in the active generation also suppresses the
    // older retained backup copy.
    const generation = (JSON.parse(kv.data.get('user:u1')!) as User).householdGeneration;
    seed(kv, `hhimported:u1:${household.code}:#batch:newer-import`, [{
      id: 'milk',
      updatedAt: '2026-01-02T00:00:00Z',
      generation,
    }]);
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
    const tombstones = JSON.parse(kv.data.get('tombstones:u1')!) as Array<{
      id: string;
      householdLeave?: boolean;
      purged?: boolean;
      itemUpdatedAt?: string;
    }>;
    assert.equal(tombstones.find((t) => t.id === 'milk')?.itemUpdatedAt, '2026-01-01T00:00:00Z');
    assert.equal(tombstones.some((t) => t.id === 'late-write'), false);

    await putItems(env, 'u1', [item('milk', '2026-01-01T00:00:00Z')], []);
    assert.equal(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).some((i) => i.id === 'milk'),
      false,
    );
    await putItems(env, 'u1', [item('milk', '2026-01-03T00:00:00Z')], []);
    assert.equal(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string; updatedAt: string }>)
        .find((i) => i.id === 'milk')?.updatedAt,
      '2026-01-03T00:00:00Z',
    );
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
    const oldGeneration = (JSON.parse(kv.data.get('user:u1')!) as User).householdGeneration;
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
    // A checkpoint write from the completed membership may land late. It must not
    // filter the active personal copy made authoritative by the copy-back leave.
    seed(kv, `hhimported:u1:${household.code}:#batch:late-old-generation`, [{
      id: 'milk',
      updatedAt: '2026-01-01T00:00:00Z',
      generation: oldGeneration,
    }]);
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

  it('generation-scoped checkpoint cleanup preserves checkpoints from a rejoin', async () => {
    const kv = new MemoryKV();
    const code = 'GENCLN';
    seed(kv, `hhimported:u1:${code}:#batch:first`, [
      { id: 'old-gen-item', updatedAt: '2026-01-01T10:00:00.000Z', generation: 'generation-one' },
    ]);
    seed(kv, `hhimported:u1:${code}:#batch:second`, [
      { id: 'new-gen-item', updatedAt: '2026-01-02T10:00:00.000Z', generation: 'generation-two' },
    ]);

    await clearImportedBackupVersions(envWith(kv), 'u1', code, 'generation-one');

    assert.equal(kv.data.has(`hhimported:u1:${code}:#batch:first`), false);
    assert.equal(kv.data.has(`hhimported:u1:${code}:#batch:second`), true);
  });

  it('preserves a concurrent rejoin when the copy-back user write retries', async () => {
    class JoinRacingKV extends MemoryKV {
      userWrites = 0;
      override async put(key: string, value: string) {
        if (key === 'user:u1') {
          this.userWrites += 1;
          if (this.userWrites === 2) {
            const joined = {
              ...(JSON.parse(value) as User),
              household: 'ABC123',
              householdGeneration: 'generation-rejoin',
            };
            this.data.set(key, JSON.stringify(joined));
            throw new Error('KV PUT failed: 429 Too Many Requests');
          }
        }
        return super.put(key, value);
      }
    }
    const kv = new JoinRacingKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u2' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'hhmember:ABC123:u2', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await leaveHousehold(new Request('https://worker.test/household/leave', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ copy: true }),
    }), env);

    assert.equal(res.status, 200);
    const stored = JSON.parse(kv.data.get('user:u1')!) as User;
    assert.equal(stored.household, 'ABC123');
    assert.equal(stored.householdGeneration, 'generation-rejoin');
    assert.equal(typeof stored.householdCopybacks?.ABC123, 'object');
  });

  it('reports unfinished leave cleanup so the client can retry it', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'leavecleanup:u1', { code: 'ABC123', copy: false });
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await getHouseholdInfo(new Request('https://worker.test/household', {
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    assert.equal(res.status, 200);
    const body = await res.json() as {
      household: null;
      pendingLeave?: { code: string; copy: boolean } | null;
    };
    assert.equal(body.household, null);
    assert.deepEqual(body.pendingLeave, { code: 'ABC123', copy: false });
  });

  it('reports a journaled household deletion after the household record is gone', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'deletehouseholdcleanup:u1', {
      code: 'ABC123',
      createdBy: 'u1',
      memberIds: ['u1'],
      membersCaptured: true,
    });
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await getHouseholdInfo(new Request('https://worker.test/household', {
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    assert.equal(res.status, 200);
    const body = await res.json() as {
      household: null;
      pendingDelete?: { code: string } | null;
    };
    assert.equal(body.household, null);
    assert.deepEqual(body.pendingDelete, { code: 'ABC123' });
  });

  it('reports matching pending leave while membership is still attached', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123', householdGeneration: 'gen-1' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u2' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'leavecleanup:u1', { code: 'ABC123', copy: false, generation: 'gen-1' });
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await getHouseholdInfo(new Request('https://worker.test/household', {
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    assert.equal(res.status, 200);
    const body = await res.json() as { pendingLeave?: { code: string; copy: boolean } | null };
    assert.deepEqual(body.pendingLeave, { code: 'ABC123', copy: false });
  });

  it('reports pending deletion while the creator belongs to another household', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'BBB222' });
    seed(kv, 'household:BBB222', { code: 'BBB222', createdBy: 'u2' });
    seed(kv, 'hhmember:BBB222:u1', '1');
    seed(kv, 'deletehouseholdcleanup:u1', {
      code: 'AAA111',
      createdBy: 'u1',
      memberIds: ['u1'],
      membersCaptured: true,
    });
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await getHouseholdInfo(new Request('https://worker.test/household', {
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    assert.equal(res.status, 200);
    const body = await res.json() as {
      household: { code: string };
      pendingDelete?: { code: string } | null;
    };
    assert.equal(body.household.code, 'BBB222');
    assert.deepEqual(body.pendingDelete, { code: 'AAA111' });
  });

  it('reports pending deletion when a stale membership lacks its household record', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'deletehouseholdcleanup:u1', {
      code: 'ABC123',
      createdBy: 'u1',
      memberIds: ['u1'],
      membersCaptured: true,
    });
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await getHouseholdInfo(new Request('https://worker.test/household', {
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    assert.equal(res.status, 200);
    const body = await res.json() as {
      household: { code: string; createdBy: string };
      pendingDelete?: { code: string } | null;
    };
    assert.equal(body.household.createdBy, '');
    assert.deepEqual(body.pendingDelete, { code: 'ABC123' });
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

  it('bounds leave journal writes across the two copy-back passes', async () => {
    class CountCleanupWritesKV extends MemoryKV {
      cleanupWrites = 0;
      override async put(key: string, value: string) {
        if (key === 'leavecleanup:u1') this.cleanupWrites += 1;
        return super.put(key, value);
      }
    }
    const kv = new CountCleanupWritesKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await leaveHousehold(new Request('https://worker.test/household/leave', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ copy: true, code: 'ABC123' }),
    }), env);

    assert.equal(res.status, 200);
    assert.ok(kv.cleanupWrites >= 1 && kv.cleanupWrites <= 2);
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

  it('keeps a version cutoff for backups of shared items deleted before no-copy leave', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u2' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'items:hh:ABC123', []);
    seed(kv, 'tombstones:hh:ABC123', [{ id: 'milk', deletedAt: new Date().toISOString() }]);
    seed(kv, 'items:u1', [item('milk', '2026-01-01T00:00:00Z')]);
    seed(kv, importedBackupKey('ABC123', 'milk', '2026-01-01T00:00:00Z'), '1');
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await leaveHousehold(new Request('https://worker.test/household/leave', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ copy: false, code: 'ABC123' }),
    }), env);

    assert.equal(res.status, 200);
    const tombstones = JSON.parse(kv.data.get('tombstones:u1')!) as Array<{
      id: string;
      itemUpdatedAt?: string;
      householdLeave?: boolean;
    }>;
    const marker = tombstones.find((t) => t.id === 'milk');
    assert.equal(marker?.householdLeave, true);
    assert.equal(marker?.itemUpdatedAt, '2026-01-01T00:00:00Z');
  });

  it('creates no-copy cutoffs from checkpoints even when the backup row is gone', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u2' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'items:hh:ABC123', []);
    seed(kv, 'tombstones:hh:ABC123', []);
    seed(kv, importedBackupKey('ABC123', 'milk', '2026-01-01T00:00:00Z'), '1');
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await leaveHousehold(new Request('https://worker.test/household/leave', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ copy: false, code: 'ABC123' }),
    }), env);

    assert.equal(res.status, 200);
    const tombstones = JSON.parse(kv.data.get('tombstones:u1')!) as Array<{
      id: string;
      householdLeave?: boolean;
      itemUpdatedAt?: string;
    }>;
    const marker = tombstones.find((t) => t.id === 'milk');
    assert.equal(marker?.householdLeave, true);
    assert.equal(marker?.itemUpdatedAt, '2026-01-01T00:00:00Z');
  });

  it('uses the journaled leave copy choice when a retry is retried differently', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u2' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'hhmember:ABC123:u2', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    seed(kv, 'leavecleanup:u1', { code: 'ABC123', copy: false });
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await leaveHousehold(new Request('https://worker.test/household/leave', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ copy: true, code: 'ABC123' }),
    }), env);

    assert.equal(res.status, 200);
    assert.equal((await res.json() as { copy?: boolean }).copy, false);
    assert.equal(kv.data.has('items:u1'), false);
    const tombstones = JSON.parse(kv.data.get('tombstones:u1')!) as Array<{ id: string; householdLeave?: boolean }>;
    assert.equal(tombstones.some((t) => t.id === 'shared' && t.householdLeave), true);
  });

  it('rejects a leave confirmation for a different household code', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u2' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await leaveHousehold(new Request('https://worker.test/household/leave', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ copy: false, code: 'XYZ999' }),
    }), env);

    assert.equal(res.status, 409);
    assert.equal((JSON.parse(kv.data.get('user:u1')!) as User).household, 'ABC123');
    assert.equal(kv.data.has('hhmember:ABC123:u1'), true);
  });

  it('rejects household deletion for a different household code before teardown', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await deleteHouseholdByCreator(new Request('https://worker.test/household/delete', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'XYZ999' }),
    }), env);

    assert.equal(res.status, 409);
    assert.equal(kv.data.has('hhdeleting:ABC123'), false);
    assert.equal(kv.data.has('household:ABC123'), true);
    assert.equal(kv.data.has('hhmember:ABC123:u1'), true);
  });

  it('rejects a deletion retry that does not match the persisted cleanup code', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'deletehouseholdcleanup:u1', {
      code: 'ABC123',
      createdBy: 'u1',
      memberIds: ['u1'],
      membersCaptured: true,
    });
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await deleteHouseholdByCreator(new Request('https://worker.test/household/delete', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'XYZ999' }),
    }), env);

    assert.equal(res.status, 409);
    assert.equal(kv.data.has('deletehouseholdcleanup:u1'), true);
  });

  it('filters a replayed pre-copy-back leave marker but accepts a fresh one', async () => {
    const kv = new MemoryKV();
    const copybackAt = new Date().toISOString();
    seed(kv, 'user:u1', {
      ...householdUser,
      householdCopybacks: { ABC123: { at: copybackAt, itemIds: ['shared'] } },
    });
    const env = envWith(kv);
    const staleMarker = {
      id: 'shared',
      deletedAt: new Date(Date.now() - 1000).toISOString(),
      purged: true,
      householdLeave: true,
      householdCode: 'ABC123',
    };

    await putItems(env, 'u1', [item('shared', '2026-01-01T00:00:00Z')], [staleMarker]);
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).map((i) => i.id),
      ['shared'],
    );
    assert.equal(
      (JSON.parse(kv.data.get('tombstones:u1') ?? '[]') as Array<{ id: string }>)
        .some((t) => t.id === 'shared'),
      false,
    );

    const freshMarker = {
      ...staleMarker,
      deletedAt: new Date(Date.now() + 1000).toISOString(),
    };
    await putItems(env, 'u1', [], [freshMarker]);
    assert.deepEqual(JSON.parse(kv.data.get('items:u1')!), []);
    assert.equal(
      (JSON.parse(kv.data.get('tombstones:u1')!) as Array<{ id: string; deletedAt: string }>)
        .find((t) => t.id === 'shared')?.deletedAt,
      freshMarker.deletedAt,
    );
  });

  it('uses per-item copy-back times when filtering leave markers', async () => {
    const kv = new MemoryKV();
    const firstCopyAt = new Date(Date.now() - 3000).toISOString();
    const secondCopyAt = new Date().toISOString();
    seed(kv, 'user:u1', {
      ...householdUser,
      householdCopybacks: {
        ABC123: {
          at: secondCopyAt,
          itemIds: ['first-restored', 'second-restored'],
          itemAts: { 'first-restored': firstCopyAt, 'second-restored': secondCopyAt },
        },
      },
    });
    const env = envWith(kv);
    const betweenAt = new Date(Date.now() - 1000).toISOString();
    const firstMarker = {
      id: 'first-restored',
      deletedAt: betweenAt,
      purged: true,
      householdLeave: true,
    };
    const secondMarker = { ...firstMarker, id: 'second-restored' };

    await putItems(env, 'u1', [], [firstMarker, secondMarker]);

    const tombstones = JSON.parse(kv.data.get('tombstones:u1')!) as Array<{ id: string }>;
    assert.equal(tombstones.some((t) => t.id === 'first-restored'), true);
    assert.equal(tombstones.some((t) => t.id === 'second-restored'), false);
  });

  it('preserves leave markers for items a later copy-back did not restore', async () => {
    const kv = new MemoryKV();
    const copybackAt = new Date().toISOString();
    seed(kv, 'user:u1', {
      ...householdUser,
      householdCopybacks: { BBB222: { at: copybackAt, itemIds: ['restored'] } },
    });
    const staleAt = new Date(Date.now() - 1000).toISOString();
    const restoredMarker = {
      id: 'restored',
      deletedAt: staleAt,
      purged: true,
      householdLeave: true,
      householdCode: 'AAA111',
    };
    const unrestoredMarker = {
      id: 'unrestored',
      deletedAt: staleAt,
      purged: true,
      householdLeave: true,
      householdCode: 'AAA111',
    };
    const env = envWith(kv);

    await putItems(env, 'u1', [item('restored', '2026-01-01T00:00:00Z')], [
      restoredMarker,
      unrestoredMarker,
    ]);

    const tombstones = JSON.parse(kv.data.get('tombstones:u1')!) as Array<{ id: string }>;
    assert.equal(tombstones.some((t) => t.id === 'restored'), false);
    assert.equal(tombstones.some((t) => t.id === 'unrestored'), true);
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
    const stored = JSON.parse(kv.data.get('user:u1')!) as User;
    assert.equal(typeof stored.householdCopybacks?.ABC123, 'object');
  });

  it('does not copy shared inventory to a member key whose join never committed', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'user:u2', {
      id: 'u2',
      username: 'pending',
      email: 'pending@example.com',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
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
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).map((i) => i.id),
      ['shared'],
    );
    assert.equal(kv.data.has('items:u2'), false);
  });

  it('redirects writes after the deletion cutoff into the surviving personal copy', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'hhdeleting:ABC123', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    await putItems(env, 'u1', [item('late-personal', '2026-01-02T00:00:00Z')], []);
    const res = await deleteHouseholdByCreator(new Request('https://worker.test/household/delete', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'ABC123' }),
    }), env);

    assert.equal(res.status, 200);
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).map((i) => i.id).sort(),
      ['late-personal', 'shared'],
    );
    assert.equal(kv.data.has('items:hh:ABC123'), false);
  });

  it('skips unchanged second-pass member copies during household deletion', async () => {
    class CountingKV extends MemoryKV {
      writes = 0;
      override async put(key: string, value: string) {
        if (key === 'items:u1') this.writes += 1;
        return super.put(key, value);
      }
    }
    const kv = new CountingKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await deleteHouseholdByCreator(new Request('https://worker.test/household/delete', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'ABC123' }),
    }), env);

    assert.equal(res.status, 200);
    assert.equal(kv.writes, 1);
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).map((i) => i.id),
      ['shared'],
    );
  });

  it('retries a rate-limited second-pass copy when the snapshot changed', async () => {
    class RateLimitedKV extends MemoryKV {
      writes = 0;
      limited = false;
      override async put(key: string, value: string) {
        if (key === 'items:u1') {
          this.writes += 1;
          if (this.writes === 1) {
            const result = await super.put(key, value);
            seed(this, 'items:hh:ABC123', [
              item('shared', '2026-01-01T00:00:00Z'),
              item('late-shared', '2026-01-02T00:00:00Z'),
            ]);
            return result;
          }
          if (this.writes === 2 && !this.limited) {
            this.limited = true;
            throw new Error('KV PUT failed: 429 Too Many Requests');
          }
        }
        return super.put(key, value);
      }
    }
    const kv = new RateLimitedKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await deleteHouseholdByCreator(new Request('https://worker.test/household/delete', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'ABC123' }),
    }), env);

    assert.equal(res.status, 200);
    assert.equal(kv.writes, 3);
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).map((i) => i.id).sort(),
      ['late-shared', 'shared'],
    );
  });

  it('recomputes a rate-limited item merge before retrying', async () => {
    class RateLimitedKV extends MemoryKV {
      writes = 0;
      override async put(key: string, value: string) {
        if (key === 'items:u1') {
          this.writes += 1;
          if (this.writes === 1) {
            seed(this, 'items:u1', [item('bread', '2026-01-02T00:00:00Z')]);
            throw new Error('KV PUT failed: 429 Too Many Requests');
          }
        }
        return super.put(key, value);
      }
    }
    const kv = new RateLimitedKV();
    seed(kv, 'user:u1', householdUser);
    const env = envWith(kv);

    await putItems(env, 'u1', [item('milk', '2026-01-01T00:00:00Z')]);

    assert.equal(kv.writes, 2);
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).map((i) => i.id).sort(),
      ['bread', 'milk'],
    );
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
        householdCode: 'OLD999',
      },
      {
        id: 'unrestored',
        deletedAt,
        purged: true,
        householdLeave: true,
        householdCode: 'OLD999',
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
    assert.equal(tombstones.some((t) => t.id === 'unrestored' && t.householdLeave), true);
    assert.equal(tombstones.some((t) => t.id === 'ordinary-delete'), true);
  });

  it('resumes household deletion from persisted cleanup after membership was detached', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'deletehouseholdcleanup:u1', {
      code: 'ABC123',
      createdBy: 'u1',
      memberIds: ['u1'],
      membersCaptured: true,
      memberCopybacks: {
        u1: { at: '2026-01-02T00:00:00Z', itemIds: ['shared'] },
      },
    });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    seed(kv, 'items:u1', [item('shared', '2026-01-01T00:00:00Z')]);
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
  it('restores deletion copy-back metadata when the member user update fails', async () => {
    class FailFirstUserUpdateKV extends MemoryKV {
      userWrites = 0;
      override async put(key: string, value: string) {
        if (key === 'user:u1') {
          this.userWrites += 1;
          if (this.userWrites === 1) throw new Error('temporary user write failure');
        }
        return super.put(key, value);
      }
    }
    const kv = new FailFirstUserUpdateKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);
    const request = () => new Request('https://worker.test/household/delete', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });

    await assert.rejects(deleteHouseholdByCreator(request(), env), /temporary user write failure/);
    assert.equal(kv.data.has('household:ABC123'), false);
    assert.equal(kv.data.has('deletehouseholdcleanup:u1'), true);

    const retry = await deleteHouseholdByCreator(request(), env);
    assert.equal(retry.status, 200);
    const stored = JSON.parse(kv.data.get('user:u1')!) as User;
    assert.equal(stored.household, undefined);
    const copyback = stored.householdCopybacks?.ABC123;
    assert.equal(typeof copyback, 'object');
    assert.deepEqual(typeof copyback === 'object' ? copyback.itemIds : [], ['shared']);
    assert.equal(kv.data.has('deletehouseholdcleanup:u1'), false);
  });

  it('keeps household teardown pending when a recipient is only temporarily fenced', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    seed(kv, 'userwritefence:u1', '1');
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    await assert.rejects(
      deleteHouseholdByCreator(new Request('https://worker.test/household/delete', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }), env),
      /Account was deleted/,
    );
    assert.equal(kv.data.has('household:ABC123'), true);
    assert.equal(kv.data.has('items:hh:ABC123'), true);
    assert.equal(kv.data.has('deletehouseholdcleanup:u1'), true);
  });

  it('retries a rate-limited final deletion journal write before teardown', async () => {
    class RateLimitedCleanupKV extends MemoryKV {
      cleanupWrites = 0;
      override async put(key: string, value: string) {
        if (key === 'deletehouseholdcleanup:u1') {
          this.cleanupWrites += 1;
          if (this.cleanupWrites === 2) throw new Error('KV PUT failed: 429 Too Many Requests');
        }
        return super.put(key, value);
      }
    }
    const kv = new RateLimitedCleanupKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await deleteHouseholdByCreator(new Request('https://worker.test/household/delete', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    assert.equal(res.status, 200);
    assert.equal(kv.cleanupWrites, 3);
    assert.equal(kv.data.has('household:ABC123'), false);
  });

  it('skips copy-back for a recipient whose deletion is confirmed', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'userdeletion:u1', { state: 'deleted' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await deleteHouseholdByCreator(new Request('https://worker.test/household/delete', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    assert.equal(res.status, 200);
    assert.equal(kv.data.has('household:ABC123'), false);
    assert.equal(kv.data.has('items:u1'), false);
  });

  it('excludes captured members who left before a deletion retry', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123', householdGeneration: 'gen-creator' });
    seed(kv, 'user:u2', { ...householdUser, id: 'u2', household: undefined });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    seed(kv, 'deletehouseholdcleanup:u1', {
      code: 'ABC123',
      createdBy: 'u1',
      memberIds: ['u1', 'u2'],
      memberGenerations: { u1: 'gen-creator', u2: 'gen-member' },
      membersCaptured: true,
    });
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
    assert.equal(kv.data.has('items:u2'), false);
  });

  it('copies to a rejoined member using their current generation on deletion retry', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123', householdGeneration: 'gen-creator' });
    seed(kv, 'user:u2', { ...householdUser, id: 'u2', household: 'ABC123', householdGeneration: 'gen-rejoin' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'hhmember:ABC123:u2', '1');
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    seed(kv, 'deletehouseholdcleanup:u1', {
      code: 'ABC123',
      createdBy: 'u1',
      memberIds: ['u1', 'u2'],
      memberGenerations: { u1: 'gen-creator', u2: 'gen-old' },
      membersCaptured: true,
    });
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
  });

  it('does not let an old teardown journal authorize a replacement household', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'deletehouseholdcleanup:u1', {
      code: 'ABC123',
      createdBy: 'u1',
      memberIds: ['u1'],
      membersCaptured: true,
    });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u2', createdAt: '2026-02-01T00:00:00Z' });
    seed(kv, 'hhmember:ABC123:u2', '1');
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
          deletedAt: new Date().toISOString(),
          purged: true,
          householdLeave: true,
        }],
      }),
    }), env, { waitUntil: (promise: Promise<unknown>) => void promise } as never);
    assert.equal(post.status, 200);
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:hh:ABC123')!) as Array<{ id: string; updatedAt: string }>)
        .map((i) => [i.id, i.updatedAt]),
      [['shared', '2026-01-02T00:00:00Z']],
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

  it('does not let a stored household leave marker suppress an item-only write', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'tombstones:hh:ABC123', [{
      id: 'shared',
      deletedAt: '2026-01-02T00:00:00Z',
      purged: true,
      householdLeave: true,
    }]);
    const env = envWith(kv);

    await putItems(env, 'u1', [item('shared', '2026-01-01T00:00:00Z')]);

    assert.deepEqual(
      (JSON.parse(kv.data.get('items:hh:ABC123')!) as Array<{ id: string }>).map((i) => i.id),
      ['shared'],
    );
  });

  it('uses the flush-produced tombstone set when KV reads lag the write', async () => {
    class LaggingTombstoneReadKV extends MemoryKV {
      hideNextWrittenRead = false;
      override async put(key: string, value: string) {
        if (key === 'tombstones:u1') this.hideNextWrittenRead = true;
        return super.put(key, value);
      }
      override async get(key: string, type?: string) {
        if (key === 'tombstones:u1' && this.hideNextWrittenRead) {
          this.hideNextWrittenRead = false;
          return null;
        }
        return super.get(key, type);
      }
    }
    const kv = new LaggingTombstoneReadKV();
    seed(kv, 'user:u1', householdUser);
    const env = envWith(kv);

    await putItems(env, 'u1', [item('shared', '2026-01-01T00:00:00Z')], [{
      id: 'shared',
      deletedAt: new Date().toISOString(),
    }]);

    assert.deepEqual(JSON.parse(kv.data.get('items:u1')!), []);
  });

  it('refreshes tombstone coverage before retrying a rate-limited item write', async () => {
    class RateLimitThenDeleteKV extends MemoryKV {
      failed = false;
      override async put(key: string, value: string) {
        if (key === 'items:u1' && !this.failed) {
          this.failed = true;
          this.data.set('tombstones:u1', JSON.stringify([{
            id: 'shared',
            deletedAt: new Date().toISOString(),
          }]));
          throw new Error('429 too many requests');
        }
        return super.put(key, value);
      }
    }
    const kv = new RateLimitThenDeleteKV();
    seed(kv, 'user:u1', householdUser);
    const env = envWith(kv);

    await putItems(env, 'u1', [item('shared', '2026-01-01T00:00:00Z')]);

    assert.deepEqual(JSON.parse(kv.data.get('items:u1')!), []);
  });

  it('combines fresh and flush tombstones when retrying item writes', async () => {
    class RateLimitThenDeleteKV extends MemoryKV {
      failed = false;
      override async put(key: string, value: string) {
        if (key === 'items:u1' && !this.failed) {
          this.failed = true;
          const written = JSON.parse(this.data.get('tombstones:u1') ?? '[]') as unknown[];
          this.data.set('tombstones:u1', JSON.stringify([
            ...written,
            { id: 'shared', deletedAt: new Date().toISOString() },
          ]));
          throw new Error('429 too many requests');
        }
        return super.put(key, value);
      }
    }
    const kv = new RateLimitThenDeleteKV();
    seed(kv, 'user:u1', householdUser);
    const env = envWith(kv);

    await putItems(env, 'u1', [item('shared', '2026-01-01T00:00:00Z')], [{
      id: 'unrelated',
      deletedAt: new Date().toISOString(),
    }]);

    assert.deepEqual(JSON.parse(kv.data.get('items:u1')!), []);
  });

  it('combines fresh and flush tombstones when removing stored items', async () => {
    class DeleteAfterTombstoneWriteKV extends MemoryKV {
      injected = false;
      override async put(key: string, value: string) {
        if (key === 'tombstones:u1' && !this.injected) {
          this.injected = true;
          await super.put(key, value);
          const written = JSON.parse(value) as unknown[];
          this.data.set(key, JSON.stringify([
            ...written,
            { id: 'shared', deletedAt: new Date().toISOString() },
          ]));
          return;
        }
        return super.put(key, value);
      }
    }
    const kv = new DeleteAfterTombstoneWriteKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'items:u1', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);

    await putTombstones(env, 'u1', [{
      id: 'unrelated',
      deletedAt: new Date().toISOString(),
    }]);

    assert.deepEqual(JSON.parse(kv.data.get('items:u1')!), []);
  });

  it('applies current copy-back invalidation to flush tombstones during reconciliation', async () => {
    class CopybackAfterTombstoneWriteKV extends MemoryKV {
      updated = false;
      override async put(key: string, value: string) {
        const result = await super.put(key, value);
        if (key === 'tombstones:u1' && !this.updated) {
          this.updated = true;
          const copybackAt = new Date().toISOString();
          const storedUser = JSON.parse(this.data.get('user:u1')!) as Record<string, unknown>;
          storedUser.householdCopybacks = {
            ABC123: { at: copybackAt, itemIds: ['shared'], itemAts: { shared: copybackAt } },
          };
          this.data.set('user:u1', JSON.stringify(storedUser));
        }
        return result;
      }
    }
    const kv = new CopybackAfterTombstoneWriteKV();
    seed(kv, 'user:u1', householdUser);
    const env = envWith(kv);
    const leaveMarker = {
      id: 'shared',
      deletedAt: new Date(Date.now() - 1000).toISOString(),
      purged: true,
      householdLeave: true,
    };

    await putItems(env, 'u1', [item('shared', '2026-01-01T00:00:00Z')], [leaveMarker]);

    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).map((i) => i.id),
      ['shared'],
    );
  });

  it('does not let an expired purge hide a fresh deletion during reconciliation', async () => {
    class LaggingTombstoneReadKV extends MemoryKV {
      tombstoneWritten = false;
      lagged = false;
      override async put(key: string, value: string) {
        const result = await super.put(key, value);
        if (key === 'tombstones:u1') this.tombstoneWritten = true;
        return result;
      }
      override async get(key: string, type?: string) {
        if (key === 'tombstones:u1' && this.tombstoneWritten && !this.lagged) {
          this.lagged = true;
          return [{ id: 'shared', deletedAt: expired, purged: true }];
        }
        return super.get(key, type);
      }
    }
    const expired = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    const fresh = new Date().toISOString();
    const kv = new LaggingTombstoneReadKV();
    seed(kv, 'user:u1', householdUser);
    const env = envWith(kv);

    await putItems(env, 'u1', [item('shared', '2026-01-01T00:00:00Z')], [{
      id: 'shared',
      deletedAt: fresh,
    }]);

    assert.equal(kv.lagged, true);
    assert.deepEqual(JSON.parse(kv.data.get('items:u1')!), []);
    const tombstones = JSON.parse(kv.data.get('tombstones:u1')!) as Array<{ deletedAt: string; purged?: boolean }>;
    assert.equal(tombstones.length, 1);
    assert.equal(tombstones[0]?.deletedAt, fresh);
    assert.equal(tombstones[0]?.purged, undefined);
  });

  it('rechecks the account fence before retrying a rate-limited item write', async () => {
    class RateLimitThenFenceKV extends MemoryKV {
      failed = false;
      override async put(key: string, value: string) {
        if (key === 'items:u1' && !this.failed) {
          this.failed = true;
          this.data.set('userwritefence:u1', '1');
          throw new Error('429 too many requests');
        }
        return super.put(key, value);
      }
    }
    const kv = new RateLimitThenFenceKV();
    seed(kv, 'user:u1', householdUser);
    const env = envWith(kv);

    await assert.rejects(
      putItems(env, 'u1', [item('shared', '2026-01-01T00:00:00Z')]),
      /account was deleted/i,
    );
    assert.equal(kv.data.has('items:u1'), false);
  });

  it('keeps an exact tombstone replacement when a merge joins its batch', async () => {
    const kv = new GatedFenceKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'tombstones:u1', [{ id: 'old', deletedAt: new Date().toISOString() }]);
    const env = envWith(kv);

    const blocker = putItems(env, 'u1', [item('blocker', '2026-01-01T00:00:00Z')]);
    await kv.fenceSeenPromise;
    const exact = putTombstones(env, 'u1', []);
    const merge = putItems(env, 'u1', [], []);
    await new Promise((resolve) => setTimeout(resolve, 0));
    kv.releaseFence();
    await Promise.all([blocker, exact, merge]);

    assert.deepEqual(JSON.parse(kv.data.get('tombstones:u1')!), []);
  });

  it('does not let an obsolete leave marker displace a real queued deletion', async () => {
    const kv = new GatedFenceKV();
    const copybackAt = new Date().toISOString();
    seed(kv, 'user:u1', {
      ...householdUser,
      householdCopybacks: { ABC123: { at: copybackAt, itemIds: ['shared'] } },
    });
    const env = envWith(kv);
    const obsoleteLeave = {
      id: 'shared',
      deletedAt: new Date(Date.parse(copybackAt) - 1000).toISOString(),
      purged: true,
      householdLeave: true,
    };

    const blocker = putItems(env, 'u1', [item('blocker', '2026-01-01T00:00:00Z')]);
    await kv.fenceSeenPromise;
    const leaveWrite = putItems(env, 'u1', [], [obsoleteLeave]);
    const deleteWrite = putItems(env, 'u1', [], [{
      id: 'shared',
      deletedAt: copybackAt,
    }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    kv.releaseFence();
    await Promise.all([blocker, leaveWrite, deleteWrite]);

    const tombstones = JSON.parse(kv.data.get('tombstones:u1')!) as Array<{ id: string; householdLeave?: boolean }>;
    const shared = tombstones.filter((t) => t.id === 'shared');
    assert.equal(shared.length, 1);
    assert.equal(shared[0]?.householdLeave, undefined);
  });

  it('invalidates an earlier pending leave marker when copy-back is coalesced', async () => {
    const kv = new GatedFenceKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);

    const plusOneHour = new Date(Date.now() - 1000 + 60 * 60 * 1000)
      .toISOString()
      .replace('Z', '+01:00');
    const blocker = putItems(env, 'u1', [item('blocker', '2026-01-01T00:00:00Z')]);
    await kv.fenceSeenPromise;
    const leaveWrite = putItems(env, 'u1', [], [{
      id: 'shared',
      deletedAt: plusOneHour,
      purged: true,
      householdLeave: true,
    }]);
    const copyBack = copyInventory(env, 'hh:ABC123', 'u1', 'u1');
    await new Promise((resolve) => setTimeout(resolve, 0));
    kv.releaseFence();
    await Promise.all([blocker, leaveWrite, copyBack]);

    assert.equal(kv.itemWrites, 2);
    const items = JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>;
    assert.deepEqual(items.map((i) => i.id), ['blocker', 'shared']);
    const tombstones = JSON.parse(kv.data.get('tombstones:u1') ?? '[]') as Array<{ id: string; householdLeave?: boolean }>;
    assert.equal(tombstones.some((t) => t.id === 'shared' && t.householdLeave), false);
  });

  it('keeps a later pending leave marker when it follows copy-back', async () => {
    const kv = new GatedFenceKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'items:hh:ABC123', [item('shared', '2026-01-01T00:00:00Z')]);
    const env = envWith(kv);

    const blocker = putItems(env, 'u1', [item('blocker', '2026-01-01T00:00:00Z')]);
    await kv.fenceSeenPromise;
    const copyBack = copyInventory(env, 'hh:ABC123', 'u1', 'u1');
    await new Promise((resolve) => setTimeout(resolve, 0));
    const leaveWrite = putItems(env, 'u1', [], [{
      id: 'shared',
      deletedAt: new Date(Date.now() + 1000).toISOString(),
      purged: true,
      householdLeave: true,
    }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    kv.releaseFence();
    await Promise.all([blocker, copyBack, leaveWrite]);

    assert.equal(kv.itemWrites, 2);
    assert.deepEqual(
      (JSON.parse(kv.data.get('items:u1')!) as Array<{ id: string }>).map((i) => i.id),
      ['blocker'],
    );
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

  it('does not let a stored household leave marker swallow a real deletion', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'tombstones:hh:ABC123', [{
      id: 'shared',
      deletedAt: new Date(Date.now() - 1000).toISOString(),
      purged: true,
      householdLeave: true,
    }]);
    const env = envWith(kv);

    await putItems(env, 'u1', [], [{
      id: 'shared',
      deletedAt: new Date().toISOString(),
      purged: true,
    }]);

    const tombstones = JSON.parse(kv.data.get('tombstones:hh:ABC123')!) as Array<{ id: string; householdLeave?: boolean }>;
    assert.deepEqual(tombstones.map((t) => t.id), ['shared']);
    assert.equal(tombstones[0]?.householdLeave, undefined);
  });

  it('rolls back a join when the household record disappears while membership commits', async () => {
    class HouseholdVanishingKV extends MemoryKV {
      override async put(key: string, value: string) {
        if (key === 'hhmember:ABC123:u1') this.data.delete('household:ABC123');
        return super.put(key, value);
      }
    }
    const kv = new HouseholdVanishingKV();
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
          // Initial and post-membership checks pass. Teardown begins before
          // the final pre-copy admission check, so rollback cannot have leaked
          // the applicant's personal inventory into the shared namespace.
          if (this.deletionChecks === 3) this.data.set('hhdeleting:ABC123', '1');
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
    assert.equal(kv.data.has('items:hh:ABC123'), false);
  });

  it('rejects a join while a previous leave transfer is still pending', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u2' });
    seed(kv, 'leavecleanup:u1', { code: 'BBB222', copy: true });
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await joinHousehold(new Request('https://worker.test/household/join', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ code: 'ABC123' }),
    }), env);

    assert.equal(res.status, 409);
    assert.equal((JSON.parse(kv.data.get('user:u1')!) as User).household, undefined);
    assert.equal(kv.data.has('hhmember:ABC123:u1'), false);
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

  it('rejects a write that resolved the household owner before teardown began', async () => {
    const kv = new GatedFenceKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    const env = envWith(kv);

    const write = putItems(env, 'u1', [item('shared', '2026-01-01T00:00:00Z')]);
    await kv.fenceSeenPromise;
    kv.data.set('hhdeleting:ABC123', '1');
    kv.releaseFence();

    await assert.rejects(write, /Household is being deleted/);
    assert.equal(kv.data.has('items:hh:ABC123'), false);
  });

  it('does not write a rate-limit retry after household teardown begins', async () => {
    class TeardownDuringRateRetryKV extends MemoryKV {
      itemWrites = 0;
      override async put(key: string, value: string) {
        if (key === 'items:hh:ABC123') {
          this.itemWrites += 1;
          if (this.itemWrites === 1) {
            this.data.set('hhdeleting:ABC123', '1');
            throw new Error('KV PUT failed: 429 Too Many Requests');
          }
        }
        return super.put(key, value);
      }
    }
    const kv = new TeardownDuringRateRetryKV();
    seed(kv, 'user:u1', { ...householdUser, household: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    const env = envWith(kv);

    await assert.rejects(
      putItems(env, 'u1', [item('shared', '2026-01-01T00:00:00Z')]),
      /Household is being deleted/,
    );
    assert.equal(kv.itemWrites, 1);
    assert.equal(kv.data.has('items:hh:ABC123'), false);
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
