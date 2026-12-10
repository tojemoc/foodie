import AsyncStorage from '@react-native-async-storage/async-storage';
import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Button } from '../../src/components/Button';
import { useSession } from '../../src/auth/session';
import { normalizeMagicCredential } from '../../src/auth/magicCredential';
import { colors, spacing } from '../../src/theme/colors';

const LAST_EMAIL_KEY = 'foodie_last_magic_email';

export default function AuthScreen() {
  const { sendMagicLink, verifyMagicToken, continueOffline } = useSession();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [sentEmail, setSentEmail] = useState('');
  const [code, setCode] = useState('');
  const [devCode, setDevCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const normalizedEmail = email.trim().toLowerCase();

  async function onSend() {
    if (loading) return;
    setLoading(true);
    setError('');
    setDevCode('');
    const submittedEmail = normalizedEmail;
    try {
      const res = await sendMagicLink(submittedEmail);
      if (!res.ok) {
        setError(res.error ?? 'Could not send magic link');
        return;
      }
      try {
        await AsyncStorage.setItem(LAST_EMAIL_KEY, submittedEmail);
      } catch {
        // Still show send confirmation — email was already delivered.
      }
      setCode(res.code ?? '');
      setDevCode(res.code ?? '');
      setSentEmail(submittedEmail);
      setSent(true);
    } catch {
      setError('Could not send magic link');
    } finally {
      setLoading(false);
    }
  }

  async function onVerify() {
    const credential = normalizeMagicCredential(code);
    if (!credential || loading) return;
    setLoading(true);
    setError('');
    try {
      const res = await verifyMagicToken(credential, sentEmail);
      if (!res.ok) {
        setError(res.error ?? 'Verification failed');
        return;
      }
      router.replace('/');
    } catch {
      setError('Verification failed');
    } finally {
      setLoading(false);
    }
  }

  function resetEmail() {
    setSent(false);
    setSentEmail('');
    setCode('');
    setDevCode('');
    setError('');
  }

  return (
    <View style={styles.screen}>
      <Text style={styles.title}>Foodie</Text>
      {!sent ? (
        <>
          <Text style={styles.lead}>
            Sign in with a magic link to sync your inventory, or use guest mode
            with data stored only on this device.
          </Text>
          <TextInput
            style={styles.input}
            autoCapitalize="none"
            keyboardType="email-address"
            autoComplete="email"
            placeholder="you@example.com"
            placeholderTextColor={colors.textMuted}
            value={email}
            onChangeText={setEmail}
            onSubmitEditing={() => void onSend()}
          />
          {!!error && <Text style={styles.error}>{error}</Text>}
          <Button
            title="Email magic link"
            onPress={() => void onSend()}
            loading={loading}
            disabled={!normalizedEmail.includes('@')}
          />
          <Button
            title="Continue as guest (local only)"
            variant="ghost"
            onPress={() => {
              continueOffline();
              router.replace('/');
            }}
          />
          <Button
            title="Already have a passcode?"
            variant="ghost"
            onPress={() => router.push('/auth/verify')}
          />
          <Button
            title="Privacy policy"
            variant="ghost"
            onPress={() => router.push('/privacy')}
          />
        </>
      ) : (
        <>
          <Text style={styles.lead}>
            Sign-in link sent to {sentEmail}. Open it on this device to
            continue automatically. If needed, enter the 6-digit passcode from
            the email instead.
          </Text>
          {!!devCode && (
            <Text style={styles.ok}>Dev / no-email mode — passcode {devCode} is filled in.</Text>
          )}
          <TextInput
            style={styles.input}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="number-pad"
            placeholder="6-digit passcode"
            placeholderTextColor={colors.textMuted}
            value={code}
            onChangeText={setCode}
            onSubmitEditing={() => void onVerify()}
          />
          {!!error && <Text style={styles.error}>{error}</Text>}
          <Button
            title="Sign in"
            onPress={() => void onVerify()}
            loading={loading}
            disabled={!code.trim()}
          />
          <Button title="Use a different email" variant="ghost" onPress={resetEmail} disabled={loading} />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg, padding: spacing.lg, gap: spacing.sm },
  title: { color: colors.accent, fontSize: 36, fontWeight: '900', marginBottom: spacing.sm },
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
  ok: { color: colors.fresh, lineHeight: 22 },
});
