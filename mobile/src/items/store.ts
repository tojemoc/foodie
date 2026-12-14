import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Item, Tombstone } from './types';

const ANON_ITEMS_KEY = 'foodie_v3_items:anon';
const ANON_TOMBSTONE_KEY = 'foodie_v3_tombstones:anon';
/** Pre-namespace keys — migrated into the anonymous namespace once. */
const LEGACY_ITEMS_KEY = 'foodie_v3_items';
const LEGACY_CARDS_KEY = 'foodie_v3_cards';
const LEGACY_TOMBSTONE_KEY = 'foodie_v3_tombstones';
export const TOMBSTONE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export type StorageNamespace =
  | { kind: 'anonymous' }
  | { kind: 'account'; userId: string };

let _namespace: StorageNamespace = { kind: 'anonymous' };
/** Account/namespace ownership — rollback logic must key off this only. */
let _generation = 0;
/** Bumped by namespace switches and household ownership transitions; async syncs discard stale generations. */
let _syncGeneration = 0;
let _items: Item[] = [];
let _tombstones: Tombstone[] = [];
const listeners = new Set<() => void>();

function itemsKey(ns: StorageNamespace): string {
  return ns.kind === 'anonymous' ? ANON_ITEMS_KEY : `foodie_v3_items:user:${ns.userId}`;
}

function tombstoneKey(ns: StorageNamespace): string {
  return ns.kind === 'anonymous'
    ? ANON_TOMBSTONE_KEY
    : `foodie_v3_tombstones:user:${ns.userId}`;
}

/** Bumped on every publish — loadFromStorage() uses it to avoid replacing
 *  in-memory state that changed while its reads were in flight. */
let _mutations = 0;
/** Bumped only by user edits, not by sync/storage publication. */
let _editMutations = 0;

function notify(edit = false): void {
  _mutations += 1;
  if (edit) _editMutations += 1;
  for (const l of listeners) l();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getStorageNamespace(): StorageNamespace {
  return _namespace;
}

export function getStorageGeneration(): number {
  return _syncGeneration;
}

export function getStorageEditRevision(): number {
  return _editMutations;
}

/** Invalidate in-flight syncs after a server-side inventory ownership change. */
export function invalidateInventorySync(): void {
  _syncGeneration += 1;
}

/**
 * Switch the active local inventory namespace.
 * Does not merge data between namespaces — call loadFromStorage() after.
 */
export async function selectStorageNamespace(ns: StorageNamespace): Promise<void> {
  _namespace = ns;
  _items = [];
  _tombstones = [];
  _generation += 1;
  _syncGeneration += 1;
}

export function getItems(): Item[] {
  return _items;
}

export function getTombstones(): Tombstone[] {
  return _tombstones;
}

export function setItems(items: Item[]): void {
  _items = items;
  void persistItems();
  notify();
}

export function setTombstones(tombstones: Tombstone[]): void {
  _tombstones = tombstones;
  void persistTombstones();
  notify();
}

export function addItem(item: Item): void {
  _items = [item, ..._items];
  void persistItems();
  notify(true);
}

export function updateItem(updated: Item): void {
  _items = _items.map((c) => (c.id === updated.id ? updated : c));
  void persistItems();
  notify(true);
}

export function removeItem(id: string): void {
  const victim = _items.find((c) => c.id === id);
  _items = _items.filter((c) => c.id !== id);
  addTombstone(id, victim);
  void persistItems();
  notify(true);
}

function addTombstone(id: string, item?: Item): void {
  _tombstones = _tombstones.filter((t) => t.id !== id);
  _tombstones.push({
    id,
    deletedAt: new Date().toISOString(),
    ...(item ? { item } : {}),
  });
  void persistTombstones();
}

function newItemId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `local-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
}

/**
 * Restore a trashed item under a FRESH id. The old id's tombstone must survive
 * (the Worker union-merges tombstones), so reusing it would just re-delete the
 * item on the next sync. The item write is awaited BEFORE the tombstone is
 * flagged restored — a failed write leaves the entry restorable instead of
 * losing the item. Rejects on persistence failure.
 */
export async function restoreTombstone(id: string): Promise<boolean> {
  const ns = _namespace;
  const gen = _generation;
  // Synchronous up to the in-memory commit — a second restore call on the same
  // tombstone sees restoredAt already set and bails.
  const t = _tombstones.find((t) => t.id === id);
  if (!t?.item || t.restoredAt || t.purged) return false;
  if (Date.now() - new Date(t.deletedAt).getTime() >= TOMBSTONE_MAX_AGE_MS) {
    return false;
  }
  const now = new Date().toISOString();
  const restoredItem = {
    ...t.item,
    id: newItemId(),
    createdAt: now,
    updatedAt: now,
  };
  _items = [restoredItem, ..._items];
  _tombstones = _tombstones.map((x) =>
    x.id === id ? { ...x, restoredAt: now } : x,
  );
  // Serialize NOW — awaiting before reading the live lists again could write
  // the next account's data into this namespace after a mid-flight switch.
  const itemsJson = JSON.stringify(_items);
  const tombstonesJson = JSON.stringify(_tombstones);
  notify(true);
  try {
    // Writes go to the namespace captured above, and commit to memory first —
    // a concurrent inventory change during the await builds on this state
    // instead of having its write clobber the restored item. Re-serialize at
    // write time while this account still owns memory so a concurrent purge
    // or sync isn't lost; after a switch the captured snapshot is correct.
    const iJson = gen === _generation ? JSON.stringify(_items) : itemsJson;
    await AsyncStorage.setItem(itemsKey(ns), iJson);
    const tJson =
      gen === _generation ? JSON.stringify(_tombstones) : tombstonesJson;
    await AsyncStorage.setItem(tombstoneKey(ns), tJson);
  } catch (e) {
    // Failed write → stay eligible for restore. Revert only this restore's
    // changes; later, unrelated mutations survive. Skip the rollback if the
    // account switched mid-flight — the new namespace owns memory now.
    if (gen === _generation) {
      _items = _items.filter((i) => i !== restoredItem);
      _tombstones = _tombstones.map((x) =>
        x.id === id && x.restoredAt === now
          ? { ...x, restoredAt: t.restoredAt }
          : x,
      );
      notify(true);
    }
    throw e;
  }
  return true;
}

/** "Delete forever" — strip the snapshot; the bare tombstone keeps the id dead. */
export function purgeTombstone(id: string): void {
  _tombstones = _tombstones.map((t) =>
    t.id === id ? { id: t.id, deletedAt: t.deletedAt, purged: true } : t,
  );
  void persistTombstones();
  notify(true);
}

export async function clearAccountStorage(userId: string): Promise<void> {
  await AsyncStorage.multiRemove([
    `foodie_v3_items:user:${userId}`,
    `foodie_v3_tombstones:user:${userId}`,
  ]);
}

export async function loadFromStorage(): Promise<Item[]> {
  const gen = _generation;
  const mut = _mutations;
  const ns = _namespace;
  const iKey = itemsKey(ns);
  const tKey = tombstoneKey(ns);

  let nextItems: Item[] = [];
  let nextTombstones: Tombstone[] = [];

  try {
    let raw = await AsyncStorage.getItem(iKey);
    // One-time migration of pre-namespace inventory into the anonymous namespace.
    if (!raw && ns.kind === 'anonymous') {
      raw =
        (await AsyncStorage.getItem(LEGACY_ITEMS_KEY)) ??
        (await AsyncStorage.getItem(LEGACY_CARDS_KEY));
      if (raw) {
        await AsyncStorage.setItem(iKey, raw);
        await AsyncStorage.multiRemove([LEGACY_ITEMS_KEY, LEGACY_CARDS_KEY]);
      }
    }
    if (raw) nextItems = JSON.parse(raw) as Item[];
  } catch {
    nextItems = [];
  }

  try {
    let raw = await AsyncStorage.getItem(tKey);
    if (!raw && ns.kind === 'anonymous') {
      raw = await AsyncStorage.getItem(LEGACY_TOMBSTONE_KEY);
      if (raw) {
        await AsyncStorage.setItem(tKey, raw);
        await AsyncStorage.removeItem(LEGACY_TOMBSTONE_KEY);
      }
    }
    if (raw) nextTombstones = JSON.parse(raw) as Tombstone[];
    const cutoff = Date.now() - TOMBSTONE_MAX_AGE_MS;
    nextTombstones = nextTombstones.filter(
      (t) => new Date(t.deletedAt).getTime() > cutoff,
    );
  } catch {
    nextTombstones = [];
  }

  if (gen !== _generation) return _items;
  // Mutations made while the reads were in flight are newer than the snapshot
  // we just loaded — keep them rather than publish stale data.
  if (mut !== _mutations) return _items;

  _items = nextItems;
  _tombstones = nextTombstones;
  await AsyncStorage.setItem(tKey, JSON.stringify(_tombstones)).catch(() => {});
  notify();
  return _items;
}

async function persistItems(): Promise<void> {
  const key = itemsKey(_namespace);
  const payload = JSON.stringify(_items);
  await AsyncStorage.setItem(key, payload);
}

async function persistTombstones(): Promise<void> {
  const key = tombstoneKey(_namespace);
  const payload = JSON.stringify(_tombstones);
  await AsyncStorage.setItem(key, payload);
}

export function makeItem(
  partial: Omit<Item, 'id' | 'createdAt' | 'updatedAt'>,
): Item {
  const now = new Date().toISOString();
  return {
    ...partial,
    id: newItemId(),
    createdAt: now,
    updatedAt: now,
  };
}

export function touchItem(item: Item): Item {
  return { ...item, updatedAt: new Date().toISOString() };
}
