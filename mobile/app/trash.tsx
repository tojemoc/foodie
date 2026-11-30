import { useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Button } from '../src/components/Button';
import {
  getTombstones,
  purgeTombstone,
  restoreTombstone,
  subscribe,
  TOMBSTONE_MAX_AGE_MS,
} from '../src/items/store';
import { pushToRemote } from '../src/items/sync';
import { placementLabel, type Tombstone } from '../src/items/types';
import { colors, spacing } from '../src/theme/colors';

const DAY_MS = 86_400_000;
const KEEP_DAYS = TOMBSTONE_MAX_AGE_MS / DAY_MS;

function daysAgo(iso: string): number {
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / DAY_MS));
}

export default function TrashScreen() {
  const router = useRouter();
  const [, setTick] = useState(0);
  useEffect(() => subscribe(() => setTick((t) => t + 1)), []);

  const entries = getTombstones()
    .filter(
      (t) =>
        t.item && !t.restoredAt && !t.purged && daysAgo(t.deletedAt) < KEEP_DAYS,
    )
    .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));

  const restore = (t: Tombstone) => {
    void restoreTombstone(t.id)
      .then((ok) => {
        if (ok) void pushToRemote();
      })
      .catch(() =>
        Alert.alert('Restore failed', 'Could not save the item — try again.'),
      );
  };

  const purge = (t: Tombstone) => {
    Alert.alert(
      'Delete forever?',
      `"${t.item?.productName || t.item?.name || 'This item'}" cannot be recovered after this.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete forever',
          style: 'destructive',
          onPress: () => {
            purgeTombstone(t.id);
            void pushToRemote();
          },
        },
      ],
    );
  };

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.lead}>
        Deleted items stay here for {KEEP_DAYS} days, then disappear for good.
      </Text>
      {entries.length === 0 && (
        <View style={styles.empty}>
          <Text style={styles.emptyTitle}>Trash is empty</Text>
          <Text style={styles.muted}>Items you delete will show up here.</Text>
          <Button title="Back" variant="ghost" onPress={() => router.back()} />
        </View>
      )}
      {entries.map((t) => {
        const item = t.item!;
        const ago = daysAgo(t.deletedAt);
        const left = Math.max(0, KEEP_DAYS - ago);
        return (
          <View key={t.id} style={styles.row}>
            <Text style={styles.emoji}>{item.emoji || '🍽️'}</Text>
            <View style={styles.meta}>
              <Text style={styles.name} numberOfLines={1}>
                {item.productName || item.name}
              </Text>
              <Text style={styles.muted}>
                {placementLabel(item.placement)} · deleted{' '}
                {ago === 0 ? 'today' : `${ago}d ago`} · {left}d left
              </Text>
            </View>
            <Pressable onPress={() => restore(t)} accessibilityRole="button">
              <Text style={styles.action}>Restore</Text>
            </Pressable>
            <Pressable onPress={() => purge(t)} accessibilityRole="button">
              <Text style={styles.danger}>Delete</Text>
            </Pressable>
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.md, gap: spacing.sm },
  lead: { color: colors.textMuted, marginBottom: spacing.md },
  empty: { alignItems: 'center', paddingTop: 48, gap: spacing.sm },
  emptyTitle: { color: colors.text, fontSize: 18, fontWeight: '700' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.bgElevated,
    borderRadius: 14,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  emoji: { fontSize: 28 },
  meta: { flex: 1 },
  name: { color: colors.text, fontWeight: '700', fontSize: 16 },
  muted: { color: colors.textMuted, marginTop: 2 },
  action: { color: colors.accent, fontWeight: '700' },
  danger: { color: colors.expired, fontWeight: '700' },
});
