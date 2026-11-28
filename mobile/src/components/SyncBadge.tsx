import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { getSyncStatus, onSyncStatus } from '../items/sync';
import type { SyncStatus } from '../items/types';
import { colors, spacing } from '../theme/colors';

const STATUS_COLOR: Record<SyncStatus, string> = {
  idle: colors.textMuted,
  syncing: colors.warning,
  synced: colors.fresh,
  error: colors.expired,
  offline: colors.textMuted,
};

/** Live sync state pill — same idea as the PWA status badge. */
export function SyncBadge() {
  const [sync, setSync] = useState(getSyncStatus);
  const { status, message: label } = sync;

  // Module state is updated before listeners fire — re-read it for a consistent
  // pair. Subscribe first, then re-read once to close the mount→subscribe gap.
  useEffect(() => {
    const unsub = onSyncStatus(() => setSync(getSyncStatus()));
    setSync(getSyncStatus());
    return unsub;
  }, []);

  return (
    <View style={styles.badge} accessibilityRole="text" accessibilityLabel={`Sync: ${label}`}>
      <View style={[styles.dot, { backgroundColor: STATUS_COLOR[status] }]} />
      <Text style={[styles.text, { color: STATUS_COLOR[status] }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  dot: { width: 8, height: 8, borderRadius: 4 },
  text: { fontSize: 12, fontWeight: '600' },
});
