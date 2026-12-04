'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { rpc } from '@/lib/rpc';
import { consoleOrigin, consoleUsersCall } from '@/lib/console-users';
import { friendlyError, runAction, type ActionResult } from '@/lib/errors';
import { roleLabel } from '@/lib/roles';

const roleKey = z.string().regex(/^[a-z][a-z0-9_]{2,31}$/);
const userId = z.uuid();
const addSchema = z.object({
  name: z.string().trim().min(1, 'Enter their name.').max(60, 'Names can be at most 60 characters.'),
  email: z.email('Enter a valid email address.'),
  roles: z.array(roleKey).min(1, 'Choose at least one role.').max(20)
});

/**
 * Adds a console user: an account of its own (never a runner account), created by the console-users edge
 * function. The database refuses roles beyond your own permissions and addresses that already have an account.
 */
export async function addConsoleUser(input: { name: string; email: string; roles: string[] }): Promise<ActionResult> {
  const parsed = addSchema.safeParse({ ...input, email: input.email.trim() });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Check the form.' };
  try {
    const r = await consoleUsersCall<{ userId: string; emailed: boolean }>({ action: 'invite', ...parsed.data, consoleUrl: await consoleOrigin() });
    revalidatePath('/users');
    return {
      ok: true,
      message: r.emailed
        ? `${parsed.data.name} was added and has an email to set their password.`
        : `${parsed.data.name} was added, but the email could not be sent. Use Send password email.`
    };
  } catch (error) {
    return { ok: false, error: friendlyError(error) };
  }
}

/** Gives or takes away a role. The database refuses anything beyond your own permissions. */
export async function setConsoleRole(user: string, role: string, grant: boolean): Promise<ActionResult> {
  if (!userId.safeParse(user).success || !roleKey.safeParse(role).success) return { ok: false, error: 'Unknown user or role.' };
  return runAction(async () => {
    await rpc('ops_grant_role', { p_user: user, p_role: role, p_grant: grant });
    revalidatePath('/users');
    revalidatePath('/roles');
  }, `${roleLabel(role)} ${grant ? 'given' : 'removed'}`);
}

/** Emails a console user a link and code to set their password (or choose a new one). */
export async function sendPasswordEmail(user: string): Promise<ActionResult> {
  if (!userId.safeParse(user).success) return { ok: false, error: 'Unknown user.' };
  return runAction(async () => {
    await consoleUsersCall({ action: 'password_email', userId: user, consoleUrl: await consoleOrigin() });
    revalidatePath('/users');
  }, 'Password email sent');
}

/** Disables (ends their sessions; a reason is required) or enables a console user. */
export async function setConsoleUserStatus(user: string, status: 'active' | 'disabled', reason?: string): Promise<ActionResult> {
  if (!userId.safeParse(user).success) return { ok: false, error: 'Unknown user.' };
  return runAction(async () => {
    await rpc('ops_console_user_update', { p_user: user, p_status: status, p_reason: reason ?? null });
    revalidatePath('/users');
  }, status === 'disabled' ? 'Disabled and signed out' : 'Enabled');
}

export async function renameConsoleUser(user: string, name: string): Promise<ActionResult> {
  const clean = name.trim();
  if (!userId.safeParse(user).success) return { ok: false, error: 'Unknown user.' };
  if (!clean || clean.length > 60) return { ok: false, error: 'Enter a name of up to 60 characters.' };
  return runAction(async () => {
    await rpc('ops_console_user_update', { p_user: user, p_name: clean });
    revalidatePath('/users');
  }, 'Name saved');
}
