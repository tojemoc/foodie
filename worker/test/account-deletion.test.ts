import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { issueToken, verifyToken } from '../src/auth/jwt.ts';
import { deleteAccount as deleteAccountEndpoint } from '../src/auth/delete-account.ts';
import { leaveHousehold } from '../src/household.ts';
import { copyInventory, deleteAccountData, putItems, putUser, putUserPrefs } from '../src/lib/kv.ts';
import type { User } from '../src/types.ts';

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

  async list({ prefix, cursor, limit }: { prefix: string; cursor?: string; limit?: number }) {
    const names = [...this.data.keys()]
      .filter((name) => name.startsWith(prefix))
      .sort();
    const start = cursor ? Number(cursor) : 0;
    const page = names.slice(start, limit ? start + limit : undefined);
    const end = start + page.length;
    return {
      keys: page.map((name) => ({ name })),
      list_complete: end >= names.length,
      cursor: String(end),
    };
  }
}

function envWith(kv: MemoryKV) {
  return { FOODIE_KV: kv, JWT_SECRET: 'test-secret' } as never;
}

function seed(kv: MemoryKV, key: string, value: unknown) {
  kv.data.set(key, typeof value === 'string' ? value : JSON.stringify(value));
}

const user: User = {
  id: 'u1',
  username: 'jakub',
  email: 'jakub@example.com',
  createdAt: '2026-01-01T00:00:00.000Z',
};

describe('deleteAccountData', () => {
  it('aborts incomplete creator teardown instead of leaving a household fenced', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...user, household: 'ABC123' });
    seed(kv, 'email:jakub@example.com', 'u1');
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
    seed(kv, 'hhdeleting:ABC123', '1');
    seed(kv, 'deletehouseholdcleanup:u1', {
      code: 'ABC123',
      createdBy: 'u1',
      memberIds: ['u1', 'u2'],
      membersCaptured: true,
    });

    await deleteAccountData(envWith(kv), { ...user, household: 'ABC123' });

    assert.equal(kv.data.has('hhdeleting:ABC123'), false);
    assert.equal(kv.data.has('deletehouseholdcleanup:u1'), false);
    assert.equal(kv.data.has('household:ABC123'), true);
    assert.equal(kv.data.has('hhmember:ABC123:u2'), true);
  });

  it('removes an owned teardown marker even before its cleanup journal exists', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', { ...user, household: 'ABC123' });
    seed(kv, 'email:jakub@example.com', 'u1');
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
    seed(kv, 'hhdeleting:ABC123', 'u1');

    await deleteAccountData(envWith(kv), { ...user, household: 'ABC123' });

    assert.equal(kv.data.has('hhdeleting:ABC123'), false);
    assert.equal(kv.data.has('household:ABC123'), true);
    assert.equal(kv.data.has('hhmember:ABC123:u2'), true);
  });

  it('erases personal, auth, push, and sole-household records', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', user);
    seed(kv, 'email:jakub@example.com', 'u1');
    seed(kv, 'items:u1', []);
    seed(kv, 'cards:u1', []);
    seed(kv, 'tombstones:u1', []);
    seed(kv, 'prefs:u1', {});
    seed(kv, 'digeststamp:u1', {});
    seed(kv, 'pushsub:u1:abc', {});
    seed(kv, 'hhimported:u1:ABC123:milk:2026-01-01T00%3A00%3A00Z', '1');
    seed(kv, 'cred:own', { userId: 'u1' });
    seed(kv, 'cred:other', { userId: 'u2' });
    seed(kv, 'challenge:own-id', { userId: 'u1' });
    seed(kv, 'challenge:own-email', { email: 'jakub@example.com' });
    seed(kv, 'challenge:other', { userId: 'u2' });
    seed(kv, 'magiclink:own-id', { userId: 'u1', email: 'jakub@example.com' });
    seed(kv, 'magiclink:other', { userId: 'u2', email: 'other@example.com' });
    seed(kv, 'magiccode:jakub@example.com:123456', {});
    seed(kv, 'magicfail:1.1.1.1:jakub%40example.com:slot', '1');
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'household:ABC123', { code: 'ABC123' });
    seed(kv, 'items:hh:ABC123', []);
    seed(kv, 'cards:hh:ABC123', []);
    seed(kv, 'tombstones:hh:ABC123', []);

    await deleteAccountData(envWith(kv), user);

    const erased = [
      'user:u1',
      'email:jakub@example.com',
      'items:u1',
      'cards:u1',
      'tombstones:u1',
      'prefs:u1',
      'digeststamp:u1',
      'pushsub:u1:abc',
      'hhimported:u1:ABC123:milk:2026-01-01T00%3A00%3A00Z',
      'cred:own',
      'challenge:own-id',
      'challenge:own-email',
      'magiclink:own-id',
      'magiccode:jakub@example.com:123456',
      'magicfail:1.1.1.1:jakub%40example.com:slot',
      'hhmember:ABC123:u1',
      'household:ABC123',
      'items:hh:ABC123',
      'cards:hh:ABC123',
      'tombstones:hh:ABC123',
    ];
    for (const key of erased) assert.equal(kv.data.has(key), false, key);

    assert.equal(kv.data.has('cred:other'), true);
    assert.equal(kv.data.has('challenge:other'), true);
    assert.equal(kv.data.has('magiclink:other'), true);
    assert.equal(kv.data.has('userwritefence:u1'), true);
  });



  it('resumes persisted household cleanup after membership keys are gone', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', user);
    seed(kv, 'email:jakub@example.com', 'u1');
    seed(kv, 'deletehouseholds:u1', ['ABC123']);
    seed(kv, 'household:ABC123', { code: 'ABC123' });
    seed(kv, 'items:hh:ABC123', [{ id: 'milk' }]);

    await deleteAccountData(envWith(kv), user);

    assert.equal(kv.data.has('deletehouseholds:u1'), false);
    assert.equal(kv.data.has('household:ABC123'), false);
    assert.equal(kv.data.has('items:hh:ABC123'), false);
  });

  it('does not let a later user upsert resurrect a deleted account', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', user);
    seed(kv, 'email:jakub@example.com', 'u1');
    const env = envWith(kv);

    await deleteAccountData(env, user);
    await assert.rejects(() => putUser(env, user), /Account was deleted/);
    assert.equal(kv.data.has('user:u1'), false);
  });







  it('does not rerun a completed teardown scan on later deletion retries', async () => {
    class CountingKV extends MemoryKV {
      teardownLists = 0;
      override async list(options: { prefix: string; cursor?: string; limit?: number }) {
        if (options.prefix === 'hhdeleting:') this.teardownLists += 1;
        return super.list(options);
      }
    }
    const kv = new CountingKV();
    seed(kv, 'user:u1', user);
    seed(kv, 'email:jakub@example.com', 'u1');
    for (let i = 0; i < 101; i++) seed(kv, `hhdeleting:H${i}`, i === 0 ? 'u1' : 'u2');
    for (let i = 0; i < 101; i++) seed(kv, `cred:c${i}`, { userId: 'u2' });

    await assert.rejects(deleteAccountData(envWith(kv), user), /incomplete/i);
    await assert.rejects(deleteAccountData(envWith(kv), user), /incomplete/i);
    await deleteAccountData(envWith(kv), user);

    assert.equal(kv.teardownLists, 2);
    assert.equal(kv.data.has('deletescan:hhdeleting:u1'), false);
    assert.equal(kv.data.has('hhdeleting:H0'), false);
    assert.equal(kv.data.has('hhdeleting:H1'), true);
  });

  it('clears completed teardown scan progress when deletion rolls back', async () => {
    class CleanupFailureKV extends MemoryKV {
      override async put(key: string, value: string) {
        if (key === 'deletehouseholds:u1') throw new Error('cleanup write failed');
        return super.put(key, value);
      }
    }
    const kv = new CleanupFailureKV();
    seed(kv, 'user:u1', { ...user, household: 'ABC123' });
    seed(kv, 'email:jakub@example.com', 'u1');
    seed(kv, 'hhdeleting:ABC123', 'u1');

    await assert.rejects(deleteAccountData(envWith(kv), { ...user, household: 'ABC123' }), /cleanup write failed/);

    assert.equal(kv.data.has('userwritefence:u1'), false);
    assert.equal(kv.data.has('deletescan:hhdeleting:u1'), false);
    assert.equal(kv.data.has('hhdeleting:ABC123'), false);
  });

  it('resumes bounded credential scans across deletion retries', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', user);
    seed(kv, 'email:jakub@example.com', 'u1');
    for (let i = 0; i < 100; i++) {
      seed(kv, `cred:${String(i).padStart(3, '0')}`, { userId: 'other' });
    }
    seed(kv, 'cred:own', { userId: 'u1' });

    await assert.rejects(() => deleteAccountData(envWith(kv), user), /needs another retry/);
    assert.equal(kv.data.has('deletescan:cred:u1'), true);
    assert.equal(kv.data.has('userwritefence:u1'), true);

    await deleteAccountData(envWith(kv), user);
    assert.equal(kv.data.has('deletescan:cred:u1'), false);
    assert.equal(kv.data.has('cred:own'), false);
    assert.equal(kv.data.has('user:u1'), false);
  });

  it('fences inventory and preference writes for the deleted account', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', user);
    seed(kv, 'userwritefence:u1', '1');
    const env = envWith(kv);

    await assert.rejects(
      () => putItems(env, 'u1', [{ id: 'milk' } as never]),
      /Account was deleted/,
    );
    await assert.rejects(
      () => putUserPrefs(env, 'u1', {
        emailDigest: true,
        timezone: 'Europe/Bratislava',
        updatedAt: new Date().toISOString(),
      }),
      /Account was deleted/,
    );

    await assert.rejects(
      () => copyInventory(env, 'hh:ABC123', 'u1', 'u1'),
      /Account was deleted/,
    );

    assert.equal(kv.data.has('items:u1'), false);
    assert.equal(kv.data.has('prefs:u1'), false);
  });

  it('undoes a checkpoint write that lands after account deletion is fenced', async () => {
    class FencingKV extends MemoryKV {
      override async put(key: string, value: string) {
        if (key.startsWith('hhimported:u1:')) this.data.set('userwritefence:u1', '1');
        return super.put(key, value);
      }
    }
    const kv = new FencingKV();
    seed(kv, 'items:u1', [{ id: 'milk', updatedAt: '2026-01-01T00:00:00Z' }]);
    const env = envWith(kv);

    await assert.rejects(
      () => copyInventory(env, 'u1', 'hh:ABC123', 'u1'),
      /Account was deleted/,
    );
    const checkpointKeys = [...kv.data.keys()].filter((key) => key.startsWith('hhimported:u1:'));
    assert.deepEqual(checkpointKeys, []);
  });

  it('keeps normal inventory saves available for active accounts', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', user);
    const env = envWith(kv);

    await putItems(env, 'u1', [{
      id: 'milk',
      name: 'Milk',
      number: '',
      format: 'NONE',
      category: 'dairy',
      notes: '',
      color: '',
      emoji: '',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }]);

    assert.equal(JSON.parse(kv.data.get('items:u1') ?? '[]').length, 1);
  });





  it('uses leavecleanup as a household target before erasing it', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', user);
    seed(kv, 'email:jakub@example.com', 'u1');
    seed(kv, 'leavecleanup:u1', { code: 'ABC123' });
    seed(kv, 'household:ABC123', { code: 'ABC123' });
    seed(kv, 'items:hh:ABC123', [{ id: 'milk' }]);

    await deleteAccountData(envWith(kv), user);

    assert.equal(kv.data.has('household:ABC123'), false);
    assert.equal(kv.data.has('items:hh:ABC123'), false);
    assert.equal(kv.data.has('leavecleanup:u1'), false);
  });

  it('retains household inventory and retry state when the final leave copy fails', async () => {
    class FailingKV extends MemoryKV {
      personalItemWrites = 0;
      fail = true;

      override async put(key: string, value: string) {
        if (key === 'items:u1') {
          this.personalItemWrites++;
          if (this.personalItemWrites === 1) {
            const result = await super.put(key, value);
            seed(this, 'items:hh:ABC123', [
              { id: 'shared', updatedAt: '2026-01-01T00:00:00Z' },
              { id: 'late-shared', updatedAt: '2026-01-02T00:00:00Z' },
            ]);
            return result;
          }
          if (this.fail && this.personalItemWrites === 2) {
            throw new Error('temporary KV failure');
          }
        }
        return super.put(key, value);
      }
    }
    const kv = new FailingKV();
    const householdUser = { ...user, household: 'ABC123' };
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'household:ABC123', { code: 'ABC123', createdBy: 'u1' });
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'items:hh:ABC123', [{ id: 'shared', updatedAt: '2026-01-01T00:00:00Z' }]);
    const env = envWith(kv);
    const token = await issueToken('u1', env);
    const leave = () => leaveHousehold(new Request('https://worker.test/household/leave', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }), env);

    await assert.rejects(() => leave(), /temporary KV failure/);
    assert.equal(kv.data.has('household:ABC123'), true);
    assert.equal(kv.data.has('items:hh:ABC123'), true);
    assert.equal(kv.data.has('leavecleanup:u1'), true);
    assert.equal(kv.data.has('hhmember:ABC123:u1'), false);

    kv.fail = false;
    const res = await leave();
    assert.equal(res.status, 200);
    assert.equal(kv.data.has('household:ABC123'), false);
    assert.equal(kv.data.has('items:hh:ABC123'), false);
    assert.equal(kv.data.has('leavecleanup:u1'), false);
  });

  it('uses user.household when the membership key is missing', async () => {
    const kv = new MemoryKV();
    const householdUser = { ...user, household: 'ABC123' };
    seed(kv, 'user:u1', householdUser);
    seed(kv, 'email:jakub@example.com', 'u1');
    seed(kv, 'household:ABC123', { code: 'ABC123' });
    seed(kv, 'items:hh:ABC123', [{ id: 'milk' }]);

    await deleteAccountData(envWith(kv), householdUser);

    assert.equal(kv.data.has('household:ABC123'), false);
    assert.equal(kv.data.has('items:hh:ABC123'), false);
  });

  it('writes the deletion marker once and retries a rate-limited write', async () => {
    class RateLimitedKV extends MemoryKV {
      markerWrites = 0;
      failNext = true;

      override async put(key: string, value: string) {
        if (key === 'userdeletion:u1') {
          this.markerWrites++;
          if (this.failNext) {
            this.failNext = false;
            throw new Error('KV rate limit exceeded');
          }
        }
        return super.put(key, value);
      }
    }
    const kv = new RateLimitedKV();
    seed(kv, 'user:u1', user);
    seed(kv, 'email:jakub@example.com', 'u1');

    await deleteAccountData(envWith(kv), user);

    assert.equal(kv.markerWrites, 2);
    assert.equal(kv.data.has('user:u1'), false);
    assert.equal(kv.data.has('email:jakub@example.com'), false);
    assert.equal(JSON.parse(kv.data.get('userdeletion:u1') ?? '{}').state, 'deleted');
  }, { timeout: 3000 });

  it('keeps post-marker checkpoint scan failures pending and resumable', async () => {
    class ScanFailingKV extends MemoryKV {
      fail = true;
      override async list(options: { prefix: string; cursor?: string; limit?: number }) {
        if (this.fail && options.prefix === 'hhimported:u1:' && this.data.has('userdeletion:u1')) {
          throw new Error('temporary scan failure');
        }
        return super.list(options);
      }
    }
    const kv = new ScanFailingKV();
    seed(kv, 'user:u1', user);
    seed(kv, 'email:jakub@example.com', 'u1');
    seed(kv, 'hhimported:u1:ABC123:#batch:one', [{
      id: 'milk',
      updatedAt: '2026-01-01T00:00:00Z',
      generation: 'g1',
    }]);
    const env = envWith(kv);

    await assert.rejects(() => deleteAccountData(env, user), /needs another retry/);
    assert.equal(kv.data.has('userdeletion:u1'), true);
    assert.equal(kv.data.has('userwritefence:u1'), true);
    assert.equal(kv.data.has('user:u1'), true);

    kv.fail = false;
    await deleteAccountData(env, user);
    assert.equal(kv.data.has('hhimported:u1:ABC123:#batch:one'), false);
    assert.equal(kv.data.has('user:u1'), false);
    assert.equal(kv.data.has('email:jakub@example.com'), false);
  });

  it('keeps shared inventory when another household member remains', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', user);
    seed(kv, 'email:jakub@example.com', 'u1');
    seed(kv, 'hhmember:ABC123:u1', '1');
    seed(kv, 'hhmember:ABC123:u2', '1');
    seed(kv, 'household:ABC123', { code: 'ABC123' });
    seed(kv, 'items:hh:ABC123', [{ id: 'milk' }]);

    await deleteAccountData(envWith(kv), user);

    assert.equal(kv.data.has('hhmember:ABC123:u1'), false);
    assert.equal(kv.data.has('hhmember:ABC123:u2'), true);
    assert.equal(kv.data.has('household:ABC123'), true);
    assert.equal(kv.data.has('items:hh:ABC123'), true);
  });
});

describe('verifyToken account existence', () => {
  it('rejects a valid token after the user record is deleted', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', user);
    const env = envWith(kv);
    const token = await issueToken('u1', env);
    const request = () => new Request('https://worker.test', {
      headers: { Authorization: `Bearer ${token}` },
    });

    assert.equal((await verifyToken(request(), env)).userId, 'u1');
    kv.data.delete('user:u1');
    assert.equal((await verifyToken(request(), env)).error, 'Account not found');
  });
});


describe('delete account endpoint retries', () => {
  function authedDelete(token: string) {
    return new Request('https://worker.test/auth/account', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
  }

  it('treats a valid token for an already-absent account as idempotent success', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', user);
    const env = envWith(kv);
    const token = await issueToken('u1', env);
    kv.data.delete('user:u1');

    const res = await deleteAccountEndpoint(authedDelete(token), env);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, alreadyDeleted: true });
  });



  it('returns an explicit pending response for bounded-scan continuation', async () => {
    const kv = new MemoryKV();
    seed(kv, 'user:u1', user);
    seed(kv, 'email:jakub@example.com', 'u1');
    for (let i = 0; i < 101; i++) {
      seed(kv, `cred:${String(i).padStart(3, '0')}`, { userId: 'other' });
    }
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    const res = await deleteAccountEndpoint(authedDelete(token), env);
    assert.equal(res.status, 409);
    assert.equal((await res.json()).deletionPending, true);
  });

  it('keeps arbitrary authentication failures as errors', async () => {
    const kv = new MemoryKV();
    const res = await deleteAccountEndpoint(
      new Request('https://worker.test/auth/account', { method: 'DELETE' }),
      envWith(kv),
    );
    assert.equal(res.status, 401);
  });
});

describe('verifyToken lookup failures', () => {
  it('propagates KV lookup errors instead of reporting a malformed token', async () => {
    class FailingKV extends MemoryKV {
      override async get(key: string, type?: string) {
        if (key.startsWith('user:')) throw new Error('KV unavailable');
        return super.get(key, type);
      }
    }
    const kv = new FailingKV();
    const env = envWith(kv);
    const token = await issueToken('u1', env);

    await assert.rejects(
      () => verifyToken(new Request('https://worker.test', {
        headers: { Authorization: `Bearer ${token}` },
      }), env),
      /KV unavailable/,
    );
  });
});
