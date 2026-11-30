import { useEffect, useRef, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Button, SectionTitle } from '../../src/components/Button';
import { getItems, removeItem, subscribe, touchItem, updateItem } from '../../src/items/store';
import { pushToRemote } from '../../src/items/sync';
import {
  daysUntilExpiry,
  formatEuDate,
  getExpiryStatus,
  parseDateInput,
  placementLabel,
  type Item,
} from '../../src/items/types';
import { getPlaces, subscribePlaces } from '../../src/items/places';
import { colors, spacing } from '../../src/theme/colors';

export default function ItemDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [item, setItem] = useState<Item | undefined>(() =>
    getItems().find((c) => c.id === id),
  );
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('');
  const [unit, setUnit] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [placement, setPlacement] = useState('');
  const [customPlace, setCustomPlace] = useState('');
  const [notes, setNotes] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [, setPlacesTick] = useState(0);
  const places = getPlaces();

  useEffect(() => subscribePlaces(() => setPlacesTick((t) => t + 1)), []);

  useEffect(() => {
    const refresh = () => setItem(getItems().find((c) => c.id === id));
    refresh();
    return subscribe(refresh);
  }, [id]);

  // Skip the "Item not found" flash during delete-then-back.
  const deleting = useRef(false);
  // Seed the form once per item; don't clobber edits on store refreshes.
  // The seeded snapshot also drives the save diff — only changed fields write.
  const seeded = useRef<{
    id: string;
    name: string;
    quantity: string;
    unit: string;
    expiry: string;
    place: string;
    notes: string;
  } | null>(null);
  useEffect(() => {
    if (!item || seeded.current?.id === item.id) return;
    const place = item.placement ? placementLabel(item.placement) : '';
    const match = places.find(
      (p) =>
        p.id === item.placement ||
        p.name.toLowerCase() === place.toLowerCase(),
    );
    seeded.current = {
      id: item.id,
      name: item.productName || item.name,
      quantity: item.quantity != null ? String(item.quantity) : '',
      unit: item.unit ?? '',
      expiry: item.expiryDate ?? '',
      // Same value the form gets — an untouched save must not diff on casing.
      place: match?.name ?? place,
      notes: item.notes,
    };
    setName(seeded.current.name);
    setQuantity(seeded.current.quantity);
    setUnit(seeded.current.unit);
    setNotes(seeded.current.notes);
    setExpiryDate(item.expiryDate ? formatEuDate(item.expiryDate) : '');
    if (match) setPlacement(match.name);
    else if (place) setCustomPlace(place);
  }, [item]);

  if (!item) {
    if (deleting.current) return <View style={styles.screen} />;
    return (
      <View style={styles.screen}>
        <Text style={styles.muted}>Item not found.</Text>
        <Button title="Back" onPress={() => router.back()} />
      </View>
    );
  }

  const status = getExpiryStatus(item.expiryDate);
  const days = daysUntilExpiry(item.expiryDate);

  const save = () => {
    const exp = expiryDate.trim() ? parseDateInput(expiryDate) : '';
    if (exp === null) {
      setStatusMsg('Expiry must be DD.MM.YYYY');
      return;
    }
    const qtyRaw = quantity.trim();
    const qty = qtyRaw ? Number(qtyRaw) : undefined;
    if (qty !== undefined && (!Number.isFinite(qty) || qty < 0)) {
      setStatusMsg('Quantity must be a number ≥ 0');
      return;
    }
    const trimmedName = name.trim();
    if (!trimmedName) {
      setStatusMsg('Name cannot be empty');
      return;
    }
    // Diff against the seeded snapshot — an untouched field keeps whatever the
    // store holds now (e.g. a quantity another device updated while editing).
    const s = seeded.current;
    const place = customPlace.trim() || placement;
    const patch: Partial<Item> = {};
    if (!s || trimmedName !== s.name.trim()) {
      patch.name = trimmedName;
      patch.productName = trimmedName;
    }
    if (!s || quantity !== s.quantity) patch.quantity = qty;
    if (!s || unit.trim() !== s.unit.trim()) patch.unit = unit.trim() || undefined;
    if (!s || exp !== s.expiry) patch.expiryDate = exp || undefined;
    if (!s || place !== s.place) patch.placement = place || undefined;
    if (!s || notes.trim() !== s.notes.trim()) patch.notes = notes.trim();
    if (!Object.keys(patch).length) {
      router.back(); // nothing changed — don't touch updatedAt or push
      return;
    }
    // Merge onto the freshest stored item so untouched fields can't clobber a
    // value that arrived after the form was seeded.
    const latest = getItems().find((c) => c.id === item.id) ?? item;
    updateItem(touchItem({ ...latest, ...patch }));
    void pushToRemote();
    router.back();
  };

  const bumpQty = (delta: number) => {
    const next = (Number(quantity) || 0) + delta;
    if (next >= 0) setQuantity(String(next));
  };

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.emoji}>{item.emoji || '🍽️'}</Text>
      <Text style={styles.meta}>
        {status}
        {days !== null ? ` · ${days}d` : ''}
        {item.number ? ` · Barcode ${item.number}` : ''}
      </Text>

      <SectionTitle>Name</SectionTitle>
      <TextInput
        style={styles.input}
        value={name}
        onChangeText={setName}
        placeholder="Item name"
        placeholderTextColor={colors.textMuted}
      />
      {!!item.brand && <Text style={styles.muted}>{item.brand}</Text>}

      <SectionTitle>Quantity</SectionTitle>
      <View style={styles.qtyRow}>
        <Pressable style={styles.stepper} onPress={() => bumpQty(-1)} accessibilityLabel="Decrease quantity">
          <Text style={styles.stepperText}>−</Text>
        </Pressable>
        <TextInput
          style={[styles.input, styles.qtyInput]}
          value={quantity}
          onChangeText={setQuantity}
          placeholder="0"
          placeholderTextColor={colors.textMuted}
          keyboardType="decimal-pad"
        />
        <Pressable style={styles.stepper} onPress={() => bumpQty(1)} accessibilityLabel="Increase quantity">
          <Text style={styles.stepperText}>+</Text>
        </Pressable>
        <TextInput
          style={[styles.input, styles.unitInput]}
          value={unit}
          onChangeText={setUnit}
          placeholder="unit"
          placeholderTextColor={colors.textMuted}
        />
      </View>

      <SectionTitle>Expiry</SectionTitle>
      <TextInput
        style={styles.input}
        value={expiryDate}
        onChangeText={setExpiryDate}
        placeholder="DD.MM.YYYY"
        placeholderTextColor={colors.textMuted}
        keyboardType="numbers-and-punctuation"
      />

      <SectionTitle>Placement</SectionTitle>
      <View style={styles.chips}>
        {places.map((p) => (
          <Pressable
            key={p.id}
            onPress={() => {
              setPlacement(p.name);
              setCustomPlace('');
            }}
            style={[styles.chip, placement === p.name && !customPlace && styles.chipActive]}
          >
            <Text style={[styles.chipText, placement === p.name && !customPlace && styles.chipTextActive]}>
              <Text style={styles.chipEmoji}>{p.emoji}</Text> {p.name}
            </Text>
          </Pressable>
        ))}
      </View>
      <TextInput
        style={styles.input}
        value={customPlace}
        onChangeText={setCustomPlace}
        placeholder="Or a custom place…"
        placeholderTextColor={colors.textMuted}
      />

      <SectionTitle>Notes</SectionTitle>
      <TextInput
        style={[styles.input, styles.notesInput]}
        value={notes}
        onChangeText={setNotes}
        placeholder="Notes (e.g. opened 20.9.2026)"
        placeholderTextColor={colors.textMuted}
        multiline
      />

      {!!statusMsg && <Text style={styles.status}>{statusMsg}</Text>}

      <Button title="Save changes" onPress={save} />
      <Button
        title="Mark used / delete"
        variant="danger"
        onPress={() => {
          deleting.current = true;
          removeItem(item.id);
          void pushToRemote();
          router.back();
        }}
      />
      <Button title="Back" variant="ghost" onPress={() => router.back()} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.lg, gap: spacing.sm, paddingBottom: 48 },
  emoji: { fontSize: 48 },
  meta: { color: colors.textMuted, fontSize: 14 },
  muted: { color: colors.textMuted },
  notesInput: { minHeight: 72, textAlignVertical: 'top' },
  status: { color: colors.warning },
  input: {
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    color: colors.text,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
  },
  qtyRow: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
  stepper: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperText: { color: colors.text, fontSize: 22, fontWeight: '700' },
  qtyInput: { flex: 1, textAlign: 'center' },
  unitInput: { flex: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.bgSoft,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipActive: { backgroundColor: colors.accentDim, borderColor: colors.accent },
  chipText: { color: colors.textMuted, fontWeight: '600', fontSize: 13 },
  chipEmoji: { fontWeight: '400' },
  chipTextActive: { color: colors.text },
});
