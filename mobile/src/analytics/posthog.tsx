import type { ReactNode } from 'react';
import { PostHogProvider } from 'posthog-react-native';

const projectToken = process.env.EXPO_PUBLIC_POSTHOG_API_KEY;
const host = process.env.EXPO_PUBLIC_POSTHOG_HOST;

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
          maskAllTextInputs: false,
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
    >
      {children}
    </PostHogProvider>
  );
}
