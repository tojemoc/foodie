import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { getItems, subscribe } from '../../src/items/store';
import { DEFAULT_PLACEMENTS, placementLabel } from '../../src/items/types';
import { colors, spacing } from '../../src/theme/colors';
import { useEffect, useState } from 'react';

function placeEmoji(name: string): string {
  const p = name.toLowerCase();
  if (p.includes('fridge')) return '🧊';
  if (p.includes('freezer')) return '❄️';
  if (p.includes('cupboard') || p.includes('pantry')) return '🗄️';
  if (p.includes('storage')) return '📦';
  if (p.includes('fruit')) return '🍎';
  if (p.includes('counter')) return '🏠';
  if (p === 'unplaced') return '❓';
  return '📍';
}

export default function LocationsScreen() {
  const router = useRouter();
  const [counts, setCounts] = useState<Record<string, number>>({});

  useEffect(() => {
    const recompute = () => {
      const next: Record<string, number> = {};
      for (const p of DEFAULT_PLACEMENTS) next[p.name] = 0;
      for (const c of getItems()) {
        const key = placementLabel(c.placement);
        next[key] = (next[key] ?? 0) + 1;
      }
      setCounts(next);
    };
    recompute();
    return subscribe(recompute);
  }, []);

  const names = [
    ...DEFAULT_PLACEMENTS.map((p) => p.name),
    ...Object.keys(counts)
      .filter((n) => !DEFAULT_PLACEMENTS.some((p) => p.name === n))
      .sort(),
  ];

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.lead}>Tap a place to see its items.</Text>
      {names.map((name) => (
        <Pressable
          key={name}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          onPress={() => router.push({ pathname: '/', params: { placement: name } })}
          accessibilityRole="button"
        >
          <Text style={styles.emoji}>{placeEmoji(name)}</Text>
          <View style={styles.meta}>
            <Text style={styles.name}>{name}</Text>
            <Text style={styles.muted}>
              {counts[name] ?? 0} {counts[name] === 1 ? 'item' : 'items'}
            </Text>
          </View>
          <Text style={styles.chevron}>›</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.md, gap: spacing.sm },
  lead: { color: colors.textMuted, marginBottom: spacing.md },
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
  pressed: { opacity: 0.85 },
  emoji: { fontSize: 28 },
  meta: { flex: 1 },
  name: { color: colors.text, fontWeight: '700', fontSize: 16 },
  muted: { color: colors.textMuted, marginTop: 2 },
  chevron: { color: colors.textMuted, fontSize: 24 },
});
