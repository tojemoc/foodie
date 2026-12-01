export interface AuthGateState {
  signedIn: boolean;
  guestMode: boolean;
  hasAuthCredential: boolean;
}

export function shouldRedirectToAuth(state: AuthGateState): boolean {
  return !state.signedIn && !state.guestMode && !state.hasAuthCredential;
}
