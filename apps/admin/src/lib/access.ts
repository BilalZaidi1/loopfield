import type { Permission } from '@/lib/roles';

/**
 * Who may use the console. Console users are accounts of their own (internal.console_users); runner accounts from the
 * app never get in, whatever they once held.
 */
export interface WhoAmI {
  user_id: string;
  /** console: a back-office account; runner: an app account, which cannot use the console. */
  kind?: 'console' | 'runner';
  name?: string;
  display_name?: string;
  email?: string | null;
  status: string;
  roles: string[];
  role_labels?: string[];
  permissions?: Permission[];
  require_mfa: boolean;
}

/** Why the console turned someone away (shown on /no-access). */
export type NoAccessReason = 'runner' | 'disabled' | 'no-role';

/** Whether the console lets this account in, and if not, why. */
export function accessProblem(who: WhoAmI | null): NoAccessReason | null {
  if (!who || who.kind !== 'console') return 'runner';
  if (who.status !== 'active') return 'disabled';
  if (who.roles.length === 0) return 'no-role';
  return null;
}

/** Whether Supabase Auth marks an account as a console account (app_metadata, set when a console user is created). */
export function isConsoleAccount(appMetadata: unknown): boolean {
  return (appMetadata as { loopfield_account?: unknown } | null | undefined)?.loopfield_account === 'console';
}
