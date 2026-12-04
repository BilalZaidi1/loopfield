import type { SupabaseClient } from '@supabase/supabase-js';
import { pgArray, type Sql } from '../clients.ts';
import { consoleInviteEmail, consolePasswordEmail, sha256Hex, type EmailMessage } from '../email.ts';
import type { ServerEnv } from '../env.ts';
import { HttpError, isUuid } from '../http.ts';

/**
 * Console users (back-office accounts, never runner accounts): adding one, and the emails that let them set or
 * reset their password. The database decides who may do what (internal.console_invite and friends, with the
 * caller's verified id and MFA level); this module only talks to Supabase Auth and sends the email.
 */

/** The Auth admin calls needed here: supabase-js in the edge function, a stand-in in tests. */
export interface ConsoleAuthAdmin {
  /** Creates a confirmed user without a password. */
  createUser(p: { email: string; userMetadata: Record<string, unknown>; appMetadata: Record<string, unknown> }): Promise<{ id: string }>;
  deleteUser(id: string): Promise<void>;
  /** A one-time password link for an existing user: the hashed token the console verifies, and the code typed by hand. */
  recoveryLink(email: string): Promise<{ tokenHash: string; code: string }>;
}

export interface ConsoleDeps {
  sql: Sql;
  env: ServerEnv;
  auth: ConsoleAuthAdmin;
  send: (m: EmailMessage) => Promise<{ id: string }>;
  report?: (err: unknown, context: Record<string, string>) => void;
}

/** The signed-in caller: their id and the MFA level of the session (aal2 after an authenticator code). */
export interface Caller {
  id: string;
  aal: string | null;
}

export function supabaseAuthAdmin(client: SupabaseClient): ConsoleAuthAdmin {
  return {
    async createUser({ email, userMetadata, appMetadata }) {
      const { data, error } = await client.auth.admin.createUser({ email, email_confirm: true, user_metadata: userMetadata, app_metadata: appMetadata });
      if (error || !data?.user) throw new HttpError(409, 'create_failed', 'The account could not be created. The address may already be in use.');
      return { id: data.user.id };
    },
    async deleteUser(id) {
      const { error } = await client.auth.admin.deleteUser(id);
      if (error) throw error;
    },
    async recoveryLink(email) {
      const { data, error } = await client.auth.admin.generateLink({ type: 'recovery', email });
      const props = data?.properties;
      if (error || !props?.hashed_token || !props.email_otp) throw new Error(`recovery link failed: ${error?.message ?? 'no token'}`);
      return { tokenHash: props.hashed_token, code: props.email_otp };
    }
  };
}

/** The MFA level of a JWT that Supabase Auth has already verified (requireUser). */
export function jwtAal(jwt: string): string | null {
  try {
    const part = jwt.split('.')[1] ?? '';
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='));
    const aal = (JSON.parse(json) as { aal?: unknown }).aal;
    return typeof aal === 'string' ? aal : null;
  } catch {
    return null;
  }
}

/**
 * Where the console lives, for links in these emails: CONSOLE_URL when set, otherwise the address a signed-in
 * console sent (https, or http on this machine). The public "Forgot password?" request never chooses it.
 */
export function consoleBase(env: ServerEnv, requested: unknown, allowRequested: boolean): string | null {
  if (env.CONSOLE_URL) return env.CONSOLE_URL;
  if (!allowRequested || typeof requested !== 'string') return null;
  const m = /^(https:\/\/[a-z0-9.-]+(?::\d{1,5})?|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?)\/?$/i.exec(requested.trim());
  return m ? m[1]!.toLowerCase() : null;
}

export const welcomeLink = (base: string | null, tokenHash: string) =>
  base ? `${base}/welcome?token_hash=${encodeURIComponent(tokenHash)}&type=recovery` : null;

type InviteRow = { token: string; email: string; name: string; role_labels: string[] | null; invited_by: string | null };

/** The database's refusals (written for people) become 4xx answers the console can show as they are. */
const REFUSALS: Record<string, [number, string]> = {
  '42501': [403, 'forbidden'], '22023': [422, 'rejected'], '23505': [409, 'conflict'], 'P0002': [404, 'not_found'], 'P0429': [429, 'rate_limited']
};
async function db<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    const refusal = REFUSALS[(e as { code?: string }).code ?? ''];
    if (refusal) throw new HttpError(refusal[0], refusal[1], (e as Error).message);
    throw e;
  }
}

/** Adds a console user and emails them a link and code to set their password. */
export async function inviteConsoleUser(
  d: ConsoleDeps,
  caller: Caller,
  body: { email?: unknown; name?: unknown; roles?: unknown; consoleUrl?: unknown }
): Promise<{ userId: string; emailed: boolean }> {
  const roles = Array.isArray(body.roles) ? body.roles.filter((r): r is string => typeof r === 'string').slice(0, 20) : [];
  const [row] = await db(() => d.sql`
    select internal.console_invite(${caller.id}::uuid, ${caller.aal}, ${String(body.email ?? '')}, ${String(body.name ?? '')}, ${pgArray(roles)}::text[]) as r`);
  const inv = row!.r as InviteRow;
  const { id: userId } = await d.auth.createUser({
    email: inv.email,
    userMetadata: { console_invite: inv.token },
    appMetadata: { loopfield_account: 'console' }
  });
  // internal.handle_new_user turns the account into a console user only for this token and address. If it did not,
  // the account must not stay behind as a runner.
  const [made] = await d.sql`
    select 1 from internal.console_users c join internal.console_invites i on i.used_by = c.user_id
     where c.user_id = ${userId} and i.token = ${inv.token}`;
  if (!made) {
    await d.auth.deleteUser(userId).catch((e) => d.report?.(e, { step: 'remove_unlinked_user' }));
    throw new Error('the new account was not linked to its console invitation');
  }
  try {
    const link = await d.auth.recoveryLink(inv.email);
    await d.sql`update internal.console_users set password_email_at = now() where user_id = ${userId}`;
    const content = consoleInviteEmail(d.env.APP_NAME, {
      name: inv.name, invitedBy: inv.invited_by, roles: inv.role_labels ?? [], url: welcomeLink(consoleBase(d.env, body.consoleUrl, true), link.tokenHash), code: link.code
    });
    await d.send({ to: inv.email, ...content, tag: 'console_invite', idempotencyKey: `console-${await sha256Hex(link.tokenHash)}` });
    return { userId, emailed: true };
  } catch (e) {
    // The account exists either way; "Send password email" on the Users page tries again.
    d.report?.(e, { step: 'invite_email' });
    return { userId, emailed: false };
  }
}

/** A set-password (never signed in) or reset email for a console user, sent from the Users page. */
export async function sendConsolePasswordEmail(d: ConsoleDeps, caller: Caller, body: { userId?: unknown; consoleUrl?: unknown }): Promise<void> {
  const target = body.userId;
  if (!isUuid(target)) throw new HttpError(400, 'invalid_user');
  const [row] = await db(() => d.sql`select internal.console_password_target(${caller.id}::uuid, ${caller.aal}, ${target}::uuid) as r`);
  const t = row!.r as { email: string; name: string; first: boolean };
  const link = await d.auth.recoveryLink(t.email);
  const content = consolePasswordEmail(d.env.APP_NAME, { name: t.name, url: welcomeLink(consoleBase(d.env, body.consoleUrl, true), link.tokenHash), code: link.code, first: t.first });
  await d.send({ to: t.email, ...content, tag: 'console_password', idempotencyKey: `console-${await sha256Hex(link.tokenHash)}` });
}

/**
 * "Forgot password?" on the console's sign-in page. Sends a reset email only to an active console user (at most once
 * a minute and ten times a day); the answer is the same whether or not the address belongs to one.
 */
export async function forgotConsolePassword(d: ConsoleDeps, body: { email?: unknown }): Promise<void> {
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  if (!email || email.length > 254) return;
  const [row] = await d.sql`select internal.console_forgot_target(${email}) as r`;
  const t = row?.r as { email: string; name: string } | null | undefined;
  if (!t) return;
  const link = await d.auth.recoveryLink(t.email);
  const content = consolePasswordEmail(d.env.APP_NAME, { name: t.name, url: welcomeLink(consoleBase(d.env, null, false), link.tokenHash), code: link.code, first: false });
  await d.send({ to: t.email, ...content, tag: 'console_password', idempotencyKey: `console-${await sha256Hex(link.tokenHash)}` });
}
