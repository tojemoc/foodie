import type { Env, Household } from './types.js';
import { jsonResponse } from './lib/http.js';
import { verifyToken } from './auth/jwt.js';
import {
  deleteHousehold,
  getHousehold,
  getUser,
  putHousehold,
  putUser,
} from './lib/kv.js';

/** Unambiguous code alphabet — no 0/O, 1/I/L. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LEN = 6;

function newCode(): string {
  const bytes = new Uint8Array(CODE_LEN);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

async function authedUser(request: Request, env: Env) {
  const { userId, error } = await verifyToken(request, env);
  if (error || !userId) return { error: error ?? 'Unauthorized' } as const;
  const user = await getUser(env, userId);
  if (!user) return { error: 'User not found' } as const;
  return { user } as const;
}

export async function getHouseholdInfo(request: Request, env: Env): Promise<Response> {
  const { user, error } = await authedUser(request, env);
  if (!user) return jsonResponse({ error }, 401, env);

  if (!user.household) return jsonResponse({ household: null }, 200, env);

  const h = await getHousehold(env, user.household);
  if (!h) {
    // Dangling membership — clean it up and report none.
    user.household = undefined;
    await putUser(env, user);
    return jsonResponse({ household: null }, 200, env);
  }

  const members = (await Promise.all(
    h.members.map(async (id) => {
      const m = await getUser(env, id);
      return m ? { id: m.id, username: m.username, email: m.email } : null;
    }),
  )).filter((m) => m !== null);

  return jsonResponse(
    {
      household: {
        code: h.code,
        createdBy: h.createdBy,
        members: members.filter(Boolean),
      },
    },
    200,
    env,
  );
}

export async function createHousehold(request: Request, env: Env): Promise<Response> {
  const { user, error } = await authedUser(request, env);
  if (!user) return jsonResponse({ error }, 401, env);
  if (user.household) {
    return jsonResponse({ error: 'Already in a household — leave it first' }, 409, env);
  }

  let h: Household | null = null;
  for (let i = 0; i < 5 && !h; i++) {
    const code = newCode();
    if (!(await getHousehold(env, code))) {
      h = { code, createdBy: user.id, members: [user.id], createdAt: new Date().toISOString() };
    }
  }
  if (!h) return jsonResponse({ error: 'Could not allocate a household code' }, 500, env);

  await putHousehold(env, h);
  user.household = h.code;
  await putUser(env, user);
  return jsonResponse({ household: { code: h.code, createdBy: h.createdBy, members: [
    { id: user.id, username: user.username, email: user.email },
  ] } }, 200, env);
}

export async function joinHousehold(request: Request, env: Env): Promise<Response> {
  const { user, error } = await authedUser(request, env);
  if (!user) return jsonResponse({ error }, 401, env);

  const body = await request.json<{ code?: string }>().catch(() => null);
  const code = body?.code?.trim().toUpperCase();
  if (!code) return jsonResponse({ error: 'code is required' }, 400, env);

  const h = await getHousehold(env, code);
  if (!h) return jsonResponse({ error: 'No household with that code' }, 404, env);
  if (user.household && user.household !== code) {
    return jsonResponse({ error: 'Already in a household — leave it first' }, 409, env);
  }

  if (!h.members.includes(user.id)) {
    h.members.push(user.id);
    await putHousehold(env, h);
  }
  if (user.household !== code) {
    user.household = code;
    await putUser(env, user);
  }
  return jsonResponse({ household: { code: h.code, createdBy: h.createdBy } }, 200, env);
}

export async function leaveHousehold(request: Request, env: Env): Promise<Response> {
  const { user, error } = await authedUser(request, env);
  if (!user) return jsonResponse({ error }, 401, env);
  if (!user.household) return jsonResponse({ ok: true }, 200, env);

  const code = user.household;
  user.household = undefined;
  await putUser(env, user);

  const h = await getHousehold(env, code);
  if (h) {
    h.members = h.members.filter((id) => id !== user.id);
    if (h.members.length === 0) await deleteHousehold(env, code);
    else await putHousehold(env, h);
  }
  return jsonResponse({ ok: true }, 200, env);
}
