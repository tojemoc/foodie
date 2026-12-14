import assert from 'node:assert/strict';
import test from 'node:test';
import { issueToken } from '../src/auth/jwt.ts';

test('issueToken fails closed when JWT_SECRET is missing', async () => {
  await assert.rejects(() => issueToken('u1', { JWT_SECRET: '' } as never), /JWT_SECRET/);
});
