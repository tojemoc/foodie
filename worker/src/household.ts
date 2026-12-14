import type { Env, Household, User } from './types.js';
import { jsonResponse } from './lib/http.js';
import { verifyToken } from './auth/jwt.js';
import {
  AccountDeletedError,
  LEGACY_HOUSEHOLD_GENERATION,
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

async function rollbackHouseholdJoin(
  env: Env,
  userId: string,
  code: string,
  generation: string,
): Promise<void> {
  const writeCurrent = async () => {
    const current = await getUser(env, userId);
    if (!current) return;
    // Preserve a different or newer join that became visible after this attempt.
    if (current.household !== code || current.householdGeneration !== generation) return;
    current.household = undefined;
    current.householdGeneration = undefined;
    await putUser(env, current);
  };
  try {
    await writeCurrent();
  } catch (err) {
    if (err instanceof AccountDeletedError) throw err;
    // KV allows roughly one write per second to a user key. Re-read before the
    // delayed retry so the stale pre-rollback object cannot erase a newer join.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await writeCurrent();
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

  if (!user.household) {
    const pendingLeave = await env.FOODIE_KV.get<{ code?: string; copy?: boolean }>(
      `leavecleanup:${user.id}`,
      'json',
    );
    return jsonResponse({
      household: null,
      pendingLeave: pendingLeave?.code
        ? { code: pendingLeave.code, copy: pendingLeave.copy !== false }
        : null,
    }, 200, env);
  }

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
  if (await env.FOODIE_KV.get(`leavecleanup:${user.id}`)) {
    return jsonResponse({ error: 'Finish the previous household transfer first' }, 409, env);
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
  const generation = crypto.randomUUID();
  // Bring the creator's server-side inventory into the shared namespace before
  // switching the owner — idempotent merge, safe to retry on a later join.
  await copyInventory(env, user.id, `hh:${h.code}`, user.id, {
    householdGeneration: generation,
    personalInventoryActive: true,
  });
  await putHouseholdMember(env, h.code, user.id);
  user.household = h.code;
  user.householdGeneration = generation;
  await putUser(env, user);
  // Writes enqueued under the personal namespace before the switch may land
  // after the first copy — share the retained personal namespace so none are stranded.
  await moveInventory(env, user.id, `hh:${h.code}`, user.id, { householdGeneration: generation });
  return jsonResponse({ household: { code: h.code, createdBy: h.createdBy, members: [
    { id: user.id, username: user.username, email: user.email },
  ] } }, 200, env);
}

async function householdTeardownActive(env: Env, code: string): Promise<boolean> {
  const [household, deletionActive] = await Promise.all([
    getHousehold(env, code),
    isHouseholdDeletionActive(env, code),
  ]);
  return !household || deletionActive;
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
  if (await env.FOODIE_KV.get(`leavecleanup:${user.id}`)) {
    return jsonResponse({ error: 'Finish the previous household transfer first' }, 409, env);
  }

  const alreadyMember = user.household === code;
  const generation = alreadyMember
    ? user.householdGeneration ?? LEGACY_HOUSEHOLD_GENERATION
    : crypto.randomUUID();

  if (alreadyMember) {
    // Refresh idempotent membership first; an existing member is already
    // admitted, so copying their stranded inventory cannot leak a rejected join.
    await putHouseholdMember(env, code, user.id);
    if (await householdTeardownActive(env, code)) {
      return jsonResponse({ error: 'Household is being deleted' }, 409, env);
    }
    await copyInventory(env, user.id, `hh:${code}`, user.id, {
      householdGeneration: generation,
      personalInventoryActive: false,
    });
  } else {
    // Admit before publishing personal inventory. Every pre-copy rollback path
    // removes that admission; once the final pre-copy check passes, the join is
    // treated as accepted before any later teardown and its inventory may share.
    await putHouseholdMember(env, code, user.id);
    if (await householdTeardownActive(env, code)) {
      await deleteHouseholdMember(env, code, user.id);
      return jsonResponse({ error: 'Household is being deleted' }, 409, env);
    }
    user.household = code;
    user.householdGeneration = generation;
    try {
      await putUser(env, user);
    } catch (err) {
      await deleteHouseholdMember(env, code, user.id).catch(() => {});
      throw err;
    }
    if (await householdTeardownActive(env, code)) {
      await deleteHouseholdMember(env, code, user.id);
      user.household = undefined;
      user.householdGeneration = undefined;
      await rollbackHouseholdJoin(env, user.id, code, generation);
      return jsonResponse({ error: 'Household is being deleted' }, 409, env);
    }

    // The personal namespace was active until the user write above. Copy after
    // admission so a rejected join never publishes private items to members.
    await copyInventory(env, user.id, `hh:${code}`, user.id, {
      householdGeneration: generation,
      personalInventoryActive: true,
    });
    // Share anything acknowledged pre-switch; the personal copy is retained
    // because another isolate may already have acknowledged a write to it.
    await moveInventory(env, user.id, `hh:${code}`, user.id, { householdGeneration: generation });
  }
  return jsonResponse({ household: { code: h.code, createdBy: h.createdBy } }, 200, env);
}

type HouseholdCopyback = { at: string; itemIds: string[] };

type LeaveCleanup = {
  code?: string;
  copy?: boolean;
  generation?: string;
  copybackAt?: string;
  copybackItemIds?: string[];
};

function rememberHouseholdCopyback(user: User, code: string, copyback: HouseholdCopyback): void {
  const existing = user.householdCopybacks?.[code];
  const existingAt = typeof existing === 'string' ? existing : existing?.at;
  const existingTime = existingAt ? Date.parse(existingAt) : Number.NaN;
  if (
    typeof existing === 'string' ||
    !existingAt ||
    Number.isNaN(existingTime) ||
    Date.parse(copyback.at) >= existingTime
  ) {
    const existingIds = typeof existing === 'object' ? existing.itemIds : [];
    user.householdCopybacks = {
      ...(user.householdCopybacks ?? {}),
      [code]: {
        at: copyback.at,
        itemIds: [...new Set([...existingIds, ...copyback.itemIds])],
      },
    };
  }
}

async function persistHouseholdCopyback(
  env: Env,
  user: User,
  leftCode: string,
  leftGeneration: string,
  copyback: HouseholdCopyback,
): Promise<void> {
  const writeCurrent = async () => {
    const current = (await getUser(env, user.id)) ?? { ...user };
    // The leave already cut membership off. Never resurrect that household,
    // but preserve a different household joined concurrently on another device.
    if (
      current.household === leftCode &&
      (current.householdGeneration ?? LEGACY_HOUSEHOLD_GENERATION) === leftGeneration
    ) {
      current.household = undefined;
      current.householdGeneration = undefined;
    }
    rememberHouseholdCopyback(current, leftCode, copyback);
    await putUser(env, current);
  };
  try {
    await writeCurrent();
  } catch (err) {
    if (err instanceof AccountDeletedError) throw err;
    // KV allows roughly one write per second to a user key. Re-read before the
    // delayed retry so the stale pre-copy-back object cannot erase a new join.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await writeCurrent();
  }
}

export async function leaveHousehold(request: Request, env: Env): Promise<Response> {
  const { user, error } = await authedUser(request, env);
  if (!user) return jsonResponse({ error }, 401, env);

  const body = await request.json<{ copy?: boolean; code?: string }>().catch(() => null);
  const cleanupKey = `leavecleanup:${user.id}`;
  const persisted = await env.FOODIE_KV.get<LeaveCleanup>(cleanupKey, 'json');
  const expectedCode = user.household ?? persisted?.code;
  const confirmedCode = body?.code?.trim().toUpperCase();
  if (confirmedCode && expectedCode && confirmedCode !== expectedCode) {
    return jsonResponse({ error: 'Household changed — refresh and confirm again' }, 409, env);
  }
  const shouldCopy = (user.household ? body?.copy : persisted?.copy ?? body?.copy) !== false;
  if (!user.household && !persisted?.code) return jsonResponse({ ok: true }, 200, env);

  const code = expectedCode;
  if (!code) return jsonResponse({ ok: true }, 200, env);
  const generation = user.household === code
    ? user.householdGeneration ?? LEGACY_HOUSEHOLD_GENERATION
    : persisted?.generation ?? LEGACY_HOUSEHOLD_GENERATION;
  let copyback = persisted?.copybackAt
    ? { at: persisted.copybackAt, itemIds: persisted.copybackItemIds ?? [] }
    : undefined;
  const transferOptions = { householdGeneration: generation };
  const h = await getHousehold(env, code);

  if (user.household) {
    if (h) {
      // Snapshot or suppress the shared inventory in the personal namespace FIRST —
      // before membership removal and before deleteHousehold can erase the shared copy.
      // Drain queued hh-bound writes so the transfer includes them.
      await drainInventoryWrites(`hh:${code}`);
      if (shouldCopy) {
        copyback = await copyInventory(env, `hh:${code}`, user.id, user.id, transferOptions) ?? copyback;
      } else {
        await tombstoneInventoryItems(env, `hh:${code}`, user.id, user.id, transferOptions);
      }
    }
    // Persist the retry target and transfer choice before the membership cutoff.
    // If the final transfer fails, a later leave retry can find the retained
    // household even though user.household has already been cleared.
    await env.FOODIE_KV.put(cleanupKey, JSON.stringify({
      code,
      copy: shouldCopy,
      generation,
      copybackAt: copyback?.at,
      copybackItemIds: copyback?.itemIds,
    } satisfies LeaveCleanup));
    await deleteHouseholdMember(env, code, user.id);
    user.household = undefined;
    user.householdGeneration = undefined;
    await putUser(env, user);
  }

  if (!h) {
    if (shouldCopy && copyback) {
      await persistHouseholdCopyback(env, user, code, generation, copyback);
    }
    await clearImportedBackupVersions(env, user.id, code, generation);
    await env.FOODIE_KV.delete(cleanupKey);
    return jsonResponse({ ok: true }, 200, env);
  }

  // Saves bound to hh before the cutoff may still be queued — drain and repeat
  // the transfer once more so those writes are copied or suppressed too.
  await drainInventoryWrites(`hh:${code}`);
  let copyError: unknown;
  try {
    if (shouldCopy) {
      const finalCopyback = await copyInventory(env, `hh:${code}`, user.id, user.id, transferOptions);
      if (finalCopyback) copyback = mergeHouseholdCopyback(copyback, finalCopyback);
    } else {
      await tombstoneInventoryItems(env, `hh:${code}`, user.id, user.id, transferOptions);
    }
  } catch (err) {
    copyError = err;
  }

  // Only a confirmed deletion fence may skip the personal transfer and still
  // remove an empty household. Ordinary transfer failures keep the household and
  // cleanup key as retry state rather than destroying shared inventory.
  const deletionCopyBlocked = copyError instanceof AccountDeletedError;
  if (!copyError || deletionCopyBlocked) {
    if (!copyError && copyback) {
      // Journal the final copied IDs before shared inventory becomes
      // unrecoverable; the user-record update can still be retried later.
      await env.FOODIE_KV.put(cleanupKey, JSON.stringify({
        code,
        copy: shouldCopy,
        generation,
        copybackAt: copyback.at,
        copybackItemIds: copyback.itemIds,
      } satisfies LeaveCleanup));
    }
    if ((await listHouseholdMemberIds(env, code)).length === 0) {
      await deleteHousehold(env, code);
    }
    if (!copyError) {
      if (shouldCopy && copyback) {
        await persistHouseholdCopyback(env, user, code, generation, copyback);
      }
      await clearImportedBackupVersions(env, user.id, code, generation);
      await env.FOODIE_KV.delete(cleanupKey);
    }
  }
  if (copyError) throw copyError;
  return jsonResponse({ ok: true }, 200, env);
}

type HouseholdDeleteCleanup = {
  code: string;
  createdBy: string;
  memberIds: string[];
  memberGenerations?: Record<string, string>;
  membersCaptured?: boolean;
  memberCopybacks?: Record<string, HouseholdCopyback>;
};

function mergeHouseholdCopyback(
  existing: HouseholdCopyback | undefined,
  incoming: HouseholdCopyback,
): HouseholdCopyback {
  if (!existing) return { at: incoming.at, itemIds: [...new Set(incoming.itemIds)] };
  const existingTime = Date.parse(existing.at);
  const incomingTime = Date.parse(incoming.at);
  const at = !Number.isNaN(existingTime) && !Number.isNaN(incomingTime)
    ? (incomingTime >= existingTime ? incoming.at : existing.at)
    : (incoming.at >= existing.at ? incoming.at : existing.at);
  return { at, itemIds: [...new Set([...existing.itemIds, ...incoming.itemIds])] };
}

function uniqueIds(ids: string[]): string[] {
  return [...new Set(ids.filter(Boolean))];
}

async function copyHouseholdToMembers(
  env: Env,
  code: string,
  memberIds: string[],
  memberGenerations: Record<string, string>,
): Promise<Map<string, HouseholdCopyback>> {
  const copybacks = new Map<string, HouseholdCopyback>();
  for (const memberId of memberIds) {
    try {
      const copybackAt = await copyInventory(env, `hh:${code}`, memberId, memberId, {
        householdGeneration: memberGenerations[memberId] ?? LEGACY_HOUSEHOLD_GENERATION,
      });
      if (copybackAt) copybacks.set(memberId, copybackAt);
    } catch (err) {
      // A deleted account does not need a restorable copy and must not block cleanup.
      if (!(err instanceof AccountDeletedError)) throw err;
    }
  }
  return copybacks;
}

/** Creator-only household teardown: every member receives the final inventory snapshot. */
export async function deleteHouseholdByCreator(request: Request, env: Env): Promise<Response> {
  const { user, error } = await authedUser(request, env);
  if (!user) return jsonResponse({ error }, 401, env);

  const body = await request.json<{ code?: string }>().catch(() => null);
  const confirmedCode = body?.code?.trim().toUpperCase();
  const cleanupKey = `deletehouseholdcleanup:${user.id}`;
  const persisted = await env.FOODIE_KV.get<HouseholdDeleteCleanup>(cleanupKey, 'json');
  const expectedCode = persisted?.code ?? user.household;
  if (confirmedCode && expectedCode && confirmedCode !== expectedCode) {
    return jsonResponse({ error: 'Household changed — refresh and confirm again' }, 409, env);
  }
  const code = expectedCode;
  if (!code) return jsonResponse({ ok: true }, 200, env);

  const h = await getHousehold(env, code);
  const isCreator = h?.createdBy === user.id || persisted?.createdBy === user.id;
  if (!isCreator) {
    return jsonResponse({ error: 'Only the household creator can delete the household' }, 403, env);
  }
  if (!h && !persisted) return jsonResponse({ ok: true }, 200, env);

  // Mark teardown before capturing members. The marker value is the recovery
  // owner, so account deletion can remove the fence even if the member scan or
  // journal write fails immediately after this point.
  await env.FOODIE_KV.put(householdDeletionKey(code), user.id);

  let memberIds: string[];
  const memberGenerations = { ...(persisted?.memberGenerations ?? {}) };
  if (persisted?.membersCaptured) {
    memberIds = uniqueIds(persisted.memberIds);
  } else {
    const candidates = uniqueIds([
      ...(await listHouseholdMemberIds(env, code)),
      user.id,
    ]);
    memberIds = [];
    // A member key can belong to a join whose user-record admission never
    // committed. Only copy private shared inventory to committed members.
    for (const memberId of candidates) {
      const member = memberId === user.id ? user : await getUser(env, memberId);
      if (member?.household !== code) continue;
      memberIds.push(memberId);
      memberGenerations[memberId] = member.householdGeneration ?? LEGACY_HOUSEHOLD_GENERATION;
    }
    await env.FOODIE_KV.put(cleanupKey, JSON.stringify({
      code,
      createdBy: user.id,
      memberIds,
      memberGenerations,
      membersCaptured: true,
      memberCopybacks: persisted?.memberCopybacks,
    } satisfies HouseholdDeleteCleanup));
  }

  // shortcut: both reconciliation passes run in one invocation, so very large
  // households can exceed KV's per-invocation operation budget; persist per-member
  // progress and batch retries if household sizes grow beyond family/shared-flat use.
  // Copy before the destructive cutoff, then repeat after draining writes that
  // were already bound to the shared namespace. Devices keep their local cache,
  // so a cross-isolate write that misses the final snapshot is re-synced into
  // that member's personal inventory instead of being lost.
  const copybacks = new Map<string, HouseholdCopyback>(
    Object.entries(persisted?.memberCopybacks ?? {}),
  );
  await drainInventoryWrites(`hh:${code}`);
  for (const [memberId, copyback] of await copyHouseholdToMembers(env, code, memberIds, memberGenerations)) {
    copybacks.set(memberId, mergeHouseholdCopyback(copybacks.get(memberId), copyback));
  }
  await drainInventoryWrites(`hh:${code}`);
  for (const [memberId, copyback] of await copyHouseholdToMembers(env, code, memberIds, memberGenerations)) {
    copybacks.set(memberId, mergeHouseholdCopyback(copybacks.get(memberId), copyback));
  }
  await env.FOODIE_KV.put(cleanupKey, JSON.stringify({
    code,
    createdBy: user.id,
    memberIds,
    memberGenerations,
    membersCaptured: true,
    memberCopybacks: Object.fromEntries(copybacks),
  } satisfies HouseholdDeleteCleanup));

  await deleteHousehold(env, code);
  for (const memberId of memberIds) {
    const member = await getUser(env, memberId);
    if (!member) continue;
    let changed = false;
    if (member.household === code) {
      member.household = undefined;
      member.householdGeneration = undefined;
      changed = true;
    }
    const copybackAt = copybacks.get(memberId);
    if (copybackAt) {
      rememberHouseholdCopyback(member, code, copybackAt);
      changed = true;
    }
    if (changed) {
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
