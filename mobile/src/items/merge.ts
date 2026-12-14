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

function preferTombstone(candidate: Tombstone, existing: Tombstone): boolean {
  return tombstoneScore(candidate) > tombstoneScore(existing) ||
    (tombstoneScore(candidate) === tombstoneScore(existing) &&
      compareTimestampInstants(candidate.deletedAt, existing.deletedAt) *
        (candidate.householdLeave && existing.householdLeave ? 1 : -1) > 0);
}

function mergeTombstoneEntries(entries: Tombstone[]): Tombstone[] {
  const byId = new Map<string, Tombstone[]>();
  for (const tombstone of entries) {
    const group = byId.get(tombstone.id) ?? [];
    group.push(tombstone);
    byId.set(tombstone.id, group);
  }
  const merged: Tombstone[] = [];
  for (const group of byId.values()) {
    let ordinary: Tombstone | undefined;
    let leave: Tombstone | undefined;
    for (const tombstone of group) {
      if (tombstone.householdLeave) {
        if (!leave || preferTombstone(tombstone, leave)) leave = tombstone;
      } else if (!ordinary || preferTombstone(tombstone, ordinary)) {
        ordinary = tombstone;
      }
    }
    if (ordinary && leave) {
      // A restore uses a fresh item id, so its old id stays dead for the
      // ordinary tombstone's whole lifetime. Keep the leave cutoff beside it;
      // after the ordinary tombstone expires it still suppresses stale versions.
      if (ordinary.restoredAt) {
        merged.push(ordinary, leave);
      } else {
        merged.push(
          compareTimestampInstants(ordinary.deletedAt, leave.deletedAt) > 0 ? ordinary : leave,
        );
      }
    } else if (ordinary ?? leave) {
      merged.push((ordinary ?? leave)!);
    }
  }
  return merged;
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
  const entries: Tombstone[] = [];
  for (const [index, tombstone] of [...remoteTombstones, ...localTombstones].entries()) {
    // Only a local leave-without-copy marker is obsolete when rejoining makes
    // the item visible again. A server marker can race the item read during
    // another device's leave; keeping it avoids showing an item the server
    // will suppress as fully synced.
    const isLocal = index >= remoteTombstones.length;
    if (isLocal && tombstone.householdLeave && remoteItemIds.has(tombstone.id)) continue;
    entries.push(tombstone);
  }
  const tombstones = mergeTombstoneEntries(entries);
  const coverage = new Map<string, Tombstone[]>();
  for (const tombstone of tombstones) {
    const group = coverage.get(tombstone.id) ?? [];
    group.push(tombstone);
    coverage.set(tombstone.id, group);
  }

  const itemMap = new Map<string, Item>();
  for (const item of remoteItems) itemMap.set(item.id, item);
  for (const item of localItems) {
    const remote = itemMap.get(item.id);
    if (!remote || item.updatedAt > remote.updatedAt) {
      itemMap.set(item.id, item);
    }
  }

  const items = Array.from(itemMap.values()).filter((item) =>
    !(coverage.get(item.id) ?? []).some((tombstone) => tombstoneCoversItem(tombstone, item)),
  );
  return { items, tombstones };
}
