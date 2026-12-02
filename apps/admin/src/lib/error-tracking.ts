import { after } from 'next/server';
import { serverExceptionEvent } from '@loopfield/core';
import { env } from '@/lib/env';

/**
 * The console's server errors, to PostHog error tracking (the same project as the app, the edge functions and the
 * worker). One HTTP call per report to the capture endpoint, scrubbed by serverExceptionEvent: never the staff
 * member, request headers, bodies or query strings. POSTHOG_KEY is the project API key, a server setting here;
 * without it nothing is sent. Reporting never throws.
 */
let warnedMissingKey = false;

export async function reportServerError(error: unknown, tags: Record<string, string> = {}, opts: { handled?: boolean } = {}): Promise<void> {
  const key = process.env.POSTHOG_KEY;
  if (!key) {
    if (!warnedMissingKey && env.appEnv !== 'production') {
      warnedMissingKey = true;
      console.warn('POSTHOG_KEY variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once POSTHOG_KEY is configured');
    }
    return;
  }
  const host = (process.env.POSTHOG_HOST ?? 'https://eu.i.posthog.com').replace(/\/+$/, '');
  const release = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ?? 'dev';
  try {
    const body = serverExceptionEvent(key, error, { service: 'console', environment: env.appEnv, release, tags, handled: opts.handled });
    const res = await fetch(`${host}/i/v0/e/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(3000)
    });
    if (!res.ok) console.warn(`PostHog did not accept an error report: HTTP ${res.status}`);
    await res.body?.cancel().catch(() => {});
  } catch {
    console.warn('An error report could not reach PostHog');
  }
}

const REPORTED = Symbol.for('loopfield.errorReported');

/** True for an error already sent by reportAfterResponse, so the request hook doesn't send it twice. */
export function wasReported(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { [REPORTED]?: boolean })[REPORTED] === true;
}

/** Reports once the response has gone, so a failing page or action never waits on PostHog. */
export function reportAfterResponse(error: unknown, tags: Record<string, string> = {}): void {
  if (typeof error === 'object' && error !== null) (error as { [REPORTED]?: boolean })[REPORTED] = true;
  try {
    after(() => reportServerError(error, tags));
  } catch {
    // Outside a request (scripts, tests): send it now.
    void reportServerError(error, tags);
  }
}
