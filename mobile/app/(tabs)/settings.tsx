import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Linking, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Button, SectionTitle } from '../../src/components/Button';
import { SyncBadge } from '../../src/components/SyncBadge';
import { useSession } from '../../src/auth/session';
import {
  API_BASE,
  createHousehold,
  deleteHousehold,
  fetchHousehold,
  fetchPrefs,
  getToken,
  joinHousehold,
  leaveHousehold,
  updatePrefs,
  type HouseholdInfo,
  type PendingHouseholdDelete,
  type PendingHouseholdLeave,
} from '../../src/api/client';
import { syncOnOpen, pushToRemote } from '../../src/items/sync';
import {
  addItem,
  clearAccountStorage,
  getItems,
  getStorageEditRevision,
  invalidateInventorySync,
  makeItem,
  setItems,
  setTombstones,
} from '../../src/items/store';
import {
  csvImportDedupeKey,
  csvImportStoredItemKey,
  parseInventoryCsv,
} from '../../src/items/csvImport';
import { DEFAULT_PLACEMENTS, type Session } from '../../src/items/types';
import {
  isDailyExpiryDigestScheduled,
  notifyExpiringSoonNow,
  refreshDailyExpiryDigest,
  registerDailyExpiryDigest,
  unregisterDailyExpiryDigest,
} from '../../src/notifications/expiryAlerts';
import { PRODUCE_CATALOG } from '../../src/produce/catalog';
import { isAppStoreBuild } from '../../src/distribution';
import { colors, spacing } from '../../src/theme/colors';

function deviceTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Bratislava';
  } catch {
    return 'Europe/Bratislava';
  }
}

export default function SettingsScreen() {
  const { session, signOut, deleteAccount } = useSession();
  const router = useRouter();
  const count = getItems().length;
  const [pushOn, setPushOn] = useState(false);
  const [emailOn, setEmailOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [household, setHousehold] = useState<HouseholdInfo | null>(null);
  const [pendingLeave, setPendingLeave] = useState<PendingHouseholdLeave | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingHouseholdDelete | null>(null);
  const [notificationCleanupFailed, setNotificationCleanupFailed] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [leaveChooserOpen, setLeaveChooserOpen] = useState(false);
  const [deleteChooserOpen, setDeleteChooserOpen] = useState(false);
  const leaveHouseholdCode = useRef<string | null>(null);
  const deleteHouseholdCode = useRef<string | null>(null);
  /** Bumped on every household mutation and refresh — a stale in-flight
   *  /household response is dropped instead of overwriting newer state. */
  const hhGen = useRef(0);
  /** Live session identity — mutation completions check it so a result from a
   *  prior session (e.g. sign-out mid-call) can't write into the new one. */
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const refresh = useCallback(async () => {
    // Bump first so a session change (incl. sign-out) starts a new generation
    // and any still-in-flight refresh/mutation result is dropped as stale.
    const gen = ++hhGen.current;
    await refreshDailyExpiryDigest();
    const scheduled = await isDailyExpiryDigestScheduled();
    if (gen !== hhGen.current) return;
    setPushOn(scheduled);
    if (!session) {
      setEmailOn(false);
      setHousehold(null);
      setPendingLeave(null);
      setPendingDelete(null);
      return;
    }
    const prefs = await fetchPrefs();
    if (gen !== hhGen.current) return;
    if (!prefs.error) setEmailOn(!!prefs.emailDigest);
    const hh = await fetchHousehold();
    if (!hh.error && gen === hhGen.current) {
      setHousehold(hh.household ?? null);
      setPendingLeave(hh.pendingLeave ?? null);
      setPendingDelete(hh.pendingDelete ?? null);
    }
  }, [session]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function onEnablePush() {
    setBusy(true);
    setStatus('');
    try {
      const res = await registerDailyExpiryDigest();
      if (!res.ok) {
        setStatus(res.error ?? 'Could not enable notifications');
        return;
      }
      await notifyExpiringSoonNow();
      setPushOn(true);
      setStatus('Daily expiry notification set for 8:00 (local).');
    } finally {
      setBusy(false);
    }
  }

  async function onDisablePush() {
    setBusy(true);
    setStatus('');
    try {
      await unregisterDailyExpiryDigest();
      setPushOn(false);
      setStatus('Local expiry notifications turned off.');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not disable notifications');
    }
    setBusy(false);
  }

  async function onToggleEmail() {
    if (!session) {
      setStatus('Sign in to register for the daily email recap.');
      return;
    }
    setBusy(true);
    setStatus('');
    const next = !emailOn;
    const res = await updatePrefs({ emailDigest: next, timezone: deviceTimezone() });
    setBusy(false);
    if (res.error) {
      setStatus(res.error);
      return;
    }
    setEmailOn(next);
    setStatus(
      next
        ? `Email recap on — ~8:00 ${deviceTimezone()}, items expiring within 7 days.`
        : 'Email recap turned off.',
    );
  }

  async function onCreateHousehold() {
    const sess = sessionRef.current;
    setBusy(true);
    setStatus('');
    const res = await createHousehold();
    setBusy(false);
    if (sessionRef.current !== sess) return; // session changed mid-call — drop
    if (res.error || !res.household) {
      setStatus(res.error ?? 'Could not create household');
      return;
    }
    hhGen.current += 1;
    invalidateInventorySync();
    setHousehold(res.household);
    void syncOnOpen();
    setStatus(`Household created — share code ${res.household.code} so others can join.`);
  }

  async function onJoinHousehold() {
    const code = joinCode.trim().toUpperCase();
    if (!code) return;
    const sess = sessionRef.current;
    setBusy(true);
    setStatus('');
    const res = await joinHousehold(code);
    setBusy(false);
    if (sessionRef.current !== sess) return; // session changed mid-call — drop
    if (res.error) {
      setStatus(res.error);
      return;
    }
    setJoinCode('');
    hhGen.current += 1;
    invalidateInventorySync();
    await refresh();
    if (sessionRef.current !== sess) return; // recheck after the awaited refresh
    void syncOnOpen();
    setStatus(`Joined household ${code} — inventory is now shared.`);
  }

  async function leaveHouseholdNow(copy: boolean, code: string | null) {
    const sess = sessionRef.current;
    const token = getToken();
    if (!sess || !token || sessionRef.current !== sess || getToken() !== token) {
      setStatus('Sign-in changed — household leave cancelled.');
      return;
    }
    if (!code) {
      setStatus('Household changed — refresh and confirm again.');
      return;
    }
    const retryingPendingLeave = pendingLeave?.code === code;
    const effectiveCopy = retryingPendingLeave ? pendingLeave.copy : copy;
    setLeaveChooserOpen(false);
    setBusy(true);
    setStatus('');
    try {
      const synced = await syncOnOpen();
      if (sessionRef.current !== sess || getToken() !== token) {
        setStatus('Sign-in changed — household leave cancelled.');
        return;
      }
      if (!synced) {
        setStatus('Sync failed — household leave cancelled so no local changes are lost.');
        return;
      }
      const editBeforeLeave = getStorageEditRevision();
      const res = await leaveHousehold(effectiveCopy, code);
      if (sessionRef.current !== sess) return; // session changed mid-call — drop
      if (res.error) {
        setStatus(res.error);
        await refresh().catch(() => {});
        return;
      }
      hhGen.current += 1;
      invalidateInventorySync();
      setHousehold(null);
      setPendingLeave(null);
      const appliedCopy = res.copy ?? effectiveCopy;
      if (!appliedCopy && !retryingPendingLeave && getStorageEditRevision() === editBeforeLeave) {
        setItems([]);
        setTombstones([]);
        await clearAccountStorage(sess.userId).catch(() => {});
      }
      void syncOnOpen();
      setStatus(appliedCopy
        ? 'Left household — shared items were copied to your personal inventory.'
        : 'Left household — shared items were not copied.');
    } finally {
      setBusy(false);
    }
  }

  async function deleteHouseholdNow(code: string | null) {
    const sess = sessionRef.current;
    const token = getToken();
    if (!sess || !token || sessionRef.current !== sess || getToken() !== token) {
      setStatus('Sign-in changed — household deletion cancelled.');
      return;
    }
    if (!code) {
      setStatus('Household changed — refresh and confirm again.');
      return;
    }
    setDeleteChooserOpen(false);
    setLeaveChooserOpen(false);
    setBusy(true);
    setStatus('');
    try {
      const synced = await syncOnOpen();
      if (sessionRef.current !== sess || getToken() !== token) {
        setStatus('Sign-in changed — household deletion cancelled.');
        return;
      }
      if (!synced) {
        setStatus('Sync failed — household deletion cancelled so no local changes are lost.');
        return;
      }
      const deletedCurrentHousehold = household?.code === code;
      const res = await deleteHousehold(code ?? undefined);
      if (sessionRef.current !== sess) return; // session changed mid-call — drop
      if (res.error) {
        setStatus(res.error);
        await refresh().catch(() => {});
        return;
      }
      hhGen.current += 1;
      if (deletedCurrentHousehold || !household) {
        invalidateInventorySync();
        setHousehold(null);
        void syncOnOpen();
      } else {
        await refresh().catch(() => {});
      }
      setPendingDelete(null);
      setStatus(`Household ${code} deleted — every member received a personal copy of its final inventory.`);
    } finally {
      setBusy(false);
    }
  }

  async function cleanupDeletedAccountNotifications(): Promise<boolean> {
    try {
      await unregisterDailyExpiryDigest();
      setPushOn(false);
      setNotificationCleanupFailed(false);
      return true;
    } catch {
      setNotificationCleanupFailed(true);
      return false;
    }
  }

  async function deleteAccountNow(sess: Session | null, token: string | null) {
    if (!sess || !token || sessionRef.current !== sess || getToken() !== token) {
      setStatus('Sign-in changed — account deletion cancelled.');
      return;
    }
    setBusy(true);
    setStatus('');
    try {
      const res = await deleteAccount();
      if (!res.ok) {
        setStatus(res.error ?? 'Could not delete account');
        return;
      }
      const notificationsCleaned = await cleanupDeletedAccountNotifications();
      const active = sessionRef.current;
      const differentSessionActive = !!active && (
        active.userId !== sess.userId || active.token !== token
      );
      if (!differentSessionActive) {
        setHousehold(null);
        setEmailOn(false);
      }
      const warnings = [res.warning];
      if (!notificationsCleaned) {
        warnings.push('Expiry-notification cleanup failed on this device.');
      }
      setStatus(
        warnings.filter(Boolean).join(' ') ||
          (differentSessionActive
            ? 'Account deleted. The current signed-in account was left unchanged.'
            : 'Account deleted. You are now using local-only mode.'),
      );
    } finally {
      setBusy(false);
    }
  }

  function confirmDeleteAccount() {
    const sess = sessionRef.current;
    const token = getToken();
    const message = 'This permanently deletes your Foodie account, cloud inventory, preferences, and sign-in data. Items already shared with a household stay visible to remaining members. Local account data and expiry notifications on this device are removed.';
    if (Platform.OS === 'web') {
      if (window.confirm(`Delete account?\n\n${message}`)) void deleteAccountNow(sess, token);
      return;
    }
    Alert.alert(
      'Delete account?',
      message,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete permanently', style: 'destructive', onPress: () => void deleteAccountNow(sess, token) },
      ],
    );
  }

  async function onImportCsv() {
    setBusy(true);
    setStatus('');
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['text/csv', 'text/comma-separated-values', 'text/plain', '*/*'],
        copyToCacheDirectory: true,
      });
      if (picked.canceled || !picked.assets?.[0]) return;
      const asset = picked.assets[0];
      // expo-file-system has no web backend — the picked File carries the text.
      const text = Platform.OS === 'web' && asset.file
        ? await asset.file.text()
        : await FileSystem.readAsStringAsync(asset.uri);
      const { rows, skipped } = parseInventoryCsv(text);
      if (!rows.length) {
        setStatus(`No rows imported${skipped ? ` (${skipped} skipped)` : ''}.`);
        return;
      }

      const placementMeta = Object.fromEntries(
        DEFAULT_PLACEMENTS.map(p => [p.id, p]),
      );
      const existingKeys = new Set(
        getItems().map(c =>
          csvImportStoredItemKey({
            name: c.productName || c.name,
            placement: c.placement,
            expiryDate: c.expiryDate,
            quantity: c.quantity,
            unit: c.unit,
            packSize: c.packSize,
          }),
        ),
      );

      let added = 0;
      let dupes = 0;
      for (const row of rows) {
        const key = csvImportDedupeKey(row);
        if (existingKeys.has(key)) {
          dupes++;
          continue;
        }
        existingKeys.add(key);
        const meta = placementMeta[row.placement || ''] ?? {
          emoji: '🥗',
          color: '#6B7280',
        };
        addItem(
          makeItem({
            name: row.name,
            productName: row.name,
            number: '',
            format: 'MANUAL',
            category: row.placement || 'grocery',
            notes: row.notes,
            expiryDate: row.expiryDate,
            placement: row.placement,
            color: meta.color,
            emoji: meta.emoji,
            quantity: row.quantity,
            unit: row.unit,
            packSize: row.packSize,
            source: 'manual',
          }),
        );
        added++;
      }
      await pushToRemote();
      await refreshDailyExpiryDigest();
      const extra = [skipped && `${skipped} empty`, dupes && `${dupes} duplicate`]
        .filter(Boolean)
        .join(', ');
      setStatus(`Imported ${added} item(s)${extra ? ` (${extra})` : ''}.`);
      Alert.alert('Import complete', `Added ${added} items from CSV.`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <SectionTitle>Account</SectionTitle>
      {session ? (
        <>
          <View style={styles.syncRow}>
            <Text style={styles.body}>Signed in as {session.username}</Text>
            <SyncBadge />
          </View>
          <Button title="Sync now" onPress={() => void syncOnOpen()} />
          <Button
            title="Sign out"
            variant="secondary"
            onPress={() =>
              void signOut().catch(() =>
                setStatus('Signed out, but local session cleanup failed on this device.'))
            }
          />
          <Button title="Delete account" variant="danger" loading={busy} onPress={confirmDeleteAccount} />
          {notificationCleanupFailed && (
            <Button
              title="Retry notification cleanup"
              variant="secondary"
              onPress={() => void cleanupDeletedAccountNotifications()}
            />
          )}
        </>
      ) : (
        <>
          <Text style={styles.body}>
            Working offline. Sign in with a magic link to sync via the Foodie Worker.
          </Text>
          <Button title="Sign in" onPress={() => router.push('/auth')} />
          {notificationCleanupFailed && (
            <Button
              title="Retry notification cleanup"
              variant="secondary"
              onPress={() => void cleanupDeletedAccountNotifications()}
            />
          )}
        </>
      )}

      {session && (
        <>
          <SectionTitle>Household</SectionTitle>
          <Text style={styles.muted}>
            Members share one inventory. Joining moves your server items into the
            shared list; when leaving, choose whether to copy shared items back.
          </Text>
          {pendingDelete ? (
            <>
              <Text style={styles.body}>
                Deleting household {pendingDelete.code} did not finish on the server.
              </Text>
              <Button
                title="Retry household deletion"
                variant="danger"
                loading={busy}
                onPress={() => void deleteHouseholdNow(pendingDelete.code)}
              />
            </>
          ) : household ? (
            <>
              <Text style={styles.body}>
                Code {household.code} · {household.members.map((m) => m.username).join(', ')}
              </Text>
              {pendingLeave?.code === household.code ? (
                <>
                  <Text style={styles.muted}>
                    Leaving this household did not finish on the server. The saved choice was
                    {pendingLeave.copy ? ' to copy items back' : ' to leave without copying'}.
                  </Text>
                  <Button
                    title={pendingLeave.copy
                      ? 'Retry copy items and leave'
                      : 'Retry leave without copying'}
                    variant="secondary"
                    loading={busy}
                    onPress={() => void leaveHouseholdNow(pendingLeave.copy, pendingLeave.code)}
                  />
                </>
              ) : (
                <>
                  <Button
                    title="Leave household"
                    variant="secondary"
                    loading={busy}
                    onPress={() => {
                      leaveHouseholdCode.current = household.code;
                      setDeleteChooserOpen(false);
                      setLeaveChooserOpen(true);
                    }}
                  />
                  {leaveChooserOpen && (
                    <View style={styles.choiceBox}>
                      <Text style={styles.muted}>
                        Copying gives you a personal snapshot. Without copying, items stay with the
                        household; if you are the last member, they are deleted with it.
                      </Text>
                      <Button
                        title="Copy items and leave"
                        variant="secondary"
                        loading={busy}
                        onPress={() => void leaveHouseholdNow(true, leaveHouseholdCode.current)}
                      />
                      <Button
                        title="Leave without copying"
                        variant="danger"
                        loading={busy}
                        onPress={() => void leaveHouseholdNow(false, leaveHouseholdCode.current)}
                      />
                      <Button title="Cancel" variant="ghost" onPress={() => setLeaveChooserOpen(false)} />
                    </View>
                  )}
                  {session.userId === household.createdBy && (
                    <>
                      <Button
                        title="Delete household"
                        variant="danger"
                        loading={busy}
                        onPress={() => {
                          deleteHouseholdCode.current = household.code;
                          setLeaveChooserOpen(false);
                          setDeleteChooserOpen(true);
                        }}
                      />
                      {deleteChooserOpen && (
                        <View style={styles.choiceBox}>
                          <Text style={styles.muted}>
                            This ends the household for everyone. Every member receives a personal
                            copy of the final shared inventory before the household is deleted.
                          </Text>
                          <Button
                            title="Copy items to members and delete"
                            variant="danger"
                            loading={busy}
                            onPress={() => void deleteHouseholdNow(deleteHouseholdCode.current)}
                          />
                          <Button title="Cancel" variant="ghost" onPress={() => setDeleteChooserOpen(false)} />
                        </View>
                      )}
                    </>
                  )}
                </>
              )}
            </>
          ) : pendingLeave ? (
            <>
              <Text style={styles.body}>
                Leaving household {pendingLeave.code} did not finish on the server.
              </Text>
              <Button
                title={pendingLeave.copy
                  ? 'Retry copy items and leave'
                  : 'Retry leave without copying'}
                variant="secondary"
                loading={busy}
                onPress={() => void leaveHouseholdNow(pendingLeave.copy, pendingLeave.code)}
              />
            </>
          ) : (
            <>
              <Button
                title="Create household"
                variant="secondary"
                loading={busy}
                onPress={() => void onCreateHousehold()}
              />
              <View style={styles.joinRow}>
                <TextInput
                  style={[styles.input, styles.joinInput]}
                  value={joinCode}
                  onChangeText={setJoinCode}
                  placeholder="Join code"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="characters"
                />
                <Button
                  title="Join"
                  variant="secondary"
                  loading={busy}
                  onPress={() => void onJoinHousehold()}
                />
              </View>
            </>
          )}
        </>
      )}

      <SectionTitle>Reminders</SectionTitle>
      <Text style={styles.muted}>
        Push: local 8:00 reminder for items expiring within 7 days. Email: Worker
        digest to your account address (requires sign-in + sync).
      </Text>
      {Platform.OS === 'web' ? (
        <Text style={styles.muted}>Local reminders need the native app — web uses the email recap below.</Text>
      ) : pushOn ? (
        <Button title="Disable expiry notifications" variant="secondary" loading={busy} onPress={() => void onDisablePush()} />
      ) : (
        <Button title="Enable expiry notifications" loading={busy} onPress={() => void onEnablePush()} />
      )}
      <Button
        title={emailOn ? 'Daily email recap · on' : 'Register daily email recap'}
        variant="secondary"
        loading={busy}
        onPress={() => void onToggleEmail()}
      />

      <SectionTitle>Data</SectionTitle>
      <Button
        title="Trash — restore deleted items"
        variant="secondary"
        onPress={() => router.push('/trash')}
      />
      <Button title="Import inventúra CSV" loading={busy} onPress={() => void onImportCsv()} />
      <Text style={styles.muted}>
        CSV columns: jedlo, koľko, miesto, dátum — e.g. 2x oatly,1 l,pantry,6.6.2027
      </Text>
      <Button
        title="Privacy policy & data sources"
        variant="ghost"
        onPress={() => router.push('/privacy')}
      />
      {!!status && <Text style={styles.status}>{status}</Text>}

      <SectionTitle>API</SectionTitle>
      <Text style={styles.mono}>{API_BASE}</Text>
      <Text style={styles.muted}>
        Set EXPO_PUBLIC_API_URL when building. All platforms sign in with a magic link;
        the Worker's passkey endpoints still exist but no client uses them.
      </Text>

      <SectionTitle>On-device intelligence</SectionTitle>
      <Text style={styles.body}>
        Offline produce catalog: {PRODUCE_CATALOG.length} items. Product lookups hit Open
        Food Facts → Open Products Facts → Open Beauty Facts → UPCitemdb, then cache
        locally. Date OCR uses on-device text recognition + a multi-format parser — no LLM.
      </Text>
      <Text style={styles.muted}>Inventory items on device: {count}</Text>

      {!isAppStoreBuild && (
        <>
          <SectionTitle>SideStore</SectionTitle>
          <Text style={styles.body}>
            Unsigned IPAs from GitHub Actions install through SideStore. Add the AltStore
            source from the project Pages URL after the first mobile release publish.
          </Text>
          <Button
            title="Open Foodie on GitHub"
            variant="ghost"
            onPress={() =>
              void Linking.openURL('https://github.com/tojemoc/foodie').catch(() => {})
            }
          />
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.md, paddingBottom: spacing.xl, gap: spacing.sm },
  body: { color: colors.text, lineHeight: 22 },
  syncRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.sm,
  },
  muted: { color: colors.textMuted, lineHeight: 20 },
  input: {
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    color: colors.text,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
  },
  joinRow: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
  choiceBox: {
    gap: spacing.sm,
    backgroundColor: colors.bgElevated,
    borderColor: colors.border,
    borderRadius: 12,
    borderWidth: 1,
    padding: spacing.md,
  },
  joinInput: { flex: 1 },
  status: { color: colors.fresh, lineHeight: 20 },
  mono: {
    color: colors.accent,
    fontFamily: 'monospace',
    backgroundColor: colors.bgElevated,
    padding: spacing.sm,
    borderRadius: 8,
  },
});
