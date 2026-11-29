import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_PLACEMENTS, placementLabel, setPlaceRegistry } from '../src/items/types.ts';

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

  it('follows place renames and custom places from the registry', () => {
    setPlaceRegistry([
      { id: 'fridge', name: 'Cold box', emoji: '🧊' },
      { id: 'cellar-1', name: 'Cellar', emoji: '🫙' },
    ]);
    try {
      assert.equal(placementLabel('fridge'), 'Cold box');
      assert.equal(placementLabel('Cellar'), 'Cellar');
      assert.equal(placementLabel('cellar-1'), 'Cellar');
    } finally {
      setPlaceRegistry(DEFAULT_PLACEMENTS);
    }
    assert.equal(placementLabel('fridge'), 'Fridge');
  });
});
