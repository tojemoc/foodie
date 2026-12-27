import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { buildExpiryPushBody, buildExpiryPushPayload, digestDeliveryEnabled, filterExpiringSoon, localClock, runExpiryDigest } from '../src/scheduled/expiry-digest.ts';
import type { Item } from '../src/types.ts';
import { MemoryKV, seed } from './helpers/memory-kv.ts';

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

  it('coerces malformed numeric product and fallback names to strings', () => {
    const rows = filterExpiringSoon(
      [
        { ...item({ name: 'fallback', expiryDate: '2026-09-28' }), productName: 12345 } as unknown as Item,
        { ...item({ name: 'fallback', expiryDate: '2026-09-29' }), name: 67890, productName: undefined } as unknown as Item,
      ],
      '2026-09-28',
    );

    assert.deepEqual(rows.map(r => [r.name, typeof r.name]), [
      ['12345', 'string'],
      ['67890', 'string'],
    ]);
    assert.equal(buildExpiryPushBody(rows), '12345 (2026-09-28), 67890 (2026-09-29)');
  });

  it('uses a safe name when malformed JSON values cannot convert to strings', () => {
    const unconvertible = () => JSON.parse('{"toString":null}');
    const rows = filterExpiringSoon(
      [
        {
          ...item({ name: 'fallback', expiryDate: '2026-09-28' }),
          productName: unconvertible(),
          name: unconvertible(),
        } as unknown as Item,
        {
          ...item({ name: 'fallback', expiryDate: '2026-09-29' }),
          productName: undefined,
          name: unconvertible(),
        } as unknown as Item,
      ],
      '2026-09-28',
    );

    assert.deepEqual(rows.map(r => r.name), ['Item', 'Item']);
    assert.equal(buildExpiryPushBody(rows), 'Item (2026-09-28), Item (2026-09-29)');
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

describe('runExpiryDigest', () => {
  it('continues past a malformed legacy user key and still emails later users', async (t) => {
    const kv = new MemoryKV();
    kv.data.set('user:email:legacy@example.com', 'legacy-user-id');

    mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-26T12:00:00Z') });
    t.after(() => mock.timers.reset());
    const timezone = 'UTC';
    const clock = localClock(new Date(), timezone);
    assert.ok(clock.hour >= 8);

    seed(kv, 'user:z-user', {
      id: 'z-user',
      username: 'zuser',
      email: 'zuser@example.com',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    seed(kv, 'prefs:z-user', {
      emailDigest: true,
      timezone,
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    seed(kv, 'items:z-user', [item({ name: 'milk', expiryDate: clock.date })]);

    const env = {
      FOODIE_KV: kv,
      JWT_SECRET: 'test-secret',
      BREVO_API_KEY: 'test-brevo-key',
      FRONTEND_ORIGIN: 'https://foodie.example.com',
      EMAIL_FROM: 'foodie@example.com',
      EMAIL_FROM_NAME: 'Foodie',
    } as never;

    const originalFetch = globalThis.fetch;
    const originalError = console.error;
    const originalLog = console.log;
    const emailUrls: string[] = [];
    const errorLogs: string[] = [];
    globalThis.fetch = async (input) => {
      emailUrls.push(String(input));
      return new Response('{}', { status: 200 });
    };
    console.error = (...args) => {
      errorLogs.push(args.map(String).join(' '));
    };
    console.log = () => {};

    try {
      await runExpiryDigest(env);
    } finally {
      globalThis.fetch = originalFetch;
      console.error = originalError;
      console.log = originalLog;
    }

    assert.deepEqual(emailUrls, ['https://api.brevo.com/v3/smtp/email']);
    const stamp = JSON.parse(kv.data.get('digeststamp:z-user')!) as { email?: string };
    assert.equal(stamp.email, clock.date);
    const loggedErrors = errorLogs.join('\n');
    assert.match(loggedErrors, /SyntaxError/);
    assert.equal(loggedErrors.includes('legacy-user-id'), false);
    assert.equal(loggedErrors.includes('legacy@example.com'), false);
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

  it('truncates long UTF-8 names to fit the encrypted push record', () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({
      name: `${'🥦ž'.repeat(500)}\u0000${i}`,
      expiry: `2026-12-${String(15 + i).padStart(2, '0')}`,
      placement: 'pantry',
    }));

    const body = buildExpiryPushBody(rows);
    const payloadBytes = new TextEncoder().encode(JSON.stringify(buildExpiryPushPayload(rows))).length;

    assert.ok(payloadBytes <= 3993, `payload uses ${payloadBytes} bytes`);
    assert.match(body, /\(\+2 more\)$/);
    assert.ok(body.includes('…'));
    for (const row of rows.slice(0, 5)) {
      assert.ok(body.includes(`(${row.expiry})`), `missing ${row.expiry}`);
    }
    assert.equal(body.includes(`(${rows[5].expiry})`), false);
  });
});
