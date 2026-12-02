/* eslint-disable @typescript-eslint/no-require-imports -- each test loads the module afresh */
/**
 * PostHog in the app (src/lib/analytics.ts): error reports for every runner, scrubbed; analytics events and the
 * runner's id only after they opt in; nothing at all on public pages.
 */
type Captured = { event: string; properties?: Record<string, unknown> };

const mockInstances: MockPostHog[] = [];

class MockPostHog {
  distinctId = 'anon-1';
  anonymousId = 'anon-1';
  optIn = jest.fn(async () => {});
  optOut = jest.fn(async () => {});
  capture = jest.fn();
  identify = jest.fn((id: string) => {
    this.distinctId = id;
  });
  reset = jest.fn(() => {
    this.distinctId = 'anon-2';
    this.anonymousId = 'anon-2';
  });
  constructor(
    public key: string,
    public options: Record<string, unknown>
  ) {
    mockInstances.push(this);
  }
  getDistinctId() {
    return this.distinctId;
  }
  getAnonymousId() {
    return this.anonymousId;
  }
}

jest.mock('posthog-react-native', () => ({ __esModule: true, default: MockPostHog }));
jest.mock('@/config/env', () => ({ env: { posthogKey: 'phc_test', posthogHost: 'https://eu.i.posthog.com' } }));

function load(): typeof import('@/lib/analytics') {
  let mod: typeof import('@/lib/analytics') | undefined;
  jest.isolateModules(() => {
    mod = require('@/lib/analytics');
  });
  return mod!;
}

const exception = (value: string): Captured => ({
  event: '$exception',
  properties: { $exception_list: [{ type: 'Error', value, stacktrace: { type: 'raw', frames: [] } }], $exception_level: 'fatal' }
});

beforeEach(() => {
  mockInstances.length = 0;
});

it('reports crashes for every runner and holds analytics back until they opt in', () => {
  const a = load();
  a.initAnalytics();
  expect(mockInstances).toHaveLength(1);
  const ph = mockInstances[0]!;
  expect(ph.options).toMatchObject({
    defaultOptIn: true,
    enableSessionReplay: false,
    captureAppLifecycleEvents: false,
    disableGeoip: true,
    disableRemoteFeatureFlags: true,
    errorTracking: { autocapture: { uncaughtExceptions: true, unhandledRejections: true, console: [] } }
  });
  // Installs from before error tracking may still be opted out of everything.
  expect(ph.optIn).toHaveBeenCalled();

  expect(a.beforeSend({ event: 'run_saved', properties: {} })).toBeNull();
  const sent = a.beforeSend(exception('upload failed for runner@example.com at 24.860712, 67.001123'));
  expect((sent!.properties!.$exception_list as { value: string }[])[0]!.value).toBe('upload failed for [email] at [coords]');

  a.track('training_viewed', { part: 'load' });
  a.identify('user-1');
  expect(ph.capture).not.toHaveBeenCalled();
  expect(ph.identify).not.toHaveBeenCalled();
});

it('sends analytics and the runner id only with consent, and stops using the id after a withdrawal', async () => {
  const a = load();
  a.initAnalytics();
  const ph = mockInstances[0]!;

  await a.setAnalyticsConsent(true);
  a.identify('user-1', { platform: 'mobile' });
  a.track('training_viewed', { part: 'load' });
  expect(ph.identify).toHaveBeenCalledWith('user-1', { platform: 'mobile' });
  expect(ph.capture).toHaveBeenCalledWith('training_viewed', { part: 'load' });
  expect(a.beforeSend({ event: 'training_viewed', properties: { part: 'load' } })).not.toBeNull();

  await a.setAnalyticsConsent(false);
  expect(ph.reset).toHaveBeenCalledTimes(1);
  expect(a.beforeSend({ event: 'training_viewed', properties: { part: 'load' } })).toBeNull();
  expect(a.beforeSend(exception('boom'))).not.toBeNull();

  // Already anonymous: nothing to forget.
  await a.setAnalyticsConsent(false);
  expect(ph.reset).toHaveBeenCalledTimes(1);
});

it('loads no PostHog on public pages', () => {
  const a = load();
  expect(a.onPublicPage('/l/abc')).toBe(true);
  expect(a.onPublicPage('/a/xyz/')).toBe(true);
  expect(a.onPublicPage('/run/1')).toBe(false);
});
