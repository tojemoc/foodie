import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hasAuthCredentialForPath, shouldRedirectToAuth } from '../src/auth/access.ts';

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

describe('hasAuthCredentialForPath', () => {
  it('only exempts credentials on the index route', () => {
    const params = { magic: 'token123' };
    assert.equal(hasAuthCredentialForPath('/', params), true);
    assert.equal(hasAuthCredentialForPath('/add', params), false);
    assert.equal(hasAuthCredentialForPath('/settings', params), false);
  });
});
