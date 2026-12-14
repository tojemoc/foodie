import {
  DarkTheme,
  Stack,
  ThemeProvider,
} from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import { View } from 'react-native';
import 'react-native-reanimated';
import { AnalyticsProvider } from '../src/analytics/posthog';
import { SessionProvider } from '../src/auth/session';
import { EnvironmentBanner } from '../src/components/EnvironmentBanner';
import { loadPlaces } from '../src/items/places';
import { colors } from '../src/theme/colors';

export { ErrorBoundary } from 'expo-router';

SplashScreen.preventAutoHideAsync();

const navTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: colors.bg,
    card: colors.bgElevated,
    text: colors.text,
    border: colors.border,
    primary: colors.accent,
  },
};

export default function RootLayout() {
  useEffect(() => {
    void loadPlaces();
    void SplashScreen.hideAsync();
  }, []);

  return (
    <AnalyticsProvider>
      <SessionProvider>
        <ThemeProvider value={navTheme}>
          <View style={{ flex: 1, backgroundColor: colors.bg }}>
            <StatusBar style="light" />
            <EnvironmentBanner />
            <View style={{ flex: 1 }}>
              <Stack>
                <Stack.Screen name="(tabs)" options={{ headerShown: false, title: 'Foodie' }} />
                <Stack.Screen name="auth/index" options={{ title: 'Sign in', presentation: 'modal' }} />
                <Stack.Screen name="auth/verify" options={{ title: 'Verify link' }} />
                <Stack.Screen name="item/[id]" options={{ title: 'Item', headerBackTitle: 'Foodie' }} />
                <Stack.Screen name="trash" options={{ title: 'Trash', headerBackTitle: 'Foodie' }} />
                <Stack.Screen name="privacy" options={{ title: 'Privacy', headerBackTitle: 'Foodie' }} />
                <Stack.Screen name="delete-account" options={{ title: 'Delete account', headerBackTitle: 'Foodie' }} />
                <Stack.Screen name="+not-found" />
              </Stack>
            </View>
          </View>
        </ThemeProvider>
      </SessionProvider>
    </AnalyticsProvider>
  );
}
