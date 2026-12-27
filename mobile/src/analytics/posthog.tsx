import { usePathname, useSegments } from 'expo-router';
import type { ReactNode } from 'react';
import { useEffect } from 'react';
import { PostHogProvider, usePostHog } from 'posthog-react-native';
import { analyticsScreenName } from './screenName';

const projectToken = process.env.EXPO_PUBLIC_POSTHOG_API_KEY;
const host = process.env.EXPO_PUBLIC_POSTHOG_HOST;

function ScreenTracker() {
  const posthog = usePostHog();
  const segments = useSegments();
  const pathname = usePathname();
  const screenName = segments.length ? analyticsScreenName(segments) : null;

  useEffect(() => {
    if (screenName) void posthog.screen(screenName);
  }, [posthog, screenName, pathname]);

  return null;
}

export function AnalyticsProvider({ children }: { children: ReactNode }) {
  if (!projectToken) return <>{children}</>;

  return (
    <PostHogProvider
      projectToken={projectToken}
      options={{
        host,
        disabled: __DEV__,
        enableSessionReplay: true,
        sessionReplayConfig: {
          captureTouches: false,
          captureLog: false,
          captureNetworkTelemetry: false,
          maskAllTextInputs: true,
          maskAllImages: true,
          maskAllSandboxedViews: true,
        },
        errorTracking: {
          autocapture: {
            uncaughtExceptions: true,
            unhandledRejections: true,
          },
        },
      }}
      autocapture={{ captureScreens: false }}
    >
      <ScreenTracker />
      {children}
    </PostHogProvider>
  );
}
