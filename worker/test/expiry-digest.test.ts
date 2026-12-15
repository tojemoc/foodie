import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildExpiryPushBody, digestDeliveryEnabled, filterExpiringSoon, localClock } from '../src/scheduled/expiry-digest.ts';
import type { Item } from '../src/types.ts';

function item(partial: Partial<Item> & { name: string; expiryDate: string }): Item {
  return {
    id: partial.id ?? crypto.randomUUID(),
    name: partial.name,
    number: '',
    format: 'MANUAL',
    category: 'grocery',
    notes: '',
    expiryDate: partial.expiryDate,
    placement: partial.placement ?? 'pantry',
    color: '#000',
    emoji: '🥗',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

describe('filterExpiringSoon', () => {
  it('includes items within the next 7 local calendar days', () => {
    const today = '2026-09-28';
    const rows = filterExpiringSoon(
      [
        item({ name: 'today', expiryDate: '2026-09-28' }),
        item({ name: 'week', expiryDate: '2026-10-04' }),
        item({ name: 'later', expiryDate: '2026-10-05' }),
        item({ name: 'past', expiryDate: '2026-09-27' }),
      ],
      today,
    );
    assert.deepEqual(
      rows.map(r => r.name),
      ['today', 'week'],
    );
  });
});

describe('localClock', () => {
  it('resolves Europe/Bratislava hour and date', () => {
    // 2026-09-28 06:30 UTC = 08:30 CEST (UTC+2)
    const clock = localClock(new Date('2026-09-28T06:30:00.000Z'), 'Europe/Bratislava');
    assert.equal(clock.hour, 8);
    assert.equal(clock.date, '2026-09-28');
  });
});

describe('digestDeliveryEnabled', () => {
  it('stays enabled by default but stops for staging disablement or maintenance mode', () => {
    assert.equal(digestDeliveryEnabled({}), true);
    assert.equal(digestDeliveryEnabled({ DIGEST_ENABLED: 'true' }), true);
    assert.equal(digestDeliveryEnabled({ DIGEST_ENABLED: 'false' }), false);
    assert.equal(digestDeliveryEnabled({ DIGEST_ENABLED: '0' }), false);
    assert.equal(digestDeliveryEnabled({ MAINTENANCE_MODE: 'true' }), false);
    assert.equal(digestDeliveryEnabled({ DIGEST_ENABLED: 'true', MAINTENANCE_MODE: '1' }), false);
  });
});

describe('buildExpiryPushBody', () => {
  it('lists several expiring items and summarizes the remainder', () => {
    const rows = ([
      ['Item 1', '2026-09-28'],
      ['Item 2', '2026-09-29'],
      ['Item 3', '2026-09-30'],
      ['Item 4', '2026-10-01'],
      ['Item 5', '2026-10-02'],
      ['Item 6', '2026-10-03'],
    ] as const).map(([name, expiry]) => ({ name, expiry, placement: 'pantry' }));
    assert.equal(
      buildExpiryPushBody(rows),
      'Item 1 (2026-09-28), Item 2 (2026-09-29), Item 3 (2026-09-30), Item 4 (2026-10-01), Item 5 (2026-10-02) (+1 more)',
    );
  });
});
