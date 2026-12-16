import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Linking from 'expo-linking';
import { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import Head from 'expo-router/head';
import { Button } from '../../src/components/Button';
import { useSession } from '../../src/auth/session';
import { credentialFromAuthUrl, normalizeMagicCredential } from '../../src/auth/magicCredential';
import { nativeAppAuthUrl, type NativeMobilePlatform } from '../../src/auth/nativeAppLink';
import { colors, spacing } from '../../src/theme/colors';

const LAST_EMAIL_KEY = 'foodie_last_magic_email';

function webNativePlatform(): NativeMobilePlatform | null {
  if (typeof navigator === 'undefined') return null;
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return 'android';
  if (/iphone|ipad|ipod/i.test(ua)) return 'ios';
  return null;
}

export default function VerifyScreen() {
  const { verifyMagicToken } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{
    token?: string;
    magic?: string;
    t?: string;
    email?: string;
    fallback?: string;
  }>();
  const paramCredential = [params.token, params.magic, params.t]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .find(Boolean) ?? '';
  const [token, setToken] = useState(paramCredential);
  const [email, setEmail] = useState(typeof params.email === 'string' ? params.email : '');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const verifyingRef = useRef(false);
  const autoTriedRef = useRef<string | null>(null);
  const appHandoffTriedRef = useRef<string | null>(null);
  const isWeb = Platform.OS === 'web';
  const nativePlatform = isWeb ? webNativePlatform() : null;

  function webHandoffUrl(credential: string): string {
    if (!nativePlatform || typeof window === 'undefined') return '';
    const fallbackUrl = new URL(window.location.href);
    fallbackUrl.searchParams.set('fallback', '1');
    return nativeAppAuthUrl(
      credential,
      nativePlatform,
      nativePlatform === 'android' ? fallbackUrl.toString() : undefined,
    );
  }

  function openNativeApp(credential: string) {
    const url = webHandoffUrl(credential);
    if (url && typeof window !== 'undefined') window.location.assign(url);
  }

  useEffect(() => {
    void AsyncStorage.getItem(LAST_EMAIL_KEY).then((stored) => {
      if (stored && !email) setEmail(stored);
    });
    void Linking.getInitialURL().then((url) => {
      const t = credentialFromAuthUrl(url);
      if (t) setToken(t);
    });
    const sub = Linking.addEventListener('url', ({ url }) => {
      const t = credentialFromAuthUrl(url);
      if (t) setToken(t);
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function onVerify(value = token) {
    const credential = normalizeMagicCredential(value);
    if (!credential || verifyingRef.current) return;
    const needsEmail = /^\d{6}$/.test(credential);
    if (needsEmail && !email.trim().includes('@')) {
      setError('Enter the email you used to request the passcode');
      return;
    }
    verifyingRef.current = true;
    setLoading(true);
    setError('');
    try {
      if (credential !== value.trim()) setToken(credential);
      if (email.trim()) {
        try {
          await AsyncStorage.setItem(LAST_EMAIL_KEY, email.trim().toLowerCase());
        } catch {
          // Continue verification even if email cache write fails.
        }
      }
      const res = await verifyMagicToken(credential, needsEmail ? email.trim() : undefined);
      if (!res.ok) {
        setError(res.error ?? 'Verification failed');
        return;
      }
      router.dismissAll();
      router.replace('/');
    } finally {
      verifyingRef.current = false;
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!isWeb || !paramCredential || params.fallback || !nativePlatform) return;
    if (appHandoffTriedRef.current === paramCredential) return;
    appHandoffTriedRef.current = paramCredential;
    const timer = window.setTimeout(() => openNativeApp(paramCredential), 100);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramCredential, params.fallback, isWeb, nativePlatform]);

  useEffect(() => {
    if (isWeb || !paramCredential) return;
    if (autoTriedRef.current === paramCredential) return;
    // Auto-verify deep-link tokens only (passcodes need an email confirmation).
    if (/^\d{6}$/.test(paramCredential)) return;
    autoTriedRef.current = paramCredential;
    void onVerify(paramCredential);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramCredential, isWeb]);

  return (
    <View style={styles.screen}>
      {isWeb && <Head><title>Verify link</title></Head>}
      <Text style={styles.lead}>
        Open Foodie on this device, or paste the 6-digit passcode from the email with the
        same email address.
      </Text>
      {isWeb && nativePlatform && !!paramCredential && (
        <Button title="Open Foodie" onPress={() => openNativeApp(paramCredential)} />
      )}
      {isWeb && !!paramCredential && !/^\d{6}$/.test(paramCredential) && (
        <Button
          title="Continue in this browser"
          onPress={() => void onVerify()}
          loading={loading}
        />
      )}
      <TextInput
        style={styles.input}
        value={email}
        onChangeText={setEmail}
        placeholder="Email (required for passcode)"
        placeholderTextColor={colors.textMuted}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        autoComplete="email"
      />
      <TextInput
        style={styles.input}
        value={token}
        onChangeText={setToken}
        placeholder="Passcode or magic-link token"
        placeholderTextColor={colors.textMuted}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="default"
      />
      {!!error && <Text style={styles.error}>{error}</Text>}
      <Button title="Verify" onPress={() => void onVerify()} loading={loading} disabled={!token.trim()} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg, padding: spacing.lg, gap: spacing.sm },
  lead: { color: colors.textMuted, lineHeight: 22, marginBottom: spacing.md },
  input: {
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    color: colors.text,
    paddingHorizontal: spacing.md,
    paddingVertical: 14,
  },
  error: { color: colors.danger },
});
