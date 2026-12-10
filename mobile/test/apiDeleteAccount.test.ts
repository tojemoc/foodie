import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deleteAccount, setToken } from '../src/api/client.ts';

describe('deleteAccount API token binding', () => {
  it('uses the explicit account token instead of the current global token', async () => {
    const originalFetch = globalThis.fetch;
    let authorization = '';
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      authorization = (init?.headers as Record<string, string>).Authorization;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;
    try {
      setToken('token-b');
      await deleteAccount('token-a');
      assert.equal(authorization, 'Bearer token-a');
    } finally {
      setToken(null);
      globalThis.fetch = originalFetch;
    }
  });
});
