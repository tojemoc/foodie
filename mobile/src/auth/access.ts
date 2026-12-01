export interface AuthGateState {
  signedIn: boolean;
  guestMode: boolean;
  hasAuthCredential: boolean;
}

export function shouldRedirectToAuth(state: AuthGateState): boolean {
  return !state.signedIn && !state.guestMode && !state.hasAuthCredential;
}

export function hasAuthCredentialForPath(
  pathname: string,
  params: Record<string, unknown>,
): boolean {
  if (pathname !== '/') return false;
  return ['magic', 'token', 't'].some((key) => {
    const value = params[key];
    return typeof value === 'string' && value.trim().length > 0;
  });
}
