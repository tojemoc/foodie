import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryKV } from './helpers/memory-kv.ts';

describe('MemoryKV list', () => {
  it('orders keys by UTF-8 bytes before applying a limit', async () => {
    const kv = new MemoryKV();
    kv.data.set('user:z', '{}');
    kv.data.set('user:é', '{}');
    kv.data.set('user:a', '{}');

    const page = await kv.list({ prefix: 'user:', limit: 2 });

    assert.deepEqual(
      page.keys.map((key) => key.name),
      ['user:a', 'user:z'],
    );
  });
});
