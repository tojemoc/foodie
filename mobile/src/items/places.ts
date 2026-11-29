import AsyncStorage from '@react-native-async-storage/async-storage';
import { getItems, touchItem, updateItem } from './store';
import { DEFAULT_PLACEMENTS, setPlaceRegistry, type Place } from './types';

const PLACES_KEY = 'foodie_v3_places';
const DEFAULT_EMOJI = '📍';

// shortcut: places are per-device (AsyncStorage), not synced — sync via the
// Worker once places need to roam across devices.
let _places: Place[] | null = null;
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

export async function loadPlaces(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(PLACES_KEY);
    _places = raw ? (JSON.parse(raw) as Place[]) : null;
  } catch {
    _places = null;
  }
  setPlaceRegistry(getPlaces());
  notify();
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
 * Returns true when items were rewritten and the caller should push.
 */
export function savePlace(input: { id?: string; name: string; emoji: string }): boolean {
  const name = input.name.trim();
  if (!name) return false;
  const emoji = input.emoji.trim() || DEFAULT_EMOJI;
  const places = [...getPlaces()];
  const idx = input.id ? places.findIndex((p) => p.id === input.id) : -1;

  let touchedItems = false;
  if (idx >= 0) {
    const prev = places[idx]!;
    places[idx] = { ...prev, name, emoji };
    _places = places;
    if (prev.name !== name) {
      for (const c of getItems()) {
        if (c.placement === prev.id || c.placement === prev.name) {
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
  return touchedItems;
}

/** Custom places only — defaults are referenced by id in CSV import / produce catalog. */
export function deletePlace(id: string): void {
  if (isDefaultPlace(id)) return;
  _places = getPlaces().filter((p) => p.id !== id);
  persist();
}
