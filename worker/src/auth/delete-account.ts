import type { Env } from '../types.js';
import { jsonResponse } from '../lib/http.js';
import { verifyToken } from './jwt.js';
import { AccountDeletionIncomplete, deleteAccountData, getUser } from '../lib/kv.js';

export async function deleteAccount(request: Request, env: Env): Promise<Response> {
  const { userId, error } = await verifyToken(request, env);
  if (error === 'Account not found') {
    return jsonResponse({ ok: true, alreadyDeleted: true }, 200, env);
  }
  if (error || !userId) return jsonResponse({ error: error ?? 'Unauthorized' }, 401, env);

  const user = await getUser(env, userId);
  if (!user) return jsonResponse({ error: 'User not found' }, 404, env);

  try {
    await deleteAccountData(env, user);
  } catch (err) {
    if (err instanceof AccountDeletionIncomplete) {
      return jsonResponse({
        error: 'Account deletion is still in progress',
        deletionPending: true,
      }, 409, env);
    }
    throw err;
  }
  return jsonResponse({ ok: true }, 200, env);
}
