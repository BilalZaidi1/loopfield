/**
 * Error reports to PostHog error tracking, shared by the edge functions and the Node job worker: one HTTP call per
 * report to the project's capture endpoint, no SDK. `serverExceptionEvent` scrubs each report, which never carries
 * a user. Sending never throws and gives up after 3 seconds; without POSTHOG_KEY nothing is sent.
 */
import { serverExceptionEvent } from './core/index.ts';
import type { ServerEnv } from './env.ts';

export type ErrorReportEnv = Pick<ServerEnv, 'POSTHOG_KEY' | 'POSTHOG_HOST' | 'ENVIRONMENT' | 'RELEASE'>;

let warnedMissingKey = false;

export function reportError(env: ErrorReportEnv, err: unknown, service: string, tags: Record<string, string> = {}): Promise<void> {
  if (!env.POSTHOG_KEY) {
    if (!warnedMissingKey && env.ENVIRONMENT !== 'production') {
      warnedMissingKey = true;
      console.warn('POSTHOG_KEY variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once POSTHOG_KEY is configured');
    }
    return Promise.resolve();
  }
  let body: string;
  try {
    body = JSON.stringify(serverExceptionEvent(env.POSTHOG_KEY, err, { service, environment: env.ENVIRONMENT, release: env.RELEASE, tags }));
  } catch {
    return Promise.resolve();
  }
  return fetch(`${env.POSTHOG_HOST}/i/v0/e/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    signal: AbortSignal.timeout(3000)
  }).then(
    async (res) => {
      if (!res.ok) console.warn(`PostHog did not accept an error report: HTTP ${res.status}`);
      await res.body?.cancel().catch(() => {});
    },
    () => console.warn('An error report could not reach PostHog')
  );
}
