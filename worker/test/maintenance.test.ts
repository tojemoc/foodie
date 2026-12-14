import assert from 'node:assert/strict';
import test from 'node:test';
import { maintenanceModeEnabled } from '../src/lib/maintenance.ts';

test('maintenance mode preserves the cutover predicate semantics', () => {
  assert.equal(maintenanceModeEnabled({ MAINTENANCE_MODE: '1' }), true);
  assert.equal(maintenanceModeEnabled({ MAINTENANCE_MODE: ' TrUe ' }), true);
  assert.equal(maintenanceModeEnabled({ MAINTENANCE_MODE: 'false' }), false);
  assert.equal(maintenanceModeEnabled({ MAINTENANCE_MODE: '0' }), false);
  assert.equal(maintenanceModeEnabled({}), false);
});
