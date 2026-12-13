import type {
  Env, User, Household, Credential, ChallengeData, MagicLinkData, Item, Tombstone, UserPrefs, DigestDeliveryStamp,
} from '../types.js';

// ── User ─────────────────────────────────────────────────────────────────────

export const getUser = (env: Env, userId: string) =>
  env.FOODIE_KV.get<User>(`user:${userId}`, 'json');

export class AccountDeletedError extends Error {
  constructor() {
    super('Account was deleted');
    this.name = 'AccountDeletedError';
  }
}

export const putUser = async (env: Env, user: User): Promise<void> => {
  const deletionKey = `userdeletion:${user.id}`;
  const before = await env.FOODIE_KV.get<{ state?: string }>(deletionKey, 'json');
  if (before?.state === 'deleted') throw new AccountDeletedError();
  await env.FOODIE_KV.put(`user:${user.id}`, JSON.stringify(user));
  // Close the non-transactional KV race: a household mutation that started
  // before deletion can land after it. The durable deletion marker makes that
  // write self-correct instead of resurrecting the account.
  const after = await env.FOODIE_KV.get<{ state?: string }>(deletionKey, 'json');
  if (after?.state === 'deleted') {
    await env.FOODIE_KV.delete(`user:${user.id}`);
    throw new AccountDeletedError();
  }
};

export const getUserIdByEmail = (env: Env, email: string) =>
  env.FOODIE_KV.get(`email:${email}`);

export const putEmailIndex = (env: Env, email: string, userId: string) =>
  env.FOODIE_KV.put(`email:${email}`, userId);

// ── Notification / digest prefs ───────────────────────────────────────────────

export const DEFAULT_DIGEST_TIMEZONE = 'Europe/Bratislava';

export function defaultUserPrefs(): UserPrefs {
  return {
    emailDigest: false,
    timezone: DEFAULT_DIGEST_TIMEZONE,
    updatedAt: new Date().toISOString(),
  };
}

export async function getUserPrefs(env: Env, userId: string): Promise<UserPrefs> {
  const stored = await env.FOODIE_KV.get<UserPrefs>(`prefs:${userId}`, 'json');
  if (!stored) return defaultUserPrefs();
  return {
    emailDigest: !!stored.emailDigest,
    timezone: stored.timezone?.trim() || DEFAULT_DIGEST_TIMEZONE,
    updatedAt: stored.updatedAt || new Date().toISOString(),
  };
}

export async function putUserPrefs(env: Env, userId: string, prefs: UserPrefs): Promise<void> {
  if (await isAccountWriteFenced(env, userId)) throw new AccountDeletedError();
  await env.FOODIE_KV.put(`prefs:${userId}`, JSON.stringify(prefs));
}

export async function getDigestStamp(env: Env, userId: string): Promise<DigestDeliveryStamp> {
  return (await env.FOODIE_KV.get<DigestDeliveryStamp>(`digeststamp:${userId}`, 'json')) ?? {};
}

export async function putDigestStamp(
  env: Env,
  userId: string,
  stamp: DigestDeliveryStamp,
): Promise<void> {
  await env.FOODIE_KV.put(`digeststamp:${userId}`, JSON.stringify(stamp));
}

// ── Credential ────────────────────────────────────────────────────────────────

export const getCredential = (env: Env, credId: string) =>
  env.FOODIE_KV.get<Credential>(`cred:${credId}`, 'json');

export const putCredential = (env: Env, credId: string, cred: Credential) =>
  env.FOODIE_KV.put(`cred:${credId}`, JSON.stringify(cred));

// ── Challenge ─────────────────────────────────────────────────────────────────

export const putChallenge = (env: Env, token: string, data: ChallengeData) =>
  env.FOODIE_KV.put(`challenge:${token}`, JSON.stringify(data), { expirationTtl: 300 });

export async function getAndDeleteChallenge(
  env:   Env,
  token: string,
): Promise<ChallengeData | null> {
  const data = await env.FOODIE_KV.get<ChallengeData>(`challenge:${token}`, 'json');
  if (data) await env.FOODIE_KV.delete(`challenge:${token}`);
  return data;
}

// ── Magic link ────────────────────────────────────────────────────────────────

const MAGIC_TTL_SEC = 900;

export function magicCodeKey(email: string, code: string): string {
  return `magiccode:${email.trim().toLowerCase()}:${code.trim()}`;
}

export async function putMagicLink(env: Env, data: MagicLinkData): Promise<void> {
  const body = JSON.stringify(data);
  await Promise.all([
    env.FOODIE_KV.put(`magiclink:${data.token}`, body, { expirationTtl: MAGIC_TTL_SEC }),
    env.FOODIE_KV.put(magicCodeKey(data.email, data.code), body, { expirationTtl: MAGIC_TTL_SEC }),
  ]);
}

/** Consume by long token, or by email-scoped 6-digit passcode (atomic via DO). */
export async function getAndDeleteMagicLink(
  env: Env,
  tokenOrCode: string,
  emailForCode?: string,
): Promise<MagicLinkData | null> {
  const raw = tokenOrCode.trim();
  if (!raw) return null;

  const isCode = /^\d{6}$/.test(raw);
  let primaryKey: string;
  if (isCode) {
    const email = emailForCode?.trim().toLowerCase();
    if (!email) return null;
    primaryKey = magicCodeKey(email, raw);
  } else {
    primaryKey = `magiclink:${raw}`;
  }

  // Peek only to route token + passcode to the same DO instance.
  const peek = await env.FOODIE_KV.get<MagicLinkData>(primaryKey, 'json');
  if (!peek?.token) return null;

  // Serialized consume keyed by token so link and passcode cannot both succeed.
  const id = env.MAGIC_LINK_GATE.idFromName(peek.token);
  const stub = env.MAGIC_LINK_GATE.get(id);
  const res = await stub.fetch('https://magic-link-gate/consume', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ primaryKey }),
  });
  if (!res.ok) return null;
  const body = await res.json<{ data: MagicLinkData | null }>();
  return body.data ?? null;
}

// ── Household (shared inventory) ──────────────────────────────────────────────

export const getHousehold = (env: Env, code: string) =>
  env.FOODIE_KV.get<Household>(`household:${code}`, 'json');

export const householdDeletionKey = (code: string) => `hhdeleting:${code}`;

export const isHouseholdDeletionActive = async (env: Env, code: string) =>
  (await env.FOODIE_KV.get(householdDeletionKey(code))) !== null;

export const putHousehold = (env: Env, h: Household) =>
  env.FOODIE_KV.put(`household:${h.code}`, JSON.stringify(h));

// Membership lives in per-member keys (`hhmember:{code}:{userId}`) — a join or
// leave is a single atomic put/delete, so overlapping joins never lose a member
// the way a read-modify-write members array would.
export const putHouseholdMember = (env: Env, code: string, userId: string) =>
  env.FOODIE_KV.put(`hhmember:${code}:${userId}`, '1');

export const deleteHouseholdMember = (env: Env, code: string, userId: string) =>
  env.FOODIE_KV.delete(`hhmember:${code}:${userId}`);

export async function listHouseholdMemberIds(env: Env, code: string): Promise<string[]> {
  const prefix = `hhmember:${code}:`;
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const list = await env.FOODIE_KV.list({ prefix, cursor });
    for (const { name } of list.keys) ids.push(name.slice(prefix.length));
    cursor = list.list_complete ? undefined : list.cursor;
  } while (cursor);
  return ids;
}

export async function deleteHousehold(env: Env, code: string): Promise<void> {
  await env.FOODIE_KV.delete(`household:${code}`);
  await env.FOODIE_KV.delete(`items:hh:${code}`);
  await env.FOODIE_KV.delete(`cards:hh:${code}`);
  await env.FOODIE_KV.delete(`tombstones:hh:${code}`);
  for (const id of await listHouseholdMemberIds(env, code)) {
    await deleteKeys(env, await listKeyNames(env, `hhimported:${id}:${code}:`));
    await deleteHouseholdMember(env, code, id);
  }
}

/** Inventory owner: household members share `hh:{code}` instead of their userId. */
export async function inventoryOwner(env: Env, userId: string): Promise<string> {
  const user = await getUser(env, userId);
  if (!user?.household) return userId;
  // Route on the household record, not a lone member-key read — a fresh join's
  // hhmember put can still be invisible to an edge-cached read (propagation
  // lag), while a missing record confirms the household was torn down.
  const h = await getHousehold(env, user.household);
  return h ? `hh:${user.household}` : userId;
}

const importedBackupPrefix = (userId: string, code: string) =>
  `hhimported:${userId}:${code}:`;

type ImportedBackupRow = { id: string; updatedAt: string };

function importedBackupRows(items: Item[]): ImportedBackupRow[] {
  return items
    .map((item) => ({ id: item.id, updatedAt: item.updatedAt }))
    .sort((a, b) => {
      if (a.id !== b.id) return a.id < b.id ? -1 : 1;
      if (a.updatedAt === b.updatedAt) return 0;
      return a.updatedAt < b.updatedAt ? -1 : 1;
    });
}

async function importedBackupBatchKey(
  prefix: string,
  rows: ImportedBackupRow[],
): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify(rows)),
  );
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}#batch:${hex}`;
}

async function putImportedBackupVersions(
  env: Env,
  items: Item[],
  checkpointPrefix: string,
  userId: string,
): Promise<void> {
  const rows = importedBackupRows(items);
  if (!rows.length) return;
  if (await isAccountWriteFenced(env, userId)) throw new AccountDeletedError();
  // One immutable, content-addressed batch keeps even large imports inside the
  // per-invocation KV operation limit. Retry writes the same key/value, while
  // concurrent distinct imports get distinct keys instead of overwriting.
  const key = await importedBackupBatchKey(checkpointPrefix, rows);
  await env.FOODIE_KV.put(key, JSON.stringify(rows));
  // Mirror putUser's non-transactional KV race protection: if deletion began
  // while the checkpoint write was in flight, undo it instead of leaving
  // account-owned metadata behind after deletion cleanup scanned it.
  if (await isAccountWriteFenced(env, userId)) {
    await env.FOODIE_KV.delete(key);
    throw new AccountDeletedError();
  }
}

function backupCheckpointFor(
  fromOwner: string,
  toOwner: string,
  actorUserId?: string,
): string | null {
  if (!actorUserId) return null;
  const fromHousehold = fromOwner.startsWith('hh:');
  const toHousehold = toOwner.startsWith('hh:');
  const personalToHousehold = !fromHousehold && toHousehold && fromOwner === actorUserId;
  const householdToPersonal = fromHousehold && !toHousehold && toOwner === actorUserId;
  if (!personalToHousehold && !householdToPersonal) return null;
  const code = (toHousehold ? toOwner : fromOwner).slice(3);
  return importedBackupPrefix(actorUserId, code);
}

function coversImportedVersion(importedAt: string, itemAt: string): boolean {
  const importedTime = Date.parse(importedAt);
  const itemTime = Date.parse(itemAt);
  if (Number.isNaN(importedTime) || Number.isNaN(itemTime)) {
    return importedAt === itemAt;
  }
  return itemTime <= importedTime;
}

function backupVersionIsImported(
  versionsById: Map<string, string[]>,
  item: Item,
): boolean {
  return (versionsById.get(item.id) ?? []).some((importedAt) =>
    coversImportedVersion(importedAt, item.updatedAt),
  );
}

async function readImportedBackupVersions(
  env: Env,
  checkpointPrefix: string,
): Promise<Map<string, string[]>> {
  const versionsById = new Map<string, string[]>();
  const addVersion = (id: string, updatedAt: string) => {
    const versions = versionsById.get(id) ?? [];
    versions.push(updatedAt);
    versionsById.set(id, versions);
  };
  for (const key of await listKeyNames(env, checkpointPrefix)) {
    const rest = key.slice(checkpointPrefix.length);
    if (rest.startsWith('#batch:')) {
      const rows = await env.FOODIE_KV.get<ImportedBackupRow[]>(key, 'json');
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (typeof row?.id === 'string' && typeof row?.updatedAt === 'string') {
            addVersion(row.id, row.updatedAt);
          }
        }
      }
      continue;
    }
    const separator = rest.indexOf(':');
    if (separator <= 0) continue;
    try {
      addVersion(
        decodeURIComponent(rest.slice(0, separator)),
        decodeURIComponent(rest.slice(separator + 1)),
      );
    } catch {
      // Ignore malformed legacy keys rather than blocking inventory sync.
    }
  }
  return versionsById;
}

/**
 * Copy inventory (items + tombstones) between owner namespaces, union-merging
 * with whatever the destination already holds. Idempotent — safe to retry.
 * Used so household join/leave never strands a user's server-side items.
 */
export async function copyInventory(
  env: Env,
  fromOwner: string,
  toOwner: string,
  actorUserId?: string,
): Promise<void> {
  if (fromOwner === toOwner) return;
  // `items:` preferred, legacy `cards:` fallback — same rule as getItems.
  const readItems = (owner: string) =>
    env.FOODIE_KV.get<Item[]>(`items:${owner}`, 'json').then(
      (modern) => modern ?? env.FOODIE_KV.get<Item[]>(`cards:${owner}`, 'json'),
    );
  const [fromItems, toItems, fromTomb, toTomb] = await Promise.all([
    readItems(fromOwner),
    readItems(toOwner),
    env.FOODIE_KV.get<Tombstone[]>(`tombstones:${fromOwner}`, 'json'),
    env.FOODIE_KV.get<Tombstone[]>(`tombstones:${toOwner}`, 'json'),
  ]);
  const checkpointPrefix = backupCheckpointFor(fromOwner, toOwner, actorUserId);
  const importedVersions = checkpointPrefix
    ? await readImportedBackupVersions(env, checkpointPrefix)
    : new Map<string, string[]>();
  const movingToHousehold = checkpointPrefix !== null && !fromOwner.startsWith('hh:');
  const restoringPersonal = checkpointPrefix !== null && fromOwner.startsWith('hh:');
  const sourceItems = movingToHousehold
    ? (fromItems ?? []).filter((item) => !backupVersionIsImported(importedVersions, item))
    : (fromItems ?? []);
  const visibleFromIds = new Set(sourceItems.map((item) => item.id));
  const transferable = (list: Tombstone[] | null) =>
    (list ?? []).filter((t) => {
      if (toOwner.startsWith('hh:') && t.householdLeave) return false;
      // A shared item copied back to personal makes an older leave-suppression
      // marker for that same item obsolete; ordinary deletion tombstones stay.
      if (fromOwner.startsWith('hh:') && t.householdLeave && visibleFromIds.has(t.id)) return false;
      return true;
    });
  const tombstones = pruneTombstones(mergeTombstones(transferable(toTomb), transferable(fromTomb)));
  const gone = new Set(tombstones.map((t) => t.id));
  const activeSourceIds = new Set(
    (fromItems ?? []).filter((item) => !gone.has(item.id)).map((item) => item.id),
  );
  // A retained personal backup is inactive while household ownership is active.
  // On the reverse copy, keep genuinely new personal writes but do not let an
  // already-imported backup version reactivate something absent from the final
  // household snapshot.
  const staleBackupVersions = restoringPersonal
    ? (toItems ?? [])
        .filter((item) =>
          backupVersionIsImported(importedVersions, item) && !activeSourceIds.has(item.id),
        )
        .map((item) => ({ id: item.id, updatedAt: item.updatedAt }))
    : [];
  const destinationActiveIds = new Set(
    (toItems ?? []).filter((item) => !gone.has(item.id)).map((item) => item.id),
  );
  const staleRetainedVersions = movingToHousehold
    ? (fromItems ?? [])
        .filter((item) =>
          backupVersionIsImported(importedVersions, item) && !destinationActiveIds.has(item.id),
        )
        .map((item) => ({ id: item.id, updatedAt: item.updatedAt }))
    : [];
  const staleBackupIdSet = new Set(staleBackupVersions.map((item) => item.id));
  const destinationItems = restoringPersonal
    ? (toItems ?? []).filter((item) => !staleBackupIdSet.has(item.id))
    : (toItems ?? []);
  const items = mergeItemsByVersion(destinationItems, sourceItems).filter(
    (c) => !gone.has(c.id),
  );
  // Write through the destination's write queue so the copy serializes with
  // flushInventoryWrites — a queued client write can't overwrite (or be
  // overwritten by) this copy. Skip only the self-healing direction when the
  // union is already there; retained backups otherwise make every read write.
  const unchanged =
    movingToHousehold &&
    JSON.stringify(items) === JSON.stringify(toItems ?? []) &&
    JSON.stringify(tombstones) === JSON.stringify(toTomb ?? []);
  if (!unchanged) {
    const obsoleteBefore = new Date().toISOString();
    await enqueueWrite(toOwner, {
      env,
      items,
      tombstones,
      mergeTombstonesOnFlush: true,
      obsoleteHouseholdLeaveMarkers:
        fromOwner.startsWith('hh:') && !toOwner.startsWith('hh:')
          ? [...visibleFromIds].map((id) => ({ id, before: obsoleteBefore }))
          : undefined,
      removeStoredItemVersions: staleBackupVersions.length ? staleBackupVersions : undefined,
      actorUserId,
    });
  }
  if (movingToHousehold && checkpointPrefix && actorUserId) {
    // Version keys are immutable and idempotent, so concurrent imports cannot
    // overwrite each other's progress with a stale read-modify-write object.
    await putImportedBackupVersions(
      env,
      (fromItems ?? []).filter((item) => !backupVersionIsImported(importedVersions, item)),
      checkpointPrefix,
      actorUserId,
    );
  }
  if (movingToHousehold && staleRetainedVersions.length) {
    // Deleting a shared item must eventually age out its inactive backup too;
    // versioned removal preserves a newer personal write racing this cleanup.
    await enqueueWrite(fromOwner, {
      env,
      items: fromItems ?? [],
      removeStoredItemVersions: staleRetainedVersions,
      actorUserId,
    });
  }
}

/** Retire prior membership markers once a copy-back leave has completed. */
export async function clearImportedBackupVersions(
  env: Env,
  userId: string,
  code: string,
): Promise<void> {
  await deleteKeys(env, await listKeyNames(env, importedBackupPrefix(userId, code)));
}

/** Move inventory logically by union-copying it. The inactive source keys are
 *  retained as a backup because KV cannot serialize another isolate's already
 *  acknowledged write with this ownership transition. */
export async function moveInventory(
  env: Env,
  fromOwner: string,
  toOwner: string,
  actorUserId?: string,
): Promise<void> {
  if (fromOwner === toOwner) return;
  const canMoveIntoDestination = async () => {
    if (!toOwner.startsWith('hh:')) return true;
    const code = toOwner.slice(3);
    const [household, deleting] = await Promise.all([
      getHousehold(env, code),
      isHouseholdDeletionActive(env, code),
    ]);
    return !!household && !deleting;
  };
  if (!(await canMoveIntoDestination())) return;
  const [modernItems, legacyItems, tombstones] = await Promise.all([
    env.FOODIE_KV.get<Item[]>(`items:${fromOwner}`, 'json'),
    env.FOODIE_KV.get<Item[]>(`cards:${fromOwner}`, 'json'),
    env.FOODIE_KV.get<Tombstone[]>(`tombstones:${fromOwner}`, 'json'),
  ]);
  if (modernItems === null && legacyItems === null && tombstones === null) return;

  await copyInventory(env, fromOwner, toOwner, actorUserId);
  // Deleting the source can erase a write another isolate already acknowledged
  // but this isolate cannot see yet. The inactive personal namespace stays as a
  // backup; no-copy leave explicitly tombstones and removes those items instead.
}

/** Tombstone every active item in a namespace so stale device caches cannot re-upload it. */
export async function tombstoneInventoryItems(
  env: Env,
  fromOwner: string,
  toOwner: string,
  actorUserId?: string,
): Promise<void> {
  if (fromOwner === toOwner) return;
  const readItems = (owner: string) =>
    env.FOODIE_KV.get<Item[]>(`items:${owner}`, 'json').then(
      (modern) => modern ?? env.FOODIE_KV.get<Item[]>(`cards:${owner}`, 'json'),
    );
  const [items, personalItems, storedTombstones] = await Promise.all([
    readItems(fromOwner).then((items) => items ?? []),
    readItems(toOwner).then((items) => items ?? []),
    env.FOODIE_KV.get<Tombstone[]>(`tombstones:${fromOwner}`, 'json').then((t) => t ?? []),
  ]);
  const checkpointPrefix = backupCheckpointFor(fromOwner, toOwner, actorUserId);
  const importedVersions = checkpointPrefix
    ? await readImportedBackupVersions(env, checkpointPrefix)
    : new Map<string, string[]>();
  const activeStoredTombstones = pruneTombstones(storedTombstones);
  const sharedCoveredIds = new Set([
    ...items.map((item) => item.id),
    ...activeStoredTombstones.map((tombstone) => tombstone.id),
  ]);
  // Expired household tombstones no longer cover inactive retained backups.
  // No-copy leave must purge versions already imported into the household,
  // while uncheckpointed personal writes remain untouched.
  const inactiveBackupItems = personalItems.filter((item) =>
    backupVersionIsImported(importedVersions, item) && !sharedCoveredIds.has(item.id),
  );
  if (!items.length && !storedTombstones.length && !inactiveBackupItems.length) return;

  const activeIds = new Set(items.map((item) => item.id));
  const now = new Date().toISOString();
  // Inactive backups are removed by the exact version that was checkpointed.
  // They are not ID-wide leave markers: a newer personal write racing this
  // cleanup is genuinely new data and must survive.
  const purgeMarkers = items.map((item) => ({
    id: item.id,
    deletedAt: now,
    purged: true,
    householdLeave: true,
  }));
  const tombstones = pruneTombstones(mergeTombstones(
    activeStoredTombstones.filter((t) => !activeIds.has(t.id)),
    purgeMarkers,
  ));
  await enqueueWrite(toOwner, {
    env,
    tombstones,
    mergeTombstonesOnFlush: true,
    removeStoredItemVersions: inactiveBackupItems.length
      ? inactiveBackupItems.map((item) => ({ id: item.id, updatedAt: item.updatedAt }))
      : undefined,
    actorUserId,
  });
}

/** Self-heals older households whose members still have a personal server inventory. */
export async function movePersonalInventoryToHousehold(env: Env, userId: string): Promise<void> {
  const user = await getUser(env, userId);
  if (!user?.household) return;
  if (!(await getHousehold(env, user.household))) return;
  await moveInventory(env, userId, `hh:${user.household}`, userId);
}

// ── Items (legacy KV key `cards:` still read for migration) ───────────────────

export async function getItems(env: Env, userId: string): Promise<Item[] | null> {
  const owner = await inventoryOwner(env, userId);
  const modern = await env.FOODIE_KV.get<Item[]>(`items:${owner}`, 'json');
  if (modern) return modern;
  return env.FOODIE_KV.get<Item[]>(`cards:${owner}`, 'json');
}

const TOMBSTONE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Trash metadata outranks a bare id: a snapshot copy must not overwrite a
 * restore/purge marker, and a snapshot survives a plain tombstone.
 * (Same rule the mobile / PWA merges use.)
 */
function tombstoneScore(t: Tombstone): number {
  return t.purged ? 3 : t.restoredAt ? 2 : t.item ? 1 : 0;
}

/** Merge by earliest deletedAt, richer tombstone first (same rule as item POST handlers). */
export function mergeTombstones(a: Tombstone[], b: Tombstone[]): Tombstone[] {
  const map = new Map<string, Tombstone>();
  for (const t of [...a, ...b]) {
    const ex = map.get(t.id);
    if (
      !ex ||
      tombstoneScore(t) > tombstoneScore(ex) ||
      (tombstoneScore(t) === tombstoneScore(ex) && t.deletedAt < ex.deletedAt)
    ) {
      map.set(t.id, t);
    }
  }
  return Array.from(map.values());
}

export function pruneTombstones(tombstones: Tombstone[]): Tombstone[] {
  const cutoff = Date.now() - TOMBSTONE_MAX_AGE_MS;
  return tombstones.filter(t => new Date(t.deletedAt).getTime() > cutoff);
}

/** Union by id — keeps the item with the newer updatedAt (same rule clients use). */
export function mergeItemsByVersion(a: Item[], b: Item[]): Item[] {
  const map = new Map<string, Item>();
  for (const item of a) map.set(item.id, item);
  for (const item of b) {
    const ex = map.get(item.id);
    if (!ex) {
      map.set(item.id, item);
      continue;
    }
    // Compare instants, not strings — offsets/precision differ across writers.
    // Incoming still wins ties; an unparsable incoming never beats a valid one.
    const tIn = Date.parse(item.updatedAt);
    const tEx = Date.parse(ex.updatedAt);
    if (Number.isNaN(tEx) || (!Number.isNaN(tIn) && tIn >= tEx)) {
      map.set(item.id, item);
    }
  }
  return Array.from(map.values());
}

type HouseholdLeaveInvalidation = { id: string; before: string };

function timestampIsBeforeOrEqual(at: string, before: string): boolean {
  const atTime = Date.parse(at);
  const beforeTime = Date.parse(before);
  if (!Number.isNaN(atTime) && !Number.isNaN(beforeTime)) return atTime <= beforeTime;
  return at <= before;
}

function isObsoleteHouseholdLeave(
  tombstone: Tombstone,
  invalidations: HouseholdLeaveInvalidation[],
): boolean {
  return !!tombstone.householdLeave && invalidations.some((invalidation) =>
    invalidation.id === tombstone.id &&
    timestampIsBeforeOrEqual(tombstone.deletedAt, invalidation.before),
  );
}

/**
 * Per-isolate write coalescer — item payloads union because absence is not a
 * delete. Merge-mode tombstone payloads union so queued deletions survive;
 * an exact putTombstones write still replaces them when it is the latest patch.
 */
type PendingWrite = {
  env: Env;
  actorUserIds: string[];
  items?: Item[];
  tombstones?: Tombstone[];
  /**
   * When true, flush re-reads KV and merges queued tombstones (putItems path).
   * When false, write the exact latest list (putTombstones), even if coalesced
   * onto an item batch.
   */
  mergeTombstonesOnFlush?: boolean;
  obsoleteHouseholdLeaveMarkers?: HouseholdLeaveInvalidation[];
  removeStoredItemVersions?: Array<{ id: string; updatedAt: string }>;
  waiters: Array<{ resolve: () => void; reject: (err: unknown) => void }>;
};
const pendingWrites = new Map<string, PendingWrite>();
const flushing = new Set<string>();

function enqueueWrite(
  userId: string,
  patch: {
    env: Env;
    items?: Item[];
    tombstones?: Tombstone[];
    mergeTombstonesOnFlush?: boolean;
    obsoleteHouseholdLeaveMarkers?: HouseholdLeaveInvalidation[];
    removeStoredItemVersions?: Array<{ id: string; updatedAt: string }>;
    actorUserId?: string;
  },
): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = pendingWrites.get(userId);
    if (existing) {
      existing.env = patch.env;
      if (patch.actorUserId && !existing.actorUserIds.includes(patch.actorUserId)) {
        existing.actorUserIds.push(patch.actorUserId);
      }
      if (patch.items !== undefined) {
        existing.items = existing.items
          ? mergeItemsByVersion(existing.items, patch.items)
          : patch.items;
      }
      if (patch.obsoleteHouseholdLeaveMarkers) {
        existing.obsoleteHouseholdLeaveMarkers = [
          ...(existing.obsoleteHouseholdLeaveMarkers ?? []),
          ...patch.obsoleteHouseholdLeaveMarkers,
        ];
        // Invalidation applies to leave markers already queued before this
        // copy-back patch. A later no-copy patch can still add a fresh marker.
        existing.tombstones = existing.tombstones?.filter((tombstone) =>
          !isObsoleteHouseholdLeave(tombstone, patch.obsoleteHouseholdLeaveMarkers!),
        );
      }
      if (patch.tombstones !== undefined) {
        existing.tombstones = patch.mergeTombstonesOnFlush
          ? mergeTombstones(
            pruneTombstones(existing.tombstones ?? []),
            pruneTombstones(patch.tombstones),
          )
          : patch.tombstones;
        existing.mergeTombstonesOnFlush = patch.mergeTombstonesOnFlush;
      }
      if (patch.removeStoredItemVersions) {
        existing.removeStoredItemVersions = [
          ...(existing.removeStoredItemVersions ?? []),
          ...patch.removeStoredItemVersions,
        ];
      }
      existing.waiters.push({ resolve, reject });
    } else {
      pendingWrites.set(userId, {
        env: patch.env,
        actorUserIds: patch.actorUserId ? [patch.actorUserId] : [],
        items: patch.items,
        tombstones: patch.tombstones,
        mergeTombstonesOnFlush: patch.mergeTombstonesOnFlush,
        obsoleteHouseholdLeaveMarkers: patch.obsoleteHouseholdLeaveMarkers,
        removeStoredItemVersions: patch.removeStoredItemVersions,
        waiters: [{ resolve, reject }],
      });
    }
    void flushInventoryWrites(userId);
  });
}

export async function putItems(
  env: Env,
  userId: string,
  items: Item[],
  tombstones?: Tombstone[],
): Promise<void> {
  const owner = await inventoryOwner(env, userId);
  const ownerTombstones = owner.startsWith('hh:')
    ? tombstones?.filter((t) => !t.householdLeave)
    : tombstones;
  return enqueueWrite(owner, {
    env,
    items,
    tombstones: ownerTombstones,
    // Item batches re-merge against KV on flush so coalesced POSTs cannot drop deletes.
    mergeTombstonesOnFlush: tombstones !== undefined ? true : undefined,
    actorUserId: userId,
  });
}

/**
 * Wait until every queued/in-flight inventory write for `owner` has landed.
 * Used around household owner switches so a write bound to the old namespace
 * can be captured by a follow-up copyInventory instead of being stranded.
 * shortcut: per-isolate only — a write racing in from another isolate can
 * still land late; the household flows re-copy after the switch to catch it.
 */
export async function drainInventoryWrites(owner: string): Promise<void> {
  while (pendingWrites.has(owner) || flushing.has(owner)) {
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function flushInventoryWrites(userId: string): Promise<void> {
  if (flushing.has(userId)) return;
  flushing.add(userId);
  try {
    while (pendingWrites.has(userId)) {
      const batch = pendingWrites.get(userId)!;
      pendingWrites.delete(userId);
      try {
        for (const actorUserId of batch.actorUserIds) {
          if (await isAccountWriteFenced(batch.env, actorUserId)) {
            throw new AccountDeletedError();
          }
        }
        // Merge tombstones first — the merged set gates which merged items persist.
        let mergedTombstones: Tombstone[] | undefined;
        if (batch.tombstones !== undefined) {
          let toWrite = batch.tombstones;
          if (batch.mergeTombstonesOnFlush) {
            const invalidations = batch.obsoleteHouseholdLeaveMarkers ?? [];
            const storedRows = ((
              await batch.env.FOODIE_KV.get<Tombstone[]>(`tombstones:${userId}`, 'json')
            ) ?? []).filter((t) => !isObsoleteHouseholdLeave(t, invalidations));
            const stored = pruneTombstones(storedRows);
            toWrite = pruneTombstones(mergeTombstones(stored, pruneTombstones(batch.tombstones)));
          }
          if (userId.startsWith('hh:')) {
            toWrite = toWrite.filter((t) => !t.householdLeave);
          }
          mergedTombstones = toWrite;
          await batch.env.FOODIE_KV.put(
            `tombstones:${userId}`,
            JSON.stringify(toWrite),
          );
        }
        if (
          batch.items === undefined &&
          (mergedTombstones?.length || batch.removeStoredItemVersions?.length)
        ) {
          const suppressedIds = new Set((mergedTombstones ?? []).map((t) => t.id));
          const removals = batch.removeStoredItemVersions ?? [];
          const storedItems =
            ((await batch.env.FOODIE_KV.get<Item[]>(`items:${userId}`, 'json')) ??
              (await batch.env.FOODIE_KV.get<Item[]>(`cards:${userId}`, 'json'))) ??
            [];
          const retained = storedItems.filter((item) =>
            !suppressedIds.has(item.id) &&
            !removals.some((removed) =>
              removed.id === item.id && coversImportedVersion(removed.updatedAt, item.updatedAt),
            ),
          );
          if (retained.length !== storedItems.length) {
            await batch.env.FOODIE_KV.put(`items:${userId}`, JSON.stringify(retained));
            await batch.env.FOODIE_KV.delete(`cards:${userId}`);
          }
        }
        if (batch.items !== undefined) {
          // Server-side reconciliation: a stale POST must not drop items another
          // device added concurrently. Union by id, newer updatedAt wins.
          const stored =
            ((await batch.env.FOODIE_KV.get<Item[]>(`items:${userId}`, 'json')) ??
              (await batch.env.FOODIE_KV.get<Item[]>(`cards:${userId}`, 'json'))) ??
            [];
          const tombstones =
            mergedTombstones ??
            (await batch.env.FOODIE_KV.get<Tombstone[]>(`tombstones:${userId}`, 'json')) ??
            [];
          const gone = new Set(tombstones.map((t) => t.id));
          const removals = batch.removeStoredItemVersions ?? [];
          const merged = mergeItemsByVersion(stored, batch.items).filter(
            (c) =>
              !gone.has(c.id) &&
              !removals.some((removed) =>
                removed.id === c.id && coversImportedVersion(removed.updatedAt, c.updatedAt),
              ),
          );
          await batch.env.FOODIE_KV.put(`items:${userId}`, JSON.stringify(merged));
          // Drop legacy key after a successful write so digests/clients converge.
          await batch.env.FOODIE_KV.delete(`cards:${userId}`);
        }
        for (const w of batch.waiters) w.resolve();
      } catch (err) {
        for (const w of batch.waiters) w.reject(err);
      }
    }
  } finally {
    flushing.delete(userId);
  }
}

/** @deprecated Use getItems */
export const getCards = getItems;
/** @deprecated Use putItems */
export const putCards = putItems;

// ── Web Push subscriptions ────────────────────────────────────────────────────
// One KV record per endpoint: `pushsub:{userId}:{endpointHash}` — avoids
// read-modify-write races across devices updating different subscriptions.

export interface StoredPushSubscription {
  endpoint:  string;
  p256dh:    string;
  auth:      string;
  createdAt: string;
}

export async function endpointKeyHash(endpoint: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return [...new Uint8Array(digest)]
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
}

function pushSubKey(userId: string, endpointHash: string): string {
  return `pushsub:${userId}:${endpointHash}`;
}

export async function getPushSubscriptions(
  env: Env,
  userId: string,
): Promise<StoredPushSubscription[]> {
  const prefix = `pushsub:${userId}:`;
  const out: StoredPushSubscription[] = [];
  let cursor: string | undefined;

  do {
    const list = await env.FOODIE_KV.list({ prefix, cursor });
    const names = list.keys.map(k => k.name);
    const values = await Promise.all(
      names.map(name => env.FOODIE_KV.get<StoredPushSubscription>(name, 'json')),
    );
    for (const sub of values) {
      if (sub?.endpoint && sub.p256dh && sub.auth) out.push(sub);
    }
    cursor = list.list_complete ? undefined : list.cursor;
  } while (cursor);

  return out;
}

export async function putPushSubscription(
  env: Env,
  userId: string,
  sub: StoredPushSubscription,
): Promise<void> {
  const hash = await endpointKeyHash(sub.endpoint);
  await env.FOODIE_KV.put(pushSubKey(userId, hash), JSON.stringify(sub));
}

export async function deletePushSubscription(
  env: Env,
  userId: string,
  endpoint: string,
): Promise<void> {
  const hash = await endpointKeyHash(endpoint);
  await env.FOODIE_KV.delete(pushSubKey(userId, hash));
}

// ── Tombstones ────────────────────────────────────────────────────────────────

export const getTombstones = async (env: Env, userId: string) =>
  env.FOODIE_KV.get<Tombstone[]>(
    `tombstones:${await inventoryOwner(env, userId)}`,
    'json',
  );

/** Coalesced like putItems — writes the exact latest list (no KV re-merge). */
export async function putTombstones(
  env: Env,
  userId: string,
  tombstones: Tombstone[],
): Promise<void> {
  const owner = await inventoryOwner(env, userId);
  return enqueueWrite(owner, {
    env,
    tombstones,
    mergeTombstonesOnFlush: false,
    actorUserId: userId,
  });
}


// ── Account deletion ──────────────────────────────────────────────────────────

async function listKeyNames(env: Env, prefix: string): Promise<string[]> {
  const names: string[] = [];
  let cursor: string | undefined;
  do {
    const list = await env.FOODIE_KV.list({ prefix, cursor });
    for (const { name } of list.keys) names.push(name);
    cursor = list.list_complete ? undefined : list.cursor;
  } while (cursor);
  return names;
}



export class AccountDeletionIncomplete extends Error {
  constructor() {
    super('Account deletion needs another retry');
    this.name = 'AccountDeletionIncomplete';
  }
}

async function scanDeleteUserRecords(
  env: Env,
  prefix: string,
  stateKey: string,
  matches: (value: unknown) => boolean,
): Promise<void> {
  const state = (await env.FOODIE_KV.get<{ cursor?: string }>(stateKey, 'json')) ?? {};
  const listed = await env.FOODIE_KV.list({ prefix, cursor: state.cursor, limit: 100 });
  for (const { name } of listed.keys) {
    if (matches(await env.FOODIE_KV.get(name, 'json'))) await env.FOODIE_KV.delete(name);
  }
  if (!listed.list_complete) {
    await env.FOODIE_KV.put(stateKey, JSON.stringify({ cursor: listed.cursor }));
    throw new AccountDeletionIncomplete();
  }
  await env.FOODIE_KV.delete(stateKey);
}

async function deleteKeys(env: Env, keys: Iterable<string>): Promise<void> {
  for (const key of keys) await env.FOODIE_KV.delete(key);
}

export async function deleteAccountData(env: Env, user: User): Promise<void> {
  const fenceKey = accountWriteFenceKey(user.id);
  if (!(await env.FOODIE_KV.get(fenceKey))) {
    await env.FOODIE_KV.put(fenceKey, '1', { expirationTtl: 24 * 60 * 60 });
  }
  try {
    await deleteAccountDataInner(env, user);
  } catch (err) {
    // Keep the fence across bounded-scan continuation; other failures leave the
    // account active, so normal saves must resume.
    if (!(err instanceof AccountDeletionIncomplete)) {
      await env.FOODIE_KV.delete(fenceKey).catch(() => {});
    }
    throw err;
  }
}

async function putDeletedMarker(env: Env, key: string): Promise<void> {
  const value = JSON.stringify({ state: 'deleted' });
  const options = { expirationTtl: 24 * 60 * 60 };
  try {
    await env.FOODIE_KV.put(key, value, options);
  } catch (err) {
    // KV allows roughly one write per second to the same key. Concurrent or
    // rapid retry deletion must not strand identity removal behind that limit.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const existing = await env.FOODIE_KV.get<{ state?: string }>(key, 'json');
    if (existing?.state !== 'deleted') await env.FOODIE_KV.put(key, value, options);
  }
}

function accountWriteFenceKey(userId: string): string {
  return `userwritefence:${userId}`;
}

async function isAccountWriteFenced(env: Env, userId: string): Promise<boolean> {
  const [fence, deleted] = await Promise.all([
    env.FOODIE_KV.get(accountWriteFenceKey(userId)),
    env.FOODIE_KV.get<{ state?: string }>(`userdeletion:${userId}`, 'json'),
  ]);
  return fence !== null || deleted?.state === 'deleted';
}

/**
 * Best-effort erase of every server-side record owned by an account. Shared
 * household inventory is kept while other members remain; a household left
 * empty by the deletion is erased with its inventory.
 */
async function deleteAccountDataInner(env: Env, user: User): Promise<void> {
  const userId = user.id;
  const email = user.email.trim().toLowerCase();
  const cleanupKey = `deletehouseholds:${userId}`;
  const deletionKey = `userdeletion:${userId}`;
  // Membership keys may exist without user.household when a join failed halfway,
  // so find them by suffix instead of trusting only the user record. Persist the
  // targets first: after membership keys are erased they cannot be rediscovered.
  const persistedCodes = (await env.FOODIE_KV.get<string[]>(cleanupKey, 'json')) ?? [];
  const leaveCleanup = await env.FOODIE_KV.get<{ code?: string }>(`leavecleanup:${userId}`, 'json');
  const membershipKeys = (await listKeyNames(env, 'hhmember:'))
    .filter((key) => key.endsWith(`:${userId}`));
  const householdCodes = [...new Set([
    ...persistedCodes,
    ...(leaveCleanup?.code ? [leaveCleanup.code] : []),
    ...(user.household ? [user.household] : []),
    ...membershipKeys.map((key) => key.slice('hhmember:'.length, -(userId.length + 1))),
  ])];
  if (householdCodes.length) await env.FOODIE_KV.put(cleanupKey, JSON.stringify(householdCodes));

  for (const code of householdCodes) await drainInventoryWrites(`hh:${code}`);
  await drainInventoryWrites(userId);

  await deleteKeys(env, membershipKeys);
  for (const code of householdCodes) {
    if ((await listHouseholdMemberIds(env, code)).length === 0) {
      await deleteHousehold(env, code);
    }
  }
  await env.FOODIE_KV.delete(cleanupKey);

  await deleteKeys(env, [
    `items:${userId}`,
    `cards:${userId}`,
    `tombstones:${userId}`,
    `prefs:${userId}`,
    `digeststamp:${userId}`,
    `leavecleanup:${userId}`,
  ]);
  await deleteKeys(env, await listKeyNames(env, `pushsub:${userId}:`));
  await deleteKeys(env, await listKeyNames(env, `hhimported:${userId}:`));

  // Passkey credentials are keyed by credential id, so user-owned rows can only
  // be found by inspecting values. Passkeys are legacy/unused; scan cost stays low.
  await scanDeleteUserRecords(env, 'cred:', `deletescan:cred:${userId}`, (value) =>
    (value as Credential | null)?.userId === userId,
  );

  // Auth challenges and magic links expire in minutes, but deletion should not
  // wait for their TTLs because both carry the account email/user id.
  await scanDeleteUserRecords(env, 'challenge:', `deletescan:challenge:${userId}`, (value) => {
    const challenge = value as ChallengeData | null;
    return challenge?.userId === userId || challenge?.email === email;
  });
  await scanDeleteUserRecords(env, 'magiclink:', `deletescan:magiclink:${userId}`, (value) => {
    const magic = value as MagicLinkData | null;
    return magic?.userId === userId || magic?.email === email;
  });
  await deleteKeys(env, await listKeyNames(env, `magiccode:${email}:`));

  const encodedEmail = encodeURIComponent(email);
  const failedAttemptKeys = (await listKeyNames(env, 'magicfail:'))
    .filter((key) => key.includes(`:${encodedEmail}:`));
  await deleteKeys(env, failedAttemptKeys);

  // Mark deletion before removing identity: concurrent user upserts check this
  // after writing and undo themselves instead of resurrecting the account.
  await putDeletedMarker(env, deletionKey);
  // Close the opposite race too: checkpoint writes that were already in flight
  // self-undo when they observe this marker, and this final scan catches any
  // that completed before they could observe the earlier fence.
  await deleteKeys(env, await listKeyNames(env, `hhimported:${userId}:`));
  await env.FOODIE_KV.delete(`email:${email}`);
  await env.FOODIE_KV.delete(`user:${userId}`);
}

// ── User upsert (shared by passkey + magic link registration) ─────────────────

export async function upsertUserByEmail(
  env:   Env,
  email: string,
): Promise<string> {
  const existing = await getUserIdByEmail(env, email);
  if (existing) return existing;

  const userId   = crypto.randomUUID();
  const username = (email.split('@')[0] ?? '').replace(/[^a-z0-9_]/gi, '').slice(0, 20) || 'user';

  await putUser(env, { id: userId, username, email, createdAt: new Date().toISOString() });
  await putEmailIndex(env, email, userId);

  return userId;
}
