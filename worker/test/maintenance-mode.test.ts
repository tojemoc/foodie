import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.ts';
import { maintenanceModeEnabled } from '../src/lib/maintenance.ts';

const ctx = { waitUntil: () => undefined } as never;
const kv = { get: async () => null } as never;

test('maintenance mode blocks API requests with 503', async () => {
  const response = await worker.fetch(
    new Request('https://api.example/items'),
    { FOODIE_KV: kv, MAINTENANCE_MODE: '1' } as never,
    ctx,
  );
  assert.equal(response.status, 503);
  assert.match(await response.text(), /temporarily unavailable/);
});

test('requests pass through when maintenance mode is absent', async () => {
  const response = await worker.fetch(
    new Request('https://api.example/auth/me'),
    { FOODIE_KV: kv, JWT_SECRET: 'test-secret' } as never,
    ctx,
  );
  assert.equal(response.status, 401);
});

test('maintenance predicate accepts the documented truthy spellings only', () => {
  assert.equal(maintenanceModeEnabled({ MAINTENANCE_MODE: '1' }), true);
  assert.equal(maintenanceModeEnabled({ MAINTENANCE_MODE: ' TrUe ' }), true);
  assert.equal(maintenanceModeEnabled({ MAINTENANCE_MODE: 'false' }), false);
  assert.equal(maintenanceModeEnabled({ MAINTENANCE_MODE: '0' }), false);
  assert.equal(maintenanceModeEnabled({}), false);
});
