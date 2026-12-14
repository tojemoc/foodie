import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Link, useLocalSearchParams, useRouter } from 'expo-router';
import Constants from 'expo-constants';
import { ItemCard } from '../../src/components/ItemCard';
import { SyncBadge } from '../../src/components/SyncBadge';
import { getItems, subscribe } from '../../src/items/store';
import { subscribePlaces } from '../../src/items/places';
import type { Item } from '../../src/items/types';
import { DEFAULT_PLACEMENTS, getExpiryStatus, placementLabel } from '../../src/items/types';
import { useSession } from '../../src/auth/session';
import { checkForUpdate, type UpdateInfo } from '../../src/updates/check';
import { colors, spacing } from '../../src/theme/colors';

type Filter = 'all' | 'expiring' | 'expired';

const defaultPlaceOrder = new Map<string, number>(
  DEFAULT_PLACEMENTS.map((p, i) => [p.name, i]),
);

export default function InventoryScreen() {
  const router = useRouter();
  const { session, ready } = useSession();
  const params = useLocalSearchParams<{ placement?: string; magic?: string; token?: string; t?: string }>();
  const [items, setItemsState] = useState<Item[]>(getItems());
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [place, setPlace] = useState('all');
  const [update, setUpdate] = useState<UpdateInfo | null>(null);

  useEffect(() => subscribe(() => setItemsState(getItems())), []);
  // Places re-render needs a fresh ref — _items is unchanged on a registry
  // update, so the same array would bail out of the state setter and stale
  // labels/memoz would linger.
  useEffect(() => subscribePlaces(() => setItemsState([...getItems()])), []);
  useEffect(() => {
    const current = Constants.expoConfig?.version ?? Constants.nativeAppVersion;
    if (current && Platform.OS !== 'web') void checkForUpdate(current).then(setUpdate);
  }, []);
  useEffect(() => {
    if (params.placement) setPlace(params.placement);
  }, [params.placement]);
  // Legacy magic-link emails land on /?magic=… — hand the credential to /auth/verify.
  useEffect(() => {
    const cred = [params.magic, params.token, params.t]
      .find((v) => typeof v === 'string' && v.trim());
    if (cred) router.replace({ pathname: '/auth/verify', params: { magic: cred } });
  }, [params.magic, params.token, params.t, router]);

  // Chip order: defaults first, then any custom placements found in items.
  const places = useMemo(() => {
    const seen = new Set(items.map((c) => placementLabel(c.placement)));
    return Array.from(seen).sort(
      (a, b) => (defaultPlaceOrder.get(a) ?? 999) - (defaultPlaceOrder.get(b) ?? 999) || a.localeCompare(b),
    );
  }, [items]);

  // A selected place stays selected even with zero items — its chip is kept so
  // the empty list is a deliberate view, not a filter that bounced back.
  const placeChips =
    place !== 'all' && !places.includes(place) ? [...places, place] : places;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items
      .filter((c) => {
        if (filter === 'expiring') return getExpiryStatus(c.expiryDate) === 'expiring-soon';
        if (filter === 'expired') return getExpiryStatus(c.expiryDate) === 'expired';
        return true;
      })
      .filter((c) => place === 'all' || placementLabel(c.placement) === place)
      .filter((c) => {
        if (!q) return true;
        return [c.name, c.productName, c.brand, c.placement, c.notes]
          .filter(Boolean)
          .some((v) => v!.toLowerCase().includes(q));
      })
      .sort((a, b) => {
        const ae = a.expiryDate ?? '9999';
        const be = b.expiryDate ?? '9999';
        return ae.localeCompare(be);
      });
  }, [items, query, filter, place]);

  const onPressItem = useCallback(
    (id: string) => {
      router.push(`/item/${id}`);
    },
    [router],
  );

  if (!ready) {
    return (
      <View style={styles.center}>
        <Text style={styles.muted}>Loading…</Text>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <View style={styles.topRow}>
        <SyncBadge />
        {!session ? (
          <Link href="/auth" asChild>
            <Pressable>
              <Text style={styles.link}>Sign in</Text>
            </Pressable>
          </Link>
        ) : (
          <Text style={styles.muted}>{session.username}</Text>
        )}
      </View>

      {update && (
        <Pressable
          style={styles.updateBanner}
          onPress={() => void Linking.openURL(update.url).catch(() => {})}
        >
          <Text style={styles.updateText}>Update available — v{update.version}</Text>
        </Pressable>
      )}

      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder="Search inventory"
        placeholderTextColor={colors.textMuted}
        style={styles.search}
      />

      <View style={styles.filters}>
        {(['all', 'expiring', 'expired'] as Filter[]).map((f) => (
          <Pressable
            key={f}
            onPress={() => setFilter(f)}
            style={[styles.chip, filter === f && styles.chipActive]}
          >
            <Text style={[styles.chipText, filter === f && styles.chipTextActive]}>
              {f === 'all' ? 'All' : f === 'expiring' ? 'Soon' : 'Expired'}
            </Text>
          </Pressable>
        ))}
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.placeRow}
        contentContainerStyle={styles.placeRowContent}
      >
        {['all', ...placeChips].map((p) => (
          <Pressable
            key={p}
            onPress={() => setPlace(p)}
            style={[styles.chip, place === p && styles.chipActive]}
          >
            <Text style={[styles.chipText, place === p && styles.chipTextActive]}>
              {p === 'all' ? 'All places' : p}
            </Text>
          </Pressable>
        ))}
      </ScrollView>

      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>Nothing here yet</Text>
            <Text style={styles.muted}>
              Scan a barcode, snap produce, or add an item manually.
            </Text>
            <Link href="/add" asChild>
              <Pressable style={styles.cta}>
                <Text style={styles.ctaText}>Add item</Text>
              </Pressable>
            </Link>
          </View>
        }
        renderItem={({ item }) => (
          <ItemCard item={item} onPress={() => onPressItem(item.id)} />
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: spacing.md },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: spacing.sm,
  },
  link: { color: colors.accent, fontWeight: '700' },
  updateBanner: {
    backgroundColor: colors.accentDim,
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: spacing.md,
    marginBottom: spacing.sm,
  },
  updateText: { color: colors.text, fontWeight: '700', textAlign: 'center' },
  muted: { color: colors.textMuted },
  search: {
    backgroundColor: colors.bgElevated,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    color: colors.text,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    marginBottom: spacing.sm,
  },
  filters: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.sm },
  placeRow: { flexGrow: 0, flexShrink: 0, marginBottom: spacing.md },
  placeRowContent: { gap: spacing.sm, paddingRight: spacing.md },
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
  chipTextActive: { color: colors.text },
  list: { paddingBottom: spacing.xl },
  empty: { alignItems: 'center', paddingTop: 48, gap: spacing.sm },
  emptyTitle: { color: colors.text, fontSize: 18, fontWeight: '700' },
  cta: {
    marginTop: spacing.md,
    backgroundColor: colors.accent,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
  },
  ctaText: { color: colors.bg, fontWeight: '800' },
});
