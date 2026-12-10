import 'server-only';
import { headers } from 'next/headers';
import { FunctionsHttpError } from '@supabase/supabase-js';
import { supabaseServer } from '@/lib/supabase/server';
import { OpsError } from '@/lib/errors';
import { reportAfterResponse } from '@/lib/error-tracking';
import { fixturesEnabled } from '@/lib/fixtures';

/**
 * The console-users edge function: adding console users and the emails that let them set or reset their password.
 * Called with the signed-in console user's own session (the function and the database check it), or with no
 * session for "Forgot password?". The console never holds a secret key.
 */
export async function consoleUsersCall<T>(body: Record<string, unknown>): Promise<T> {
  if (fixturesEnabled) return { ok: true, userId: 'fixture-user', emailed: true } as T;
  const sb = await supabaseServer();
  const { data, error } = await sb.functions.invoke<T>('console-users', { body });
  if (!error) return data as T;
  let payload: { error?: string; message?: string } = {};
  let status = 0;
  if (error instanceof FunctionsHttpError) {
    const res = error.context as Response;
    status = res.status;
    payload = (await res.json().catch(() => ({}))) as typeof payload;
  }
  if (payload.error === 'unauthenticated') throw new OpsError('Your session expired. Sign in again.');
  const err = new OpsError(payload.message ?? payload.error ?? error.message);
  if (!status || status >= 500) reportAfterResponse(err, { function: 'console-users' });
  throw err;
}

/** This console's own address (https on Vercel), for the links in set-password emails. */
export async function consoleOrigin(): Promise<string | null> {
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host');
  if (!host) return null;
  const proto = h.get('x-forwarded-proto') ?? (/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? 'http' : 'https');
  return `${proto.split(',')[0]!.trim()}://${host}`;
}
