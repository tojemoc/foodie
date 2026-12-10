import type { Env } from '../types.js';
import { jsonResponse } from '../lib/http.js';
import { verifyToken } from './jwt.js';
import { deleteAccountData, getUser } from '../lib/kv.js';

export async function deleteAccount(request: Request, env: Env): Promise<Response> {
  const { userId, error } = await verifyToken(request, env);
  if (error === 'Account not found') {
    return jsonResponse({ ok: true, alreadyDeleted: true }, 200, env);
  }
  if (error || !userId) return jsonResponse({ error: error ?? 'Unauthorized' }, 401, env);

  const user = await getUser(env, userId);
  if (!user) return jsonResponse({ error: 'User not found' }, 404, env);

  await deleteAccountData(env, user);
  return jsonResponse({ ok: true }, 200, env);
}
