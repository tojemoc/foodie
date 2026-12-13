import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nativeAppAuthUrl } from '../src/auth/nativeAppLink.ts';

describe('nativeAppAuthUrl', () => {
  it('builds an iOS deep link with an encoded credential', () => {
    assert.equal(
      nativeAppAuthUrl('token/with?unsafe', 'ios'),
      'foodie://auth/verify?token=token%2Fwith%3Funsafe',
    );
  });

  it('builds an Android intent link with a fallback to the web handoff', () => {
    assert.equal(
      nativeAppAuthUrl('abc123', 'android', 'https://foodie.tjm.sk/auth/verify?token=abc123&fallback=1'),
      'intent://auth/verify?token=abc123#Intent;action=android.intent.action.VIEW;scheme=foodie;package=sk.tjm.foodie;S.browser_fallback_url=https%3A%2F%2Ffoodie.tjm.sk%2Fauth%2Fverify%3Ftoken%3Dabc123%26fallback%3D1;end',
    );
  });
});
