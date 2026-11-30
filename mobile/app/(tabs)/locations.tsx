import { useEffect, useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Button } from '../../src/components/Button';
import { getItems, subscribe } from '../../src/items/store';
import {
  deletePlace,
  getPlaces,
  isDefaultPlace,
  savePlace,
  subscribePlaces,
} from '../../src/items/places';
import { pushToRemote } from '../../src/items/sync';
import { placementLabel, type Place } from '../../src/items/types';
import { colors, spacing } from '../../src/theme/colors';

interface Draft {
  id?: string;
  name: string;
  emoji: string;
}

export default function PlacesScreen() {
  const [, setTick] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [modalErr, setModalErr] = useState('');

  // Clear the conflict message on open/close and on every keystroke.
  useEffect(() => setModalErr(''), [draft]);

  useEffect(() => subscribe(() => setTick((t) => t + 1)), []);
  useEffect(() => subscribePlaces(() => setTick((t) => t + 1)), []);

  const places = getPlaces();
  const counts: Record<string, number> = {};
  const strayCounts: Record<string, number> = {};
  for (const c of getItems()) {
    const label = placementLabel(c.placement);
    // Same resolution as the rows below — id or case-insensitive name — so a
    // case-variant placement ("cellar" → place "Cellar") counts, not strays.
    const resolved = places.find(
      (p) => p.id === c.placement || p.name.toLowerCase() === label.toLowerCase(),
    );
    if (resolved) counts[resolved.name] = (counts[resolved.name] ?? 0) + 1;
    else if (label !== 'Unplaced')
      strayCounts[label] = (strayCounts[label] ?? 0) + 1;
  }
  // Free-text placements on items that no saved place claims — offer to adopt them.
  const strays = Object.keys(strayCounts).sort();

  const save = async () => {
    if (!draft?.name.trim()) return;
    // savePlace checks the name AFTER its initial read lands — a rejection
    // here is a real conflict, so keep the sheet open.
    const res = await savePlace(draft);
    if (!res.ok) {
      setModalErr('A place with that name already exists.');
      return;
    }
    if (res.touchedItems) void pushToRemote();
    setDraft(null);
  };

  const remove = () => {
    if (!draft?.id) return;
    Alert.alert(
      'Delete place?',
      `"${draft.name}" is removed from the picker — items keep their current text and show as unsaved.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            void deletePlace(draft.id!).then(() => setDraft(null));
          },
        },
      ],
    );
  };

  const countFor = (p: Place) => counts[p.name] ?? 0;

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.lead}>
        Tap a place to rename it or change its icon. Renames update your items.
      </Text>
      {places.map((p) => (
        <Pressable
          key={p.id}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          onPress={() => setDraft({ id: p.id, name: p.name, emoji: p.emoji })}
          accessibilityRole="button"
        >
          <Text style={styles.emoji}>{p.emoji}</Text>
          <View style={styles.meta}>
            <Text style={styles.name}>{p.name}</Text>
            <Text style={styles.muted}>
              {countFor(p)} {countFor(p) === 1 ? 'item' : 'items'}
            </Text>
          </View>
          <Text style={styles.chevron}>✏️</Text>
        </Pressable>
      ))}

      {strays.length > 0 && (
        <>
          <Text style={styles.section}>Used by items, not saved</Text>
          {strays.map((name) => (
            <Pressable
              key={name}
              style={({ pressed }) => [styles.row, pressed && styles.pressed]}
              onPress={() => setDraft({ name, emoji: '' })}
              accessibilityRole="button"
            >
              <Text style={styles.emoji}>📍</Text>
              <View style={styles.meta}>
                <Text style={styles.name}>{name}</Text>
                <Text style={styles.muted}>
                  {strayCounts[name]} {strayCounts[name] === 1 ? 'item' : 'items'} · tap to save as a place
                </Text>
              </View>
              <Text style={styles.chevron}>＋</Text>
            </Pressable>
          ))}
        </>
      )}

      <Button
        title="New place"
        variant="secondary"
        onPress={() => setDraft({ name: '', emoji: '' })}
      />

      <Modal
        visible={draft !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setDraft(null)}
      >
        <View style={styles.backdrop}>
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>
              {draft?.id ? 'Edit place' : 'New place'}
            </Text>
            <TextInput
              style={styles.input}
              value={draft?.name ?? ''}
              onChangeText={(t) => setDraft((d) => (d ? { ...d, name: t } : d))}
              placeholder="Place name (e.g. Cellar)"
              placeholderTextColor={colors.textMuted}
              autoFocus
            />
            <TextInput
              style={styles.input}
              value={draft?.emoji ?? ''}
              onChangeText={(t) => setDraft((d) => (d ? { ...d, emoji: t } : d))}
              placeholder="Icon — one emoji (e.g. 🫙)"
              placeholderTextColor={colors.textMuted}
            />
            {modalErr ? <Text style={styles.error}>{modalErr}</Text> : null}
            <Button
              title="Save"
              onPress={() => void save()}
              disabled={!draft?.name.trim()}
            />
            {draft?.id && !isDefaultPlace(draft.id) && (
              <Button title="Delete place" variant="danger" onPress={remove} />
            )}
            <Button title="Cancel" variant="ghost" onPress={() => setDraft(null)} />
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.md, gap: spacing.sm, paddingBottom: 48 },
  lead: { color: colors.textMuted, marginBottom: spacing.md },
  section: {
    color: colors.textMuted,
    fontWeight: '700',
    fontSize: 13,
    textTransform: 'uppercase',
    marginTop: spacing.md,
  },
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
  chevron: { fontSize: 18 },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  sheet: {
    backgroundColor: colors.bgElevated,
    borderRadius: 16,
    padding: spacing.lg,
    gap: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
  },
  sheetTitle: { color: colors.text, fontWeight: '700', fontSize: 18 },
  error: { color: colors.danger },
  input: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    color: colors.text,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
  },
});
