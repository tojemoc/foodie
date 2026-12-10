import type { Env, Household } from './types.js';
import { jsonResponse } from './lib/http.js';
import { verifyToken } from './auth/jwt.js';
import {
  copyInventory,
  deleteHousehold,
  deleteHouseholdMember,
  drainInventoryWrites,
  getHousehold,
  getUser,
  listHouseholdMemberIds,
  putHousehold,
  putHouseholdMember,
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
  const memberIds = await listHouseholdMemberIds(env, user.household);
  const members = (await Promise.all(
    memberIds.map(async (id) => {
      const m = await getUser(env, id);
      return m ? { id: m.id, username: m.username, email: m.email } : null;
    }),
  )).filter((m) => m !== null);

  // A missing household record is treated as a lag/lookup failure, never as
  // proof the membership is gone — we report the code without clearing
  // user.household so a later read (or a leave) can still reconcile.
  return jsonResponse(
    {
      household: {
        code: user.household,
        createdBy: h?.createdBy ?? '',
        members: members.length
          ? members
          : [{ id: user.id, username: user.username, email: user.email }],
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
      h = { code, createdBy: user.id, createdAt: new Date().toISOString() };
    }
  }
  if (!h) return jsonResponse({ error: 'Could not allocate a household code' }, 500, env);

  await putHousehold(env, h);
  // Bring the creator's server-side inventory into the shared namespace before
  // switching the owner — idempotent merge, safe to retry on a later join.
  await copyInventory(env, user.id, `hh:${h.code}`, user.id);
  await putHouseholdMember(env, h.code, user.id);
  user.household = h.code;
  await putUser(env, user);
  // Writes enqueued under the personal namespace before the switch may land
  // after the first copy — drain them, then copy again so none are stranded.
  await drainInventoryWrites(user.id);
  await copyInventory(env, user.id, `hh:${h.code}`, user.id);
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

  // Merge the member's server-side inventory into the shared namespace before
  // the owner switch — the copy is idempotent and does not depend on the
  // device's local cache being populated.
  await copyInventory(env, user.id, `hh:${code}`, user.id);
  await putHouseholdMember(env, code, user.id);
  if (user.household !== code) {
    user.household = code;
    await putUser(env, user);
    // Drain writes bound to the personal namespace, then re-copy so nothing
    // acknowledged pre-switch is left behind in the personal inventory.
    await drainInventoryWrites(user.id);
    await copyInventory(env, user.id, `hh:${code}`, user.id);
  }
  return jsonResponse({ household: { code: h.code, createdBy: h.createdBy } }, 200, env);
}

export async function leaveHousehold(request: Request, env: Env): Promise<Response> {
  const { user, error } = await authedUser(request, env);
  if (!user) return jsonResponse({ error }, 401, env);
  if (!user.household) return jsonResponse({ ok: true }, 200, env);

  const code = user.household;
  const h = await getHousehold(env, code);
  if (h) {
    // Snapshot the shared inventory into the personal namespace FIRST — before
    // membership removal and before deleteHousehold can erase the shared copy.
    // Drain queued hh-bound writes so the snapshot includes them.
    await drainInventoryWrites(`hh:${code}`);
    await copyInventory(env, `hh:${code}`, user.id, user.id);
  }
  // Cutoff: member-key delete + user.household clear together. From here the
  // leaver's saves resolve to the personal namespace, so nothing accepted
  // after this point can land only in the shared inventory. putUser sits last
  // in the membership change so a failed attempt stays retryable — every step
  // above is idempotent. A failure below leaves stragglers in the shared
  // namespace (visible to remaining members) or an orphan record — never a
  // write acknowledged but lost.
  await deleteHouseholdMember(env, code, user.id);
  user.household = undefined;
  await putUser(env, user);
  if (h) {
    // Saves bound to hh before the cutoff may still be queued — drain and
    // snapshot once more so none are stranded or orphaned, then clean up if
    // this was the last member.
    await drainInventoryWrites(`hh:${code}`);
    let copyError: unknown;
    try {
      await copyInventory(env, `hh:${code}`, user.id, user.id);
    } catch (err) {
      copyError = err;
    }
    if ((await listHouseholdMemberIds(env, code)).length === 0) {
      await deleteHousehold(env, code);
    }
    if (copyError) throw copyError;
  }
  return jsonResponse({ ok: true }, 200, env);
}
