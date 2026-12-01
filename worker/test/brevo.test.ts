import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sendBrevoEmail } from '../src/lib/brevo.ts';

describe('sendBrevoEmail', () => {
  it('returns a failed result instead of throwing when the network fails', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new Error('socket closed');
    };
    try {
      const result = await sendBrevoEmail({
        apiKey: 'key',
        to: 'user@example.com',
        fromEmail: 'foodie@example.com',
        fromName: 'Foodie',
        subject: 'test',
        html: '<p>test</p>',
      });
      assert.equal(result.ok, false);
      assert.match(result.body, /socket closed/);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
