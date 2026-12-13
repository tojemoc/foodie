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

/** LWW merge with tombstones — identical rules to the Worker / PWA client. */
export function mergeItems(
  localItems: Item[],
  remoteItems: Item[],
  localTombstones: Tombstone[],
  remoteTombstones: Tombstone[],
): MergeResult {
  const remoteItemIds = new Set(remoteItems.map((item) => item.id));
  const tombstoneMap = new Map<string, Tombstone>();
  for (const t of [...remoteTombstones, ...localTombstones]) {
    // A leave-without-copy marker is only valid while that item stays absent.
    // Rejoining a household where it still exists makes the marker obsolete.
    if (t.householdLeave && remoteItemIds.has(t.id)) continue;
    const existing = tombstoneMap.get(t.id);
    if (
      !existing ||
      tombstoneScore(t) > tombstoneScore(existing) ||
      (tombstoneScore(t) === tombstoneScore(existing) &&
        t.deletedAt < existing.deletedAt)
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

  const items = Array.from(itemMap.values()).filter((c) => !tombstoneMap.has(c.id));
  return { items, tombstones };
}
