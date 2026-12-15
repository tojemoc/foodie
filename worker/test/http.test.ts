import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { corsHeaders } from '../src/lib/http.ts';
import type { Env } from '../src/types.ts';

describe('corsHeaders', () => {
  it('allows the PUT method used by notification preferences', () => {
    const headers = corsHeaders(
      { FRONTEND_ORIGIN: 'https://foodie.tjm.sk' } as Env,
      'https://foodie.tjm.sk',
    );
    assert.match(headers['Access-Control-Allow-Methods'] ?? '', /\bPUT\b/);
  });
});
