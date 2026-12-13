import type { Env, Household, User } from './types.js';
import { jsonResponse } from './lib/http.js';
import { verifyToken } from './auth/jwt.js';
import {
  AccountDeletedError,
  clearImportedBackupVersions,
  copyInventory,
  deleteHousehold,
  deleteHouseholdMember,
  drainInventoryWrites,
  getHousehold,
  getUser,
  householdDeletionKey,
  isHouseholdDeletionActive,
  listHouseholdMemberIds,
  moveInventory,
  putHousehold,
  putHouseholdMember,
  putUser,
  tombstoneInventoryItems,
} from './lib/kv.js';

/** Unambiguous code alphabet — no 0/O, 1/I/L. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LEN = 6;

function newCode(): string {
  const bytes = new Uint8Array(CODE_LEN);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

async function putUserWithRateLimitRetry(env: Env, user: User): Promise<void> {
  try {
    await putUser(env, user);
  } catch (err) {
    if (err instanceof AccountDeletedError) throw err;
    // KV allows roughly one write per second to a user key. Rollback must not
    // strand membership state because the join write just used that allowance.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await putUser(env, user);
  }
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
  // after the first copy — share the retained personal namespace so none are stranded.
  await moveInventory(env, user.id, `hh:${h.code}`, user.id);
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
  if (await isHouseholdDeletionActive(env, code)) {
    return jsonResponse({ error: 'Household is being deleted' }, 409, env);
  }
  if (user.household && user.household !== code) {
    return jsonResponse({ error: 'Already in a household — leave it first' }, 409, env);
  }

  // Merge the member's server-side inventory into the shared namespace before
  // the owner switch — the copy is idempotent and does not depend on the
  // device's local cache being populated.
  await copyInventory(env, user.id, `hh:${code}`, user.id);
  // The copy is non-destructive. Before membership or the destructive move can
  // commit, reject a join that raced the creator's teardown marker.
  const [current, deletionActive] = await Promise.all([
    getHousehold(env, code),
    isHouseholdDeletionActive(env, code),
  ]);
  if (!current || deletionActive) {
    return jsonResponse({ error: 'Household is being deleted' }, 409, env);
  }
  const alreadyMember = user.household === code;
  await putHouseholdMember(env, code, user.id);
  if (await isHouseholdDeletionActive(env, code)) {
    // An idempotent retry by an existing member must stay registered so
    // teardown's recipient capture still includes them. Only roll back a
    // membership created by this new join attempt.
    if (!alreadyMember) await deleteHouseholdMember(env, code, user.id);
    return jsonResponse({ error: 'Household is being deleted' }, 409, env);
  }
  if (!alreadyMember) {
    user.household = code;
    await putUser(env, user);
    // Share anything acknowledged pre-switch; the personal copy is retained
    // because another isolate may already have acknowledged a write to it.
    await moveInventory(env, user.id, `hh:${code}`, user.id);
    if (await isHouseholdDeletionActive(env, code)) {
      await deleteHouseholdMember(env, code, user.id);
      user.household = undefined;
      await putUserWithRateLimitRetry(env, user);
      return jsonResponse({ error: 'Household is being deleted' }, 409, env);
    }
  }
  return jsonResponse({ household: { code: h.code, createdBy: h.createdBy } }, 200, env);
}

export async function leaveHousehold(request: Request, env: Env): Promise<Response> {
  const { user, error } = await authedUser(request, env);
  if (!user) return jsonResponse({ error }, 401, env);

  const body = await request.json<{ copy?: boolean }>().catch(() => null);
  const cleanupKey = `leavecleanup:${user.id}`;
  const persisted = await env.FOODIE_KV.get<{ code?: string; copy?: boolean }>(cleanupKey, 'json');
  const shouldCopy = (user.household ? body?.copy : persisted?.copy ?? body?.copy) !== false;
  if (!user.household && !persisted?.code) return jsonResponse({ ok: true }, 200, env);

  const code = user.household ?? persisted?.code;
  if (!code) return jsonResponse({ ok: true }, 200, env);
  const h = await getHousehold(env, code);

  if (user.household) {
    if (h) {
      // Snapshot or suppress the shared inventory in the personal namespace FIRST —
      // before membership removal and before deleteHousehold can erase the shared copy.
      // Drain queued hh-bound writes so the transfer includes them.
      await drainInventoryWrites(`hh:${code}`);
      if (shouldCopy) await copyInventory(env, `hh:${code}`, user.id, user.id);
      else await tombstoneInventoryItems(env, `hh:${code}`, user.id, user.id);
    }
    // Persist the retry target and transfer choice before the membership cutoff.
    // If the final transfer fails, a later leave retry can find the retained
    // household even though user.household has already been cleared.
    await env.FOODIE_KV.put(cleanupKey, JSON.stringify({ code, copy: shouldCopy }));
    await deleteHouseholdMember(env, code, user.id);
    user.household = undefined;
    await putUser(env, user);
  }

  if (!h) {
    if (shouldCopy) await clearImportedBackupVersions(env, user.id, code);
    await env.FOODIE_KV.delete(cleanupKey);
    return jsonResponse({ ok: true }, 200, env);
  }

  // Saves bound to hh before the cutoff may still be queued — drain and repeat
  // the transfer once more so those writes are copied or suppressed too.
  await drainInventoryWrites(`hh:${code}`);
  let copyError: unknown;
  try {
    if (shouldCopy) await copyInventory(env, `hh:${code}`, user.id, user.id);
    else await tombstoneInventoryItems(env, `hh:${code}`, user.id, user.id);
  } catch (err) {
    copyError = err;
  }

  // Only a confirmed deletion fence may skip the personal transfer and still
  // remove an empty household. Ordinary transfer failures keep the household and
  // cleanup key as retry state rather than destroying shared inventory.
  const deletionCopyBlocked = copyError instanceof AccountDeletedError;
  if (!copyError || deletionCopyBlocked) {
    if ((await listHouseholdMemberIds(env, code)).length === 0) {
      await deleteHousehold(env, code);
    }
    if (!copyError && shouldCopy) await clearImportedBackupVersions(env, user.id, code);
    await env.FOODIE_KV.delete(cleanupKey);
  }
  if (copyError) throw copyError;
  return jsonResponse({ ok: true }, 200, env);
}

type HouseholdDeleteCleanup = {
  code: string;
  createdBy: string;
  memberIds: string[];
};

function uniqueIds(ids: string[]): string[] {
  return [...new Set(ids.filter(Boolean))];
}

async function copyHouseholdToMembers(
  env: Env,
  code: string,
  memberIds: string[],
): Promise<void> {
  for (const memberId of memberIds) {
    try {
      await copyInventory(env, `hh:${code}`, memberId, memberId);
    } catch (err) {
      // A deleted account does not need a restorable copy and must not block cleanup.
      if (!(err instanceof AccountDeletedError)) throw err;
    }
  }
}

/** Creator-only household teardown: every member receives the final inventory snapshot. */
export async function deleteHouseholdByCreator(request: Request, env: Env): Promise<Response> {
  const { user, error } = await authedUser(request, env);
  if (!user) return jsonResponse({ error }, 401, env);

  const cleanupKey = `deletehouseholdcleanup:${user.id}`;
  const persisted = await env.FOODIE_KV.get<HouseholdDeleteCleanup>(cleanupKey, 'json');
  const code = persisted?.code ?? user.household;
  if (!code) return jsonResponse({ ok: true }, 200, env);

  const h = await getHousehold(env, code);
  const isCreator = h?.createdBy === user.id || persisted?.createdBy === user.id;
  if (!isCreator) {
    return jsonResponse({ error: 'Only the household creator can delete the household' }, 403, env);
  }
  if (!h && !persisted) return jsonResponse({ ok: true }, 200, env);

  // Mark teardown before capturing members: joins that see this marker stop
  // before their destructive personal-inventory move, and self-healing moves
  // refuse to delete personal copies while the final snapshot is delivered.
  await env.FOODIE_KV.put(householdDeletionKey(code), '1');

  const memberIds = uniqueIds([
    ...(persisted?.memberIds ?? []),
    ...(await listHouseholdMemberIds(env, code)),
    user.id,
  ]);
  await env.FOODIE_KV.put(cleanupKey, JSON.stringify({
    code,
    createdBy: user.id,
    memberIds,
  } satisfies HouseholdDeleteCleanup));

  // Copy before the destructive cutoff, then repeat after draining writes that
  // were already bound to the shared namespace. Devices keep their local cache,
  // so a cross-isolate write that misses the final snapshot is re-synced into
  // that member's personal inventory instead of being lost.
  await drainInventoryWrites(`hh:${code}`);
  await copyHouseholdToMembers(env, code, memberIds);
  await drainInventoryWrites(`hh:${code}`);
  await copyHouseholdToMembers(env, code, memberIds);

  await deleteHousehold(env, code);
  for (const memberId of memberIds) {
    const member = await getUser(env, memberId);
    if (member?.household === code) {
      member.household = undefined;
      try {
        await putUser(env, member);
      } catch (err) {
        if (!(err instanceof AccountDeletedError)) throw err;
      }
    }
  }
  await env.FOODIE_KV.delete(householdDeletionKey(code));
  await env.FOODIE_KV.delete(cleanupKey);
  return jsonResponse({ ok: true }, 200, env);
}
