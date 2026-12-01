import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { shouldRedirectToAuth } from '../src/auth/access.ts';

describe('shouldRedirectToAuth', () => {
  it('sends a new user to auth once session restore finishes', () => {
    assert.equal(
      shouldRedirectToAuth({ signedIn: false, guestMode: false, hasAuthCredential: false }),
      true,
    );
  });

  it('allows signed-in users, guests, and magic-link handoffs', () => {
    for (const state of [
      { signedIn: true, guestMode: false, hasAuthCredential: false },
      { signedIn: false, guestMode: true, hasAuthCredential: false },
      { signedIn: false, guestMode: false, hasAuthCredential: true },
    ]) {
      assert.equal(shouldRedirectToAuth(state), false);
    }
  });
});
