import { Platform } from 'react-native';
import PostHog from 'posthog-react-native';
import { sanitizeEvent, scrubExceptionEvent, type AnalyticsEventName, type AnalyticsProps, type CapturedEvent } from '@loopfield/core';
import { env } from '@/config/env';
import { log } from './log';

/**
 * PostHog, for two jobs:
 *
 * - Product analytics, opt-in. Only the allowlisted events (packages/core analytics/events.ts) are sent, and only
 *   once the runner agrees. Autocapture, screen capture, lifecycle events, feature flags and session replay are
 *   off; no raw GPS, health readings, message text, auth details or free text can be sent. Identity is the internal
 *   user id, set only with that consent.
 * - Error tracking (crash reports), for every runner: uncaught exceptions and unhandled promise rejections,
 *   scrubbed of tokens, emails and coordinates before they leave the phone. Console output is never captured.
 *   Without analytics consent a report carries no user id and creates no person profile.
 *   In an installed build, @posthog/react-native-plugin also reports crashes in native code (Java/Kotlin and
 *   Swift, and on Android 12+ C/C++ libraries) and keeps a fatal JavaScript crash on disk until it is sent.
 *   Native crash reports are built by the native SDK and skip beforeSend: they hold the exception class, message
 *   and native stack, under the same anonymous or consented id. The PostHog project discards client IPs.
 *   The plugin's push features (registering this phone's push token with PostHog, reporting notification taps)
 *   stay off: push goes through Expo and Supabase. Expo Go has no plugin, so only the JavaScript part runs there.
 *
 * Neither runs on public pages (a live link, a shared run) or without a PostHog key.
 */
let client: PostHog | null = null;
let consent = false;

/** Pages for people who don't use Loopfield (a live link, a shared run) load no PostHog at all. */
export function onPublicPage(pathname: string | null | undefined = Platform.OS === 'web' && typeof window !== 'undefined' ? window.location?.pathname : null): boolean {
  return /^\/(l|a)\/[^/]+\/?$/.test(pathname ?? '');
}

/**
 * Last check on everything the SDK sends: error reports are scrubbed; anything else is dropped until the runner
 * opts in to analytics.
 */
export function beforeSend(event: CapturedEvent | null): CapturedEvent | null {
  if (!event) return null;
  if (event.event === '$exception') return scrubExceptionEvent(event);
  return consent ? event : null;
}

export function initAnalytics(): void {
  if (client || onPublicPage()) return;
  if (!env.posthogKey) {
    if (__DEV__) log.warn('EXPO_PUBLIC_POSTHOG_KEY variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once EXPO_PUBLIC_POSTHOG_KEY is configured');
    return;
  }
  client = new PostHog(env.posthogKey, {
    host: env.posthogHost,
    captureAppLifecycleEvents: false,
    enableSessionReplay: false,
    persistence: 'file',
    personProfiles: 'identified_only',
    flushAt: 20,
    disableGeoip: true,
    preloadFeatureFlags: false,
    disableRemoteFeatureFlags: true,
    disableSurveys: true,
    // Error reports go out for every runner; analytics consent is applied in beforeSend, not by opting the SDK out.
    defaultOptIn: true,
    errorTracking: {
      autocapture: { uncaughtExceptions: true, unhandledRejections: true, console: [], nativeCrashes: true, androidNdkCrashes: true }
    },
    capturePushNotificationSubscriptions: false,
    capturePushNotificationOpened: false,
    before_send: beforeSend
  } as never);
  // Installs from before error tracking kept the SDK opted out while analytics was off.
  void Promise.resolve(client.optIn()).catch(() => {});
}

export async function setAnalyticsConsent(granted: boolean): Promise<void> {
  consent = granted;
  // After a withdrawal, error reports stop carrying the runner's id.
  if (!granted && client && client.getDistinctId() !== client.getAnonymousId()) client.reset();
}

export function identify(userId: string, props: Record<string, string | boolean> = {}): void {
  if (!client || !consent) return;
  client.identify(userId, props);
}

export function track<E extends AnalyticsEventName>(event: E, props: AnalyticsProps<E> = {} as AnalyticsProps<E>): void {
  if (!client || !consent) return;
  try {
    const clean = sanitizeEvent(event, props);
    if (clean.dropped.length && __DEV__) log.warn(`analytics dropped props for ${event}: ${clean.dropped.join(',')}`);
    client.capture(clean.event, clean.properties);
  } catch (e) {
    log.error('analytics event rejected', e);
  }
}

/** Logout: forget the identity so the next user is never merged with the previous one. */
export function resetAnalytics(): void {
  client?.reset();
}
