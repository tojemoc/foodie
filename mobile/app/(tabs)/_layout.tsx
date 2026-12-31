import FontAwesome from '@expo/vector-icons/FontAwesome';
import { Redirect, Tabs, useGlobalSearchParams, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { hasAuthCredentialForPath, shouldRedirectToAuth } from '../../src/auth/access';
import { useSession } from '../../src/auth/session';
import { colors } from '../../src/theme/colors';

function TabBarIcon(props: {
  name: React.ComponentProps<typeof FontAwesome>['name'];
  color: string;
}) {
  return <FontAwesome size={22} style={{ marginBottom: -2 }} {...props} />;
}

export default function TabLayout() {
  const insets = useSafeAreaInsets();
  const { session, ready, guestMode } = useSession();
  const params = useGlobalSearchParams();
  const pathname = usePathname();
  const hasAuthCredential = hasAuthCredentialForPath(pathname, params);

  if (!ready) return null;
  if (shouldRedirectToAuth({ signedIn: !!session, guestMode, hasAuthCredential })) {
    return <Redirect href="/auth" />;
  }

  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarStyle: {
          backgroundColor: colors.bgElevated,
          borderTopColor: colors.border,
          // Android edge-to-edge places the system navigation buttons over the
          // bottom of the window. Reserve their inset so the tabs stay clear.
          paddingBottom: insets.bottom,
          height: 58 + insets.bottom,
        },
        headerStyle: { backgroundColor: colors.bg },
        headerTintColor: colors.text,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Foodie',
          tabBarLabel: 'Inventory',
          tabBarIcon: ({ color }) => <TabBarIcon name="home" color={String(color)} />,
        }}
      />
      <Tabs.Screen
        name="add"
        options={{
          title: 'Add item',
          tabBarIcon: ({ color }) => <TabBarIcon name="plus-circle" color={String(color)} />,
        }}
      />
      <Tabs.Screen
        name="locations"
        options={{
          title: 'Places',
          tabBarIcon: ({ color }) => <TabBarIcon name="map-marker" color={String(color)} />,
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          tabBarIcon: ({ color }) => <TabBarIcon name="cog" color={String(color)} />,
        }}
      />
    </Tabs>
  );
}
