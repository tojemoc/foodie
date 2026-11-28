import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { placementLabel } from '../src/items/types.ts';

describe('placementLabel', () => {
  it('maps default ids and names to display names', () => {
    assert.equal(placementLabel('pantry'), 'Pantry');
    assert.equal(placementLabel('Fridge'), 'Fridge');
  });

  it('keeps free-text placements from the PWA / custom input', () => {
    assert.equal(placementLabel('Cupboard'), 'Cupboard');
    assert.equal(placementLabel('cellar'), 'Cellar');
  });

  it('labels missing placement as Unplaced', () => {
    assert.equal(placementLabel(undefined), 'Unplaced');
    assert.equal(placementLabel(''), 'Unplaced');
  });
});
