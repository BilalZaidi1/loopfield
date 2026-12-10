'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase/server';
import { friendlyError } from '@/lib/errors';
import { safeNext } from '@/lib/next-path';
import { consoleUsersCall } from '@/lib/console-users';
import { isConsoleAccount } from '@/lib/access';

export type FormState = { error: string | null };

const signInSchema = z.object({ email: z.email(), password: z.string().min(1) });

const RUNNER_ACCOUNT =
  'This is a Loopfield app account. The console needs a console account of its own: ask an admin to add you on Users.';

/** Console users sign in with their console account's email and password, then verify with TOTP. */
export async function signIn(_prev: FormState, form: FormData): Promise<FormState> {
  const parsed = signInSchema.safeParse({ email: String(form.get('email') ?? '').trim(), password: form.get('password') });
  if (!parsed.success) return { error: 'Enter your email address and password.' };
  const sb = await supabaseServer();
  const { data, error } = await sb.auth.signInWithPassword(parsed.data);
  if (error) {
    return { error: /invalid login credentials/i.test(error.message) ? 'That email and password do not match.' : friendlyError(error) };
  }
  // Runner accounts from the app never get into the console, not even as far as setting up two-step sign-in.
  if (!isConsoleAccount(data.user?.app_metadata)) {
    await sb.auth.signOut({ scope: 'local' });
    return { error: RUNNER_ACCOUNT };
  }
  const next = safeNext(form.get('next'));
  redirect(next ? `/mfa?next=${encodeURIComponent(next)}` : '/mfa');
}

export type Enrollment = { ok: true; factorId: string; qr: string; secret: string } | { ok: false; error: string };

/** Starts TOTP enrolment, discarding any earlier unfinished attempt. */
export async function startEnrollment(): Promise<Enrollment> {
  const sb = await supabaseServer();
  const { data: claims } = await sb.auth.getClaims();
  if (!claims?.claims) return { ok: false, error: 'Your session expired. Sign in again.' };
  if (!isConsoleAccount(claims.claims.app_metadata)) return { ok: false, error: RUNNER_ACCOUNT };
  const { data: factors } = await sb.auth.mfa.listFactors();
  for (const f of factors?.all ?? []) {
    if (f.status === 'unverified') await sb.auth.mfa.unenroll({ factorId: f.id });
  }
  const { data, error } = await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Loopfield Console', issuer: 'Loopfield Console' });
  if (error || !data) return { ok: false, error: friendlyError(error) };
  return { ok: true, factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
}

/** Verifies a 6-digit code; on success the session is raised to aal2 and the console opens. */
export async function verifyCode(factorId: string, code: string, next?: string | null): Promise<{ ok: false; error: string }> {
  const clean = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(clean)) return { ok: false, error: 'Enter the 6-digit code from your authenticator app.' };
  const sb = await supabaseServer();
  const { error } = await sb.auth.mfa.challengeAndVerify({ factorId, code: clean });
  if (error) {
    return { ok: false, error: /invalid|expired/i.test(error.message) ? 'That code did not match. Wait for a fresh code and try again.' : friendlyError(error) };
  }
  redirect(safeNext(next) ?? '/overview');
}

export async function signOut(): Promise<void> {
  const sb = await supabaseServer();
  await sb.auth.signOut({ scope: 'local' });
  redirect('/sign-in');
}

// ---------------------------------------------------------------------------------------------
// Setting or resetting a password: a new console user's first password, or "Forgot password?"
// ---------------------------------------------------------------------------------------------

/** "Forgot password?": the same answer whether or not the address belongs to a console user. */
export async function requestPasswordCode(_prev: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get('email') ?? '').trim();
  if (!z.email().safeParse(email).success) return { error: 'Enter your email address.' };
  try {
    await consoleUsersCall({ action: 'forgot', email });
  } catch {
    return { error: 'Could not send the email just now. Try again in a minute.' };
  }
  redirect(`/welcome?email=${encodeURIComponent(email)}&sent=1`);
}

/** Starts a clean session from a set-password email, so nobody else's session carries over. */
async function freshSession() {
  const sb = await supabaseServer();
  const { data } = await sb.auth.getClaims();
  if (data?.claims) await sb.auth.signOut({ scope: 'local' });
  return sb;
}

/** The button in a set-password email. The token is checked only now, when the person presses Continue. */
export async function verifyPasswordLink(_prev: FormState, form: FormData): Promise<FormState> {
  const tokenHash = String(form.get('token_hash') ?? '');
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(tokenHash)) return { error: 'This link is not complete. Enter the code from the email instead.' };
  const sb = await freshSession();
  const { data, error } = await sb.auth.verifyOtp({ token_hash: tokenHash, type: 'recovery' });
  if (error) return { error: 'This link has expired or was already used. Ask for a new code below.' };
  if (!isConsoleAccount(data.user?.app_metadata)) {
    await sb.auth.signOut({ scope: 'local' });
    return { error: RUNNER_ACCOUNT };
  }
  redirect('/welcome/password');
}

/** The code from a set-password email, typed by hand. */
export async function verifyPasswordCode(_prev: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get('email') ?? '').trim();
  const code = String(form.get('code') ?? '').replace(/\s/g, '');
  if (!z.email().safeParse(email).success) return { error: 'Enter the email address the code was sent to.' };
  if (!/^\d{6,10}$/.test(code)) return { error: 'Enter the code from the email.' };
  const sb = await freshSession();
  const { data, error } = await sb.auth.verifyOtp({ email, token: code, type: 'recovery' });
  if (error) return { error: 'That code did not match or has expired. Ask for a new one.' };
  if (!isConsoleAccount(data.user?.app_metadata)) {
    await sb.auth.signOut({ scope: 'local' });
    return { error: RUNNER_ACCOUNT };
  }
  redirect('/welcome/password');
}

/** Saves the password; someone new goes on to set up their authenticator app. */
export async function setPassword(_prev: FormState, form: FormData): Promise<FormState> {
  const password = String(form.get('password') ?? '');
  const confirm = String(form.get('confirm') ?? '');
  if (password.length < 10) return { error: 'Use at least 10 characters.' };
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)) {
    return { error: 'Use lower and upper case letters and at least one number.' };
  }
  if (password !== confirm) return { error: 'The two passwords do not match.' };
  const sb = await supabaseServer();
  const { data } = await sb.auth.getClaims();
  if (!data?.claims) return { error: 'This page timed out. Open the link or enter the code again.' };
  const { error } = await sb.auth.updateUser({ password });
  if (error) {
    if (/same/i.test(error.message)) return { error: 'Choose a different password from the one you had.' };
    if (/aal2|mfa/i.test(error.message)) redirect('/mfa?next=/welcome/password');
    return { error: friendlyError(error) };
  }
  redirect(data.claims.aal === 'aal2' ? '/overview' : '/mfa');
}
