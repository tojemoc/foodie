import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Item } from '../src/items/types.ts';
import * as store from '../src/items/store.ts';
import * as sync from '../src/items/sync.ts';

const storage = new Map<string, string>();
let failStorageWrites = false;
(globalThis as { window?: unknown }).window = {
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (failStorageWrites) throw new Error('storage unavailable');
      storage.set(key, value);
    },
    removeItem: (key: string) => void storage.delete(key),
  },
};

function item(id: string): Item {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    id,
    name: id,
    number: '',
    format: 'NONE',
    category: 'grocery',
    notes: '',
    color: '#000',
    emoji: '🍎',
    createdAt: now,
    updatedAt: now,
  };
}

function resetInventory() {
  store.setItems([]);
  store.setTombstones([]);
}

describe('inventory sync mutation revisions', () => {
  it('reports success when the uploaded inventory snapshot stays current', async () => {
    resetInventory();
    store.addItem(item('milk'));
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch;
    try {
      assert.equal(await sync.pushToRemote(), true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('returns false when the inventory changes during upload', async () => {
    resetInventory();
    store.addItem(item('milk'));
    const originalFetch = globalThis.fetch;
    let respond: ((response: Response) => void) | undefined;
    globalThis.fetch = (async () => new Promise<Response>((resolve) => {
      respond = resolve;
    })) as typeof fetch;
    try {
      const upload = sync.pushToRemote();
      await new Promise((resolve) => setTimeout(resolve, 0));
      store.addItem(item('eggs'));
      respond?.(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      assert.equal(await upload, false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('does not treat a sync publication as a local edit during upload', async () => {
    resetInventory();
    store.addItem(item('milk'));
    const originalFetch = globalThis.fetch;
    let respond: ((response: Response) => void) | undefined;
    globalThis.fetch = (async () => new Promise<Response>((resolve) => {
      respond = resolve;
    })) as typeof fetch;
    try {
      const upload = sync.pushToRemote();
      await new Promise((resolve) => setTimeout(resolve, 0));
      store.setItems([item('milk')]);
      respond?.(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      assert.equal(await upload, true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rolls back a failed restore after sync-only invalidation', async () => {
    resetInventory();
    const deletedAt = new Date().toISOString();
    store.setTombstones([{ id: 'gone', deletedAt, item: item('gone') }]);
    failStorageWrites = true;
    try {
      const restore = store.restoreTombstone('gone');
      store.invalidateInventorySync();
      await assert.rejects(restore);
      assert.equal(store.getItems().length, 0);
      assert.equal(store.getTombstones()[0]?.restoredAt, undefined);
    } finally {
      failStorageWrites = false;
    }
  });

  it('invalidates uploads started under an older storage generation', async () => {
    resetInventory();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('stale upload must not start');
    }) as typeof fetch;
    try {
      const generation = store.getStorageGeneration();
      store.invalidateInventorySync();
      assert.equal(await sync.pushToRemote(generation), false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
