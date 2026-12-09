import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { issueToken, verifyToken } from '../src/auth/jwt.ts';
import { deleteAccountData } from '../src/lib/kv.ts';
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

  async list({ prefix }: { prefix: string }) {
    return {
      keys: [...this.data.keys()]
        .filter((name) => name.startsWith(prefix))
        .sort()
        .map((name) => ({ name })),
      list_complete: true,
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
