import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeItems } from '../src/items/merge';
import type { Item } from '../src/items/types';

function item(partial: Partial<Item> & Pick<Item, 'id' | 'updatedAt'>): Item {
  return {
    name: 'x',
    number: '',
    format: 'NONE',
    category: 'grocery',
    notes: '',
    color: '#000',
    emoji: '🍎',
    createdAt: partial.updatedAt,
    ...partial,
  };
}

describe('mergeItems', () => {
  it('applies last-write-wins and tombstones', () => {
    const local = [item({ id: 'a', name: 'Local', updatedAt: '2026-01-02T00:00:00.000Z' })];
    const remote = [
      item({ id: 'a', name: 'Remote', updatedAt: '2026-01-01T00:00:00.000Z' }),
      item({ id: 'b', name: 'Only remote', updatedAt: '2026-01-01T00:00:00.000Z' }),
    ];
    const { items, tombstones } = mergeItems(
      local,
      remote,
      [{ id: 'b', deletedAt: '2026-01-03T00:00:00.000Z' }],
      [],
    );
    assert.equal(items.find((c) => c.id === 'a')?.name, 'Local');
    assert.equal(items.find((c) => c.id === 'b'), undefined);
    assert.equal(tombstones.length, 1);
  });

  it('keeps the trash snapshot over a bare tombstone', () => {
    const snapshot = item({ id: 'b', name: 'Gone', updatedAt: '2026-01-01T00:00:00.000Z' });
    const { tombstones } = mergeItems(
      [],
      [],
      [{ id: 'b', deletedAt: '2026-01-03T00:00:00.000Z', item: snapshot }],
      [{ id: 'b', deletedAt: '2026-01-02T00:00:00.000Z' }],
    );
    assert.equal(tombstones.length, 1);
    assert.equal(tombstones[0]?.item?.name, 'Gone');
  });

  it('lets restore/purge markers outrank a snapshot copy', () => {
    const snapshot = item({ id: 'b', updatedAt: '2026-01-01T00:00:00.000Z' });
    const remoteCopy = { id: 'b', deletedAt: '2026-01-02T00:00:00.000Z', item: snapshot };

    const restored = mergeItems([], [], [
      { ...remoteCopy, restoredAt: '2026-01-04T00:00:00.000Z' },
    ], [remoteCopy]);
    assert.equal(restored.tombstones[0]?.restoredAt, '2026-01-04T00:00:00.000Z');

    const purged = mergeItems([], [], [
      { id: 'b', deletedAt: '2026-01-02T00:00:00.000Z', purged: true },
    ], [remoteCopy]);
    assert.equal(purged.tombstones[0]?.purged, true);
    assert.equal(purged.tombstones[0]?.item, undefined);
  });

  it('drops leave suppression tombstones when the item is visible remotely again', () => {
    const visibleAgain = item({ id: 'shared', updatedAt: '2026-01-01T00:00:00.000Z' });
    const merged = mergeItems([], [visibleAgain], [
      { id: 'shared', deletedAt: '2026-01-02T00:00:00.000Z', purged: true, householdLeave: true },
    ], []);
    assert.deepEqual(merged.items.map((i) => i.id), ['shared']);
    assert.deepEqual(merged.tombstones, []);
  });

  it('keeps server leave suppression tombstones even when the response also has the item', () => {
    const visible = item({ id: 'shared', updatedAt: '2026-01-01T00:00:00.000Z' });
    const marker = { id: 'shared', deletedAt: '2026-01-02T00:00:00.000Z', purged: true, householdLeave: true };
    const merged = mergeItems([], [visible], [], [marker]);
    assert.deepEqual(merged.items, []);
    assert.equal(merged.tombstones[0]?.householdLeave, true);
  });

  it('uses household-leave version cutoffs without hiding newer personal writes', () => {
    const marker = {
      id: 'shared',
      deletedAt: '2026-01-03T00:00:00.000Z',
      purged: true,
      householdLeave: true,
      householdCode: 'ABC123',
      itemUpdatedAt: '2026-01-02T00:00:00.000Z',
    };
    const stale = mergeItems(
      [item({ id: 'shared', updatedAt: '2026-01-01T00:00:00.000Z' })],
      [],
      [marker],
      [],
    );
    assert.deepEqual(stale.items, []);

    const newer = mergeItems(
      [item({ id: 'shared', updatedAt: '2026-01-02T12:00:00.000Z' })],
      [],
      [marker],
      [],
    );
    assert.deepEqual(newer.items.map((i) => i.id), ['shared']);
  });

  it('prefers an ordinary deletion over a leave marker for the same item', () => {
    const leaveMarker = {
      id: 'shared',
      deletedAt: '2026-01-02T00:00:00.000Z',
      purged: true,
      householdLeave: true,
      itemUpdatedAt: '2026-01-01T00:00:00.000Z',
    };
    const merged = mergeItems(
      [item({ id: 'shared', updatedAt: '2026-01-02T00:00:00.000Z' })],
      [],
      [{ id: 'shared', deletedAt: '2026-01-03T00:00:00.000Z' }],
      [leaveMarker],
    );
    assert.deepEqual(merged.items, []);
    assert.equal(merged.tombstones[0]?.householdLeave, undefined);
  });

  it('keeps the leave cutoff when an older purged deletion has the same score', () => {
    const leaveMarker = {
      id: 'shared',
      deletedAt: '2026-01-03T00:00:00.000Z',
      purged: true,
      householdLeave: true,
      itemUpdatedAt: '2026-01-02T00:00:00.000Z',
    };
    const merged = mergeItems(
      [item({ id: 'shared', updatedAt: '2026-01-04T00:00:00.000Z' })],
      [],
      [],
      [
        leaveMarker,
        { id: 'shared', deletedAt: '2026-01-01T00:00:00.000Z', purged: true },
      ],
    );
    assert.deepEqual(merged.items.map((i) => i.id), ['shared']);
    assert.equal(merged.tombstones[0]?.householdLeave, true);
  });

  it('keeps restore suppression and leave cutoff as independent tombstones', () => {
    const leaveMarker = {
      id: 'shared',
      deletedAt: '2026-01-03T00:00:00.000Z',
      purged: true,
      householdLeave: true,
      itemUpdatedAt: '2026-01-02T00:00:00.000Z',
    };
    const restoreMarker = {
      id: 'shared',
      deletedAt: '2026-01-01T00:00:00.000Z',
      restoredAt: '2026-01-04T00:00:00.000Z',
      item: item({ id: 'shared', updatedAt: '2026-01-01T00:00:00.000Z' }),
    };
    const merged = mergeItems(
      [item({ id: 'shared', updatedAt: '2026-01-05T00:00:00.000Z' })],
      [],
      [],
      [leaveMarker, restoreMarker],
    );
    assert.deepEqual(merged.items, []);
    assert.equal(merged.tombstones.length, 2);
    assert.equal(merged.tombstones.some((t) => t.restoredAt), true);
    assert.equal(merged.tombstones.some((t) => t.householdLeave), true);
  });

  it('keeps a concurrent personal edit while suppressing stale shared items', () => {
    const merged = mergeItems([
      item({ id: 'milk', updatedAt: '2026-01-01T00:00:00.000Z' }),
      item({ id: 'eggs', updatedAt: '2026-01-03T00:00:00.000Z' }),
    ], [], [
      { id: 'milk', deletedAt: '2026-01-02T00:00:00.000Z', purged: true, householdLeave: true },
    ], []);
    assert.deepEqual(merged.items.map((i) => i.id), ['eggs']);
  });

  it('keeps leave suppression tombstones while the item is absent remotely', () => {
    const merged = mergeItems([], [], [
      { id: 'shared', deletedAt: '2026-01-02T00:00:00.000Z', purged: true, householdLeave: true },
    ], []);
    assert.equal(merged.tombstones[0]?.householdLeave, true);
  });

});
