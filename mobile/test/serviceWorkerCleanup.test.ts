import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

type Listener = (event?: { waitUntil: (promise: Promise<void>) => void }) => void;

type DeleteCache = (key: string, calls: number, remaining: Set<string>) => Promise<boolean>;

async function runWorker(
  deleteCache: DeleteCache,
  initialCaches: string[],
) {
  const listeners: Record<string, Listener> = {};
  const order: string[] = [];
  const remaining = new Set(initialCaches);
  const callsByKey = new Map<string, number>();
  const navigations: string[] = [];
  const self = {
    addEventListener(type: string, listener: Listener) { listeners[type] = listener; },
    skipWaiting() { order.push('skipWaiting'); },
    registration: {
      unregister: async () => { order.push('unregister'); },
    },
    clients: {
      matchAll: async () => [{
        url: 'https://foodie.tjm.sk/',
        navigate: async (url: string) => { navigations.push(url); },
      }],
    },
  };
  const caches = {
    keys: async () => [...remaining],
    delete: async (key: string) => {
      const calls = (callsByKey.get(key) ?? 0) + 1;
      callsByKey.set(key, calls);
      order.push(`delete:${key}:${calls}`);
      return deleteCache(key, calls, remaining);
    },
  };

  vm.runInNewContext(source, { self, caches });
  listeners.install();
  let completion: Promise<void> | undefined;
  listeners.activate({ waitUntil: (promise) => { completion = promise; } });
  let completionError: unknown;
  try {
    await completion;
  } catch (error) {
    completionError = error;
  }

  return { order, remaining, navigations, callsByKey, completionError };
}

test('legacy service worker cleanup retries failed cache deletion before unregistering', async () => {
  const result = await runWorker(async (key, calls, remainingCaches) => {
    if (key === 'workbox' && calls === 1) throw new Error('transient cache failure');
    remainingCaches.delete(key);
    return true;
  }, ['workbox']);

  assert.deepEqual(result.order, [
    'skipWaiting',
    'delete:workbox:1',
    'delete:workbox:2',
    'unregister',
  ]);
  assert.deepEqual(result.navigations, ['https://foodie.tjm.sk/']);
  assert.equal(result.callsByKey.get('workbox'), 2);
  assert.equal(result.remaining.size, 0);
  assert.equal(result.completionError, undefined);
});

test('legacy service worker cleanup treats already absent caches as cleaned', async () => {
  const result = await runWorker(async (key, _calls, remainingCaches) => {
    remainingCaches.delete(key);
    return false;
  }, ['already-absent']);

  assert.deepEqual(result.order, ['skipWaiting', 'delete:already-absent:1', 'unregister']);
  assert.deepEqual(result.navigations, ['https://foodie.tjm.sk/']);
  assert.equal(result.remaining.size, 0);
});

test('legacy service worker cleanup does not unregister when deletion keeps failing', async () => {
  const result = await runWorker(async () => {
    throw new Error('persistent cache failure');
  }, ['workbox']);

  assert.deepEqual(result.order, ['skipWaiting', 'delete:workbox:1', 'delete:workbox:2']);
  assert.deepEqual(result.navigations, []);
  assert.equal(result.remaining.size, 1);
  assert.equal((result.completionError as { message?: string }).message, 'Legacy cache cleanup failed');
});
