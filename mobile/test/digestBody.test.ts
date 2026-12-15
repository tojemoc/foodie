import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildExpiryDigestBody } from '../src/notifications/digestBody.ts';
import type { Item } from '../src/items/types.ts';

function item(name: string, expiryDate: string): Item {
  return {
    id: name,
    name,
    number: '',
    format: 'MANUAL',
    category: 'grocery',
    notes: '',
    expiryDate,
    color: '#000',
    emoji: '🥗',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

describe('buildExpiryDigestBody', () => {
  it('groups items expiring in the next seven days by day', () => {
    const body = buildExpiryDigestBody(
      [
        item('Cheese', '2026-12-15'),
        item('Milk', '2026-12-13'),
        item('Bread', '2026-12-14'),
        item('Expired', '2026-12-12'),
        item('Later', '2026-12-20'),
      ],
      new Date(2026, 11, 13, 12),
    );

    assert.equal(body, 'Today: Milk · Tomorrow: Bread · 15.12.2026: Cheese');
  });

  it('lists several items and summarizes the remainder', () => {
    const body = buildExpiryDigestBody(
      Array.from({ length: 9 }, (_, i) =>
        item(`Item ${String(i + 1).padStart(2, '0')}`, '2026-12-13'),
      ),
      new Date(2026, 11, 13, 12),
    );

    assert.equal(
      body,
      'Today: Item 01, Item 02, Item 03, Item 04, Item 05, Item 06, Item 07, Item 08 (+1 more)',
    );
  });
});
