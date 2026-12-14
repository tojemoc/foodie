import assert from 'node:assert/strict';
import test from 'node:test';
import { isStagingEnvironment } from '../src/environment.ts';

test('staging detection matches the app config environment and API URL checks', () => {
  const appEnv = process.env.EXPO_PUBLIC_APP_ENV;
  const apiUrl = process.env.EXPO_PUBLIC_API_URL;
  try {
    process.env.EXPO_PUBLIC_APP_ENV = 'staging';
    process.env.EXPO_PUBLIC_API_URL = 'https://foodie-api.tjm.sk';
    assert.equal(isStagingEnvironment(), true);

    process.env.EXPO_PUBLIC_APP_ENV = '';
    process.env.EXPO_PUBLIC_API_URL = 'https://foodie-api-staging.tjm.sk';
    assert.equal(isStagingEnvironment(), true);

    process.env.EXPO_PUBLIC_APP_ENV = 'production';
    process.env.EXPO_PUBLIC_API_URL = 'https://foodie-api.tjm.sk';
    assert.equal(isStagingEnvironment(), false);
  } finally {
    if (appEnv === undefined) delete process.env.EXPO_PUBLIC_APP_ENV;
    else process.env.EXPO_PUBLIC_APP_ENV = appEnv;
    if (apiUrl === undefined) delete process.env.EXPO_PUBLIC_API_URL;
    else process.env.EXPO_PUBLIC_API_URL = apiUrl;
  }
});
