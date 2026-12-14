export type NativeMobilePlatform = 'android' | 'ios';

/** Link that asks the OS/browser to hand an auth credential to the installed native app. */
export function nativeAppAuthUrl(
  credential: string,
  platform: NativeMobilePlatform,
  fallbackUrl?: string,
): string {
  const path = `auth/verify?token=${encodeURIComponent(credential)}`;
  if (platform === 'ios') return `foodie://${path}`;

  const fallback = fallbackUrl
    ? `S.browser_fallback_url=${encodeURIComponent(fallbackUrl)};`
    : '';
  return `intent://${path}#Intent;action=android.intent.action.VIEW;scheme=foodie;package=sk.tjm.foodie;${fallback}end`;
}
