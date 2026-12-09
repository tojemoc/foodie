import { isAppStoreBuild } from '../distribution';

export const UPDATE_FEED_URL = 'https://tojemoc.github.io/foodie/downloads.json';
export const UPDATE_FALLBACK_URL = 'https://tojemoc.github.io/foodie/';

function parseVersion(v: string): number[] | null {
  const parts = v.split('.');
  if (!parts.every((p) => /^\d+$/.test(p))) return null;
  return parts.map(Number);
}

/** True when remote major.minor.patch is strictly greater than local. */
export function isNewerVersion(remote: string, local: string): boolean {
  const a = parseVersion(remote);
  const b = parseVersion(local);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

export interface UpdateInfo {
  version: string;
  url: string;
}

/** Resolves null on offline, bad payload, or no newer release. */
export async function checkForUpdate(currentVersion: string): Promise<UpdateInfo | null> {
  if (isAppStoreBuild) return null;
  try {
    const res = await fetch(UPDATE_FEED_URL);
    const data: unknown = await res.json();
    if (typeof data !== 'object' || data === null) return null;
    const { version, pagesUrl } = data as Record<string, unknown>;
    if (typeof version !== 'string' || !isNewerVersion(version, currentVersion)) {
      return null;
    }
    return {
      version,
      url: typeof pagesUrl === 'string' && isHttpUrl(pagesUrl)
        ? pagesUrl
        : UPDATE_FALLBACK_URL,
    };
  } catch {
    // Offline or unpublished feed — update nags must never break the app.
    return null;
  }
}
