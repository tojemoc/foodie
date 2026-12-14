// ── KV value shapes ───────────────────────────────────────────────────────────

export interface User {
  id:        string;
  username:  string;
  email:     string;
  createdAt: string;
  /** Join code of the shared household inventory this user currently sees. */
  household?: string;
  /** Unique generation for the current household membership. */
  householdGeneration?: string;
  /** Household code → successful copy-back metadata; legacy values are bare timestamps. */
  householdCopybacks?: Record<string, string | {
    at: string;
    itemIds: string[];
    itemAts?: Record<string, string>;
  }>;
}

/** Shared inventory group (`household:{code}`) — members read/write one items list.
 *  Membership itself lives in `hhmember:{code}:{userId}` keys (atomic join/leave). */
export interface Household {
  code:      string;
  createdBy: string;
  createdAt: string;
}

/** Per-user notification / digest preferences (`prefs:{userId}`). */
export interface UserPrefs {
  /** Opt-in to the morning email digest (expires within the next week). */
  emailDigest: boolean;
  /** IANA timezone for 8:00 local delivery (default Europe/Bratislava). */
  timezone: string;
  updatedAt: string;
}

/** Per-channel digest delivery markers (`digeststamp:{userId}`) — not user-editable prefs. */
export interface DigestDeliveryStamp {
  /** Local YYYY-MM-DD of last successful email digest. */
  email?: string;
  /**
   * Legacy whole-channel push stamp (pre per-subscription tracking).
   * Treated as “all current subs delivered for that local date”.
   */
  push?: string;
  /** endpoint hash → local YYYY-MM-DD of last successful push to that subscription. */
  pushByEndpoint?: Record<string, string>;
  /** Local YYYY-MM-DD when inventory had nothing expiring (skip re-scan). */
  empty?: string;
}

export interface Credential {
  userId:        string;
  publicKeyCose: string; // base64url
  counter:       number;
  transports:    string[];
}

export interface ChallengeData {
  userId?: string;
  email?:  string;
  type:    'register' | 'login';
}

export interface MagicLinkData {
  userId:  string;
  email:   string;
  expires: number;
  /** Long URL / deep-link token (base64url). */
  token:   string;
  /** Six-digit passcode for manual app sign-in handoff. */
  code:    string;
}

// ── Item shape (shared with clients) ─────────────────────────────────────────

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

/** @deprecated Use Item — kept as an alias during the Cardex → Foodie rename. */
export type Card = Item;

/** Records a deleted item so other devices know not to resurrect it. */
export interface Tombstone {
  id:        string;
  deletedAt: string;
  /** Deleted item snapshot — powers client Trash screens (optional; old clients omit it). */
  item?:     Item;
  /** Snapshot was restored under a new item id; the tombstone stays so the old id stays dead. */
  restoredAt?: string;
  /** "Delete forever" — snapshot stripped; outranks snapshot copies on merge. */
  purged?:   boolean;
  /** Leave-without-copy suppression marker; obsolete after a copy-back restores that item. */
  householdLeave?: boolean;
  /** Household whose leave transition created the suppression marker. */
  householdCode?: string;
  /** Newest item version suppressed by a household-leave marker. */
  itemUpdatedAt?: string;
}

// ── Worker env bindings ───────────────────────────────────────────────────────

export interface Env {
  FOODIE_KV:           KVNamespace;
  /** Per-credential gate for atomic single-use magic-link / passcode consume. */
  MAGIC_LINK_GATE:     DurableObjectNamespace;
  JWT_SECRET:          string;
  BREVO_API_KEY?:      string;
  /** When "1"/"true", all API requests and scheduled digests pause during the storage cutover. */
  MAINTENANCE_MODE?:   string;
  /** When "0"/"false", scheduled expiry digest delivery is disabled for this environment. */
  DIGEST_ENABLED?:     string;
  /** When "1"/"true", missing BREVO_API_KEY may echo magic token/code for local testing. */
  MAGIC_DEV_ECHO?:     string;
  /** base64url uncompressed P-256 public key (safe to expose to clients). */
  VAPID_PUBLIC_KEY?:   string;
  /** base64url raw 32-byte P-256 private key (secret). */
  VAPID_PRIVATE_KEY?:  string;
  FRONTEND_ORIGIN:     string;
  FRONTEND_RP_ID:      string;
  EMAIL_FROM:          string;
  EMAIL_FROM_NAME:     string;
}

// ── API response shapes ───────────────────────────────────────────────────────

export interface AuthResponse {
  token:    string;
  userId:   string;
  username: string;
}

export interface ApiError {
  error:   string;
  detail?: string;
}
