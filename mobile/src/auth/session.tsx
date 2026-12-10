import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  authMagicSend,
  authMagicVerify,
  authMe,
  deleteAccount as apiDeleteAccount,
  setToken,
} from '../api/client';
import type { Session } from '../items/types';
import { clearAccountStorage, loadFromStorage, selectStorageNamespace } from '../items/store';
import { syncOnOpen } from '../items/sync';

const SESSION_KEY = 'foodie_session_v3';
const GUEST_MODE_KEY = 'foodie_guest_mode_v1';

interface AuthContextValue {
  session: Session | null;
  ready: boolean;
  guestMode: boolean;
  sendMagicLink: (
    email: string,
  ) => Promise<{ ok: boolean; error?: string; code?: string; deepLink?: string }>;
  verifyMagicToken: (token: string, email?: string) => Promise<{ ok: boolean; error?: string }>;
  deleteAccount: () => Promise<{ ok: boolean; error?: string; warning?: string }>;
  signOut: () => Promise<void>;
  continueOffline: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// expo-secure-store's web module is an empty stub — every call throws.
// Session tokens go through AsyncStorage (localStorage) on web instead.
const sessionStore = {
  getItem: (key: string): Promise<string | null> =>
    Platform.OS === 'web' ? AsyncStorage.getItem(key) : SecureStore.getItemAsync(key),
  setItem: (key: string, value: string): Promise<void> =>
    Platform.OS === 'web' ? AsyncStorage.setItem(key, value) : SecureStore.setItemAsync(key, value),
  deleteItem: (key: string): Promise<void> =>
    Platform.OS === 'web' ? AsyncStorage.removeItem(key) : SecureStore.deleteItemAsync(key),
};

async function readSession(): Promise<Session | null> {
  try {
    const raw = await sessionStore.getItem(SESSION_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Session;
  } catch {
    return null;
  }
}

let sessionWriteQueue: Promise<void> = Promise.resolve();

async function writeSession(session: Session | null): Promise<void> {
  const write = sessionWriteQueue.then(async () => {
    if (!session) {
      await sessionStore.deleteItem(SESSION_KEY);
      return;
    }
    await sessionStore.setItem(SESSION_KEY, JSON.stringify(session));
  });
  sessionWriteQueue = write.catch(() => {});
  return write;
}

function isAuthFailure(status?: number): boolean {
  return status === 401 || status === 403;
}

function isRetryableServerError(status?: number): boolean {
  return typeof status === 'number' && status >= 500 && status <= 599;
}

async function useAnonymousInventory(): Promise<void> {
  await selectStorageNamespace({ kind: 'anonymous' });
  await loadFromStorage();
}

async function useAccountInventory(userId: string): Promise<void> {
  await selectStorageNamespace({ kind: 'account', userId });
  await loadFromStorage();
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [guestMode, setGuestMode] = useState(false);
  const [ready, setReady] = useState(false);
  const authGen = useRef(0);
  const sessionRef = useRef<Session | null>(session);
  sessionRef.current = session;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [stored, storedGuestMode] = await Promise.all([
        readSession(),
        AsyncStorage.getItem(GUEST_MODE_KEY).catch(() => null),
      ]);
      if (cancelled) return;
      setGuestMode(storedGuestMode === '1');

      if (stored?.token && stored.userId) {
        // Restore the saved account namespace before any sync attempt.
        await useAccountInventory(stored.userId);
        if (cancelled) return;
        setToken(stored.token);
        const me = await authMe();
        if (cancelled) return;

        if (me.status === 0 || isRetryableServerError(me.status)) {
          // Unreachable API or transient 5xx — keep token + account inventory.
          setSession(stored);
        } else if (isAuthFailure(me.status) || (!me.id && me.error)) {
          setToken(null);
          await writeSession(null);
          setSession(null);
          await useAnonymousInventory();
        } else if (me.id) {
          setSession(stored);
          void syncOnOpen();
        } else {
          // Unexpected error shape — keep session like retryable failures.
          setSession(stored);
        }
      } else {
        await useAnonymousInventory();
      }
      if (!cancelled) setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const sendMagicLink = useCallback(async (email: string) => {
    const res = await authMagicSend(email.trim().toLowerCase());
    if (res.error || res.ok === false) {
      return { ok: false, error: res.error ?? 'Could not send magic link' };
    }
    return {
      ok: true as const,
      code: typeof res.code === 'string' ? res.code : undefined,
      deepLink: typeof res.deepLink === 'string' ? res.deepLink : undefined,
    };
  }, []);

  const verifyMagicToken = useCallback(async (token: string, email?: string) => {
    const gen = authGen.current;
    const res = await authMagicVerify(token, email);
    if (res.error || !res.token || !res.userId) {
      return { ok: false, error: res.error ?? 'Invalid or expired link' };
    }
    const next: Session = {
      token: res.token,
      userId: res.userId,
      username: res.username,
    };

    if (gen !== authGen.current) return { ok: false, error: 'Sign-in cancelled' };

    await writeSession(next);
    if (gen !== authGen.current) return { ok: false, error: 'Sign-in cancelled' };
    setToken(next.token);
    // Switch to the verified account namespace before sync — leave anon untouched.
    await useAccountInventory(next.userId);
    if (gen !== authGen.current) return { ok: false, error: 'Sign-in cancelled' };

    setGuestMode(false);
    void AsyncStorage.removeItem(GUEST_MODE_KEY).catch(() => {});
    setSession(next);
    void syncOnOpen();
    return { ok: true };
  }, []);

  const signOut = useCallback(async () => {
    authGen.current += 1;
    setToken(null);
    let failure: unknown;
    try {
      await writeSession(null);
    } catch (err) {
      failure = err;
    }
    setSession(null);
    try {
      await useAnonymousInventory();
    } catch (err) {
      failure ??= err;
    }
    if (failure) throw failure;
  }, []);

  const deleteAccount = useCallback(async () => {
    const current = session;
    if (!current) return { ok: false, error: 'Not signed in' };

    let res = await apiDeleteAccount(current.token);
    for (let attempt = 0; res.deletionPending && attempt < 20; attempt++) {
      // Scan cursors are KV keys; spacing retries avoids the same-key write limit.
      await new Promise((resolve) => setTimeout(resolve, 1100));
      res = await apiDeleteAccount(current.token);
    }
    if (res.error) return { ok: false, error: res.error };

    const warnings: string[] = [];
    const active = sessionRef.current;
    const stillActive =
      active?.userId === current.userId && active?.token === current.token;
    if (stillActive) {
      try {
        await signOut();
      } catch {
        warnings.push('sign-out cleanup failed on this device');
      }
    }
    try {
      await clearAccountStorage(current.userId);
    } catch {
      warnings.push('the local account cache could not be cleared');
    }
    const warning = warnings.length
      ? `Account deleted, but ${warnings.join(' and ')}.`
      : undefined;
    return { ok: true, ...(warning ? { warning } : {}) };
  }, [session, signOut]);

  const continueOffline = useCallback(() => {
    authGen.current += 1;
    setSession(null);
    setGuestMode(true);
    setToken(null);
    void writeSession(null)
      .then(() => AsyncStorage.setItem(GUEST_MODE_KEY, '1'))
      .catch(() => {});
    void useAnonymousInventory();
  }, []);

  const value = useMemo(
    () => ({
      session,
      ready,
      guestMode,
      sendMagicLink,
      verifyMagicToken,
      deleteAccount,
      signOut,
      continueOffline,
    }),
    [session, ready, guestMode, sendMagicLink, verifyMagicToken, deleteAccount, signOut, continueOffline],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useSession(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useSession must be used within SessionProvider');
  return ctx;
}
