/** Inventory item — mirrors Worker `/items` schema (+ native extensions). */
export interface Item {
  id: string;
  name: string;
  number: string;
  format: string;
  category: string;
  notes: string;
  productName?: string;
  brand?: string;
  expiryDate?: string; // YYYY-MM-DD
  placement?: string;
  color: string;
  emoji: string;
  createdAt: string;
  updatedAt: string;
  quantity?: number;
  unit?: string;
  /** Pack size kept for dedupe when an explicit quantity replaced it ("2x oatly 1l"). */
  packSize?: string;
  imageUri?: string;
  source?: 'barcode' | 'produce' | 'manual';
  lookupSource?: string;
}

/** @deprecated Use Item */
export type Card = Item;

export interface Tombstone {
  id: string;
  deletedAt: string;
  /** Deleted item snapshot — powers the Trash screen for the tombstone's 30-day life. */
  item?: Item;
  /** Snapshot was restored (under a new item id); the tombstone stays so the old id stays dead. */
  restoredAt?: string;
  /** "Delete forever" — snapshot stripped; outranks snapshot copies on merge. */
  purged?: boolean;
  /** Leave-without-copy suppression marker; obsolete after a copy-back restores that item. */
  householdLeave?: boolean;
  /** Household whose leave transition created the suppression marker. */
  householdCode?: string;
  /** Newest item version suppressed by a household-leave marker. */
  itemUpdatedAt?: string;
}

export interface Session {
  token: string;
  userId: string;
  username: string;
}

export interface AuthResponse {
  token: string;
  userId: string;
  username: string;
  error?: string;
}

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'error' | 'offline';

export type ExpiryStatus = 'fresh' | 'expiring-soon' | 'expired' | 'unknown';

function parseIsoLocalMidnight(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const dt = new Date(year, month, day);
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getFullYear() !== year ||
    dt.getMonth() !== month ||
    dt.getDate() !== day
  ) {
    return null;
  }
  return dt;
}

/** Whole-day offset from local calendar "today" to expiry (DST-safe). */
export function daysUntilExpiry(expiryDate?: string, ref: Date = new Date()): number | null {
  if (!expiryDate) return null;
  const exp = parseIsoLocalMidnight(expiryDate);
  if (!exp) return null;
  const today = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
  const expDay = new Date(exp.getFullYear(), exp.getMonth(), exp.getDate());
  return Math.round((expDay.getTime() - today.getTime()) / 86_400_000);
}

/** "2026-11-28" → "28.11.2026" — the display format everywhere in the app. */
export function formatEuDate(iso?: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  return m ? `${m[3]}.${m[2]}.${m[1]}` : (iso ?? '');
}

/**
 * Accept "DD.MM.YYYY" (also D.M.YYYY) or ISO "YYYY-MM-DD" → ISO string,
 * or null when it isn't a real calendar date.
 */
export function parseDateInput(raw: string): string | null {
  const t = raw.trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  const eu = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(t);
  const parts = iso
    ? { y: iso[1]!, m: iso[2]!, d: iso[3]! }
    : eu
      ? { y: eu[3]!, m: eu[2]!, d: eu[1]! }
      : null;
  if (!parts) return null;
  const norm = `${parts.y}-${parts.m.padStart(2, '0')}-${parts.d.padStart(2, '0')}`;
  return parseIsoLocalMidnight(norm) ? norm : null;
}

export function getExpiryStatus(expiryDate?: string, warnDays = 3): ExpiryStatus {
  const diffDays = daysUntilExpiry(expiryDate);
  if (diffDays === null) return 'unknown';
  if (diffDays < 0) return 'expired';
  if (diffDays <= warnDays) return 'expiring-soon';
  return 'fresh';
}

export const DEFAULT_PLACEMENTS = [
  { id: 'fridge', name: 'Fridge', emoji: '🧊', color: '#3B82F6' },
  { id: 'freezer', name: 'Freezer', emoji: '❄️', color: '#0EA5E9' },
  { id: 'pantry', name: 'Pantry', emoji: '🗄️', color: '#A16207' },
  { id: 'counter', name: 'Counter', emoji: '🍎', color: '#16A34A' },
] as const;

export interface Place {
  id: string;
  name: string;
  emoji: string;
  color?: string;
}

/** Runtime place list — defaults until src/items/places.ts loads/edits it. */
let _placeRegistry: readonly Place[] = DEFAULT_PLACEMENTS;

export function setPlaceRegistry(places: readonly Place[]): void {
  _placeRegistry = places;
}

/**
 * Display name for a stored placement. Items may hold a default id ("pantry"),
 * a place name ("Pantry"), or any free text from the PWA / custom input
 * ("Cupboard", "Fruit bowl"). Missing placement → "Unplaced".
 */
export function placementLabel(placement?: string): string {
  if (!placement) return 'Unplaced';
  const def = _placeRegistry.find(
    (p) => p.id === placement || p.name === placement,
  );
  const label = def?.name ?? placement;
  return label.charAt(0).toUpperCase() + label.slice(1);
}
