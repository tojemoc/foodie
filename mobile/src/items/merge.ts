import type { Item, Tombstone } from './types';

export interface MergeResult {
  items: Item[];
  tombstones: Tombstone[];
}

/**
 * Trash metadata outranks a bare id: a snapshot copy must not overwrite a
 * restore/purge marker, and a snapshot survives a plain tombstone.
 */
function tombstoneScore(t: Tombstone): number {
  return t.purged ? 3 : t.restoredAt ? 2 : t.item ? 1 : 0;
}

function compareTimestampInstants(a: string, b: string): number {
  const at = Date.parse(a);
  const bt = Date.parse(b);
  if (!Number.isNaN(at) && !Number.isNaN(bt)) return at - bt;
  return a < b ? -1 : a > b ? 1 : 0;
}

function ordinaryDeletionPrecedence(candidate: Tombstone, existing: Tombstone): Tombstone | null {
  if (!!candidate.householdLeave === !!existing.householdLeave) return null;
  const ordinary = candidate.householdLeave ? existing : candidate;
  const leave = candidate.householdLeave ? candidate : existing;
  // Restore metadata is trash state, not a deletion. A delete made after the
  // ownership transition is explicit user intent and outranks leave suppression;
  // an older shared delete must not erase the leave marker's version cutoff.
  if (ordinary.restoredAt) return null;
  return compareTimestampInstants(ordinary.deletedAt, leave.deletedAt) > 0 ? ordinary : leave;
}

function coversImportedVersion(importedAt: string, itemAt: string): boolean {
  const importedTime = Date.parse(importedAt);
  const itemTime = Date.parse(itemAt);
  if (Number.isNaN(importedTime) || Number.isNaN(itemTime)) return importedAt === itemAt;
  return itemTime <= importedTime;
}

function tombstoneCoversItem(tombstone: Tombstone, item: Item): boolean {
  if (!tombstone.householdLeave || !tombstone.itemUpdatedAt) return true;
  return coversImportedVersion(tombstone.itemUpdatedAt, item.updatedAt);
}

/** LWW merge with tombstones — identical rules to the Worker / PWA client. */
export function mergeItems(
  localItems: Item[],
  remoteItems: Item[],
  localTombstones: Tombstone[],
  remoteTombstones: Tombstone[],
): MergeResult {
  const remoteItemIds = new Set(remoteItems.map((item) => item.id));
  const tombstoneMap = new Map<string, Tombstone>();
  for (const [index, t] of [...remoteTombstones, ...localTombstones].entries()) {
    // Only a local leave-without-copy marker is obsolete when rejoining makes
    // the item visible again. A server marker can race the item read during
    // another device's leave; keeping it avoids showing an item the server
    // will suppress as fully synced.
    const isLocal = index >= remoteTombstones.length;
    if (isLocal && t.householdLeave && remoteItemIds.has(t.id)) continue;
    const existing = tombstoneMap.get(t.id);
    const ordinaryPrecedence = existing ? ordinaryDeletionPrecedence(t, existing) : null;
    if (ordinaryPrecedence) {
      tombstoneMap.set(t.id, ordinaryPrecedence);
      continue;
    }
    if (
      !existing ||
      tombstoneScore(t) > tombstoneScore(existing) ||
      (tombstoneScore(t) === tombstoneScore(existing) &&
        (compareTimestampInstants(t.deletedAt, existing.deletedAt) *
          (t.householdLeave && existing.householdLeave ? 1 : -1) > 0))
    ) {
      tombstoneMap.set(t.id, t);
    }
  }
  const tombstones = Array.from(tombstoneMap.values());

  const itemMap = new Map<string, Item>();
  for (const item of remoteItems) itemMap.set(item.id, item);
  for (const item of localItems) {
    const remote = itemMap.get(item.id);
    if (!remote || item.updatedAt > remote.updatedAt) {
      itemMap.set(item.id, item);
    }
  }

  const items = Array.from(itemMap.values()).filter((item) => {
    const tombstone = tombstoneMap.get(item.id);
    return !tombstone || !tombstoneCoversItem(tombstone, item);
  });
  return { items, tombstones };
}
