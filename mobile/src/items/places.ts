import AsyncStorage from '@react-native-async-storage/async-storage';
import { getItems, touchItem, updateItem } from './store';
import { DEFAULT_PLACEMENTS, setPlaceRegistry, type Place } from './types';

const PLACES_KEY = 'foodie_v3_places';
const DEFAULT_EMOJI = '📍';

// shortcut: places are per-device (AsyncStorage), not synced — sync via the
// Worker once places need to roam across devices.
let _places: Place[] | null = null;
/** Resolves once the persisted list is read; edits await it so a save can't
 *  persist defaults over the stored list while the read is in flight. */
let _loadPromise: Promise<void> | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const l of listeners) l();
}

export function subscribePlaces(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The user's places — DEFAULT_PLACEMENTS until loadPlaces() / edits land. */
export function getPlaces(): Place[] {
  return _places ?? [...DEFAULT_PLACEMENTS];
}

export function isDefaultPlace(id: string): boolean {
  return DEFAULT_PLACEMENTS.some((p) => p.id === id);
}

export function loadPlaces(): Promise<void> {
  if (!_loadPromise) {
    _loadPromise = (async () => {
      try {
        const raw = await AsyncStorage.getItem(PLACES_KEY);
        // Edits made while the read was in flight win over the stale data.
        if (!_places && raw) _places = JSON.parse(raw) as Place[];
      } catch {
        // keep in-memory edits — a failed read must not wipe them
      }
      setPlaceRegistry(getPlaces());
      notify();
    })();
  }
  return _loadPromise;
}

/** True when another place already carries this name — or the name would
 *  collide with another place's ID, which item placements match against. */
export function placeNameTaken(name: string, excludeId?: string): boolean {
  const key = name.trim().toLowerCase();
  return getPlaces().some(
    (p) =>
      p.id !== excludeId &&
      (p.name.toLowerCase() === key || p.id.toLowerCase() === key),
  );
}

function persist(): void {
  setPlaceRegistry(getPlaces());
  void AsyncStorage.setItem(PLACES_KEY, JSON.stringify(getPlaces()));
  notify();
}

function newPlaceId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `place-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
}

/**
 * Add a place (no id), or rename/re-icon an existing one. A rename rewrites the
 * placement text on matching items (old id or old name) so every client —
 * including the PWA, which never sees this list — shows the new name.
 * Returns { ok: false } on an empty or conflicting name (checked AFTER the
 * initial read lands — the caller can't pre-check a list it hasn't loaded);
 * otherwise { ok: true, touchedItems } so the caller can push on a rename.
 */
export async function savePlace(input: {
  id?: string;
  name: string;
  emoji: string;
}): Promise<{ ok: true; touchedItems: boolean } | { ok: false }> {
  // Wait for the initial read — editing defaults and persisting them over a
  // still-unread stored list would silently erase saved places.
  await loadPlaces();
  const name = input.name.trim();
  if (!name || placeNameTaken(name, input.id)) return { ok: false };
  const emoji = input.emoji.trim() || DEFAULT_EMOJI;
  const places = [...getPlaces()];
  const idx = input.id ? places.findIndex((p) => p.id === input.id) : -1;

  let touchedItems = false;
  if (idx >= 0) {
    const prev = places[idx]!;
    places[idx] = { ...prev, name, emoji };
    _places = places;
    if (prev.name !== name) {
      const prevKey = prev.name.toLowerCase();
      for (const c of getItems()) {
        // Case-insensitive name match — adopted free-text placements
        // ("cellar" → place "Cellar") must stay associated through a rename.
        if (
          c.placement === prev.id ||
          c.placement?.toLowerCase() === prevKey
        ) {
          updateItem(touchItem({ ...c, placement: name }));
          touchedItems = true;
        }
      }
    }
  } else {
    places.push({ id: newPlaceId(), name, emoji });
    _places = places;
  }
  persist();
  return { ok: true, touchedItems };
}

/** Custom places only — defaults are referenced by id in CSV import / produce catalog. */
export async function deletePlace(id: string): Promise<void> {
  await loadPlaces();
  if (isDefaultPlace(id)) return;
  _places = getPlaces().filter((p) => p.id !== id);
  persist();
}
