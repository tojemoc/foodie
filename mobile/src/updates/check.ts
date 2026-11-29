export const UPDATE_FEED_URL = 'https://tojemoc.github.io/foodie/downloads.json';
export const UPDATE_FALLBACK_URL = 'https://tojemoc.github.io/foodie/';

/** True when remote major.minor.patch is strictly greater than local. */
export function isNewerVersion(remote: string, local: string): boolean {
  const a = remote.split('.').map(Number);
  const b = local.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

export interface UpdateInfo {
  version: string;
  url: string;
}

/** Resolves null on offline, bad payload, or no newer release. */
export async function checkForUpdate(currentVersion: string): Promise<UpdateInfo | null> {
  try {
    const res = await fetch(UPDATE_FEED_URL);
    const data = await res.json();
    if (typeof data?.version === 'string' && isNewerVersion(data.version, currentVersion)) {
      return {
        version: data.version,
        url: typeof data.pagesUrl === 'string' ? data.pagesUrl : UPDATE_FALLBACK_URL,
      };
    }
  } catch {
    // Offline or unpublished feed — update nags must never break the app.
  }
  return null;
}
