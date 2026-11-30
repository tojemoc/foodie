export interface Item {
  id:        string;
  name:      string;
  number:    string;
  format:    string;
  category:  string;
  notes:     string;
  productName?: string;
  brand?:       string;
  expiryDate?:  string; // YYYY-MM-DD
  placement?:   string;
  quantity?: number;
  unit?: string;
  /** Pack size kept for dedupe when an explicit quantity replaced it ("2x oatly 1l"). */
  packSize?: string;
  color:     string;
  emoji:     string;
  createdAt: string;
  updatedAt: string;
}

/** @deprecated Use Item — Cardex-era alias. */
export type Card = Item;

/** Records a deleted item so other devices know not to resurrect it. */
export interface Tombstone {
  id:        string; // item id
  deletedAt: string; // ISO timestamp
  /** Deleted item snapshot — lets Trash screens restore within the tombstone's 30-day life. */
  item?:     Item;
  /** Snapshot was restored under a new item id; the tombstone stays so the old id stays dead. */
  restoredAt?: string;
  /** "Delete forever" — snapshot stripped; outranks snapshot copies on merge. */
  purged?:   boolean;
}

export interface Session {
  token:    string;
  userId:   string;
  username: string;
}

export interface AuthResponse {
  token:    string;
  userId:   string;
  username: string;
  error?:   string;
}

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'error';
