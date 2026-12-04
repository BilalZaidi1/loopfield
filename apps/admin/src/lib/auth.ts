import 'server-only';
import { cache } from 'react';
import { redirect } from 'next/navigation';
import { supabaseServer } from '@/lib/supabase/server';
import { rpc } from '@/lib/rpc';
import { fixturesEnabled } from '@/lib/fixtures';
import { hasPermission, type Permission } from '@/lib/roles';
import { accessProblem, type WhoAmI } from '@/lib/access';

/** The signed-in console user. Console users are their own accounts, never runner accounts from the app. */
export interface StaffContext {
  userId: string;
  email: string | null;
  name: string;
  roles: string[];
  roleLabels: string[];
  permissions: Permission[];
  requireMfa: boolean;
}

/** Verified JWT claims for this request, or null when signed out. */
export const getClaims = cache(async () => {
  if (fixturesEnabled) return { aal: 'aal2', email: 'bilal@example.test', sub: 'fixture' } as const;
  const sb = await supabaseServer();
  const { data } = await sb.auth.getClaims();
  return data?.claims ?? null;
});

/** The signed-in account as the database sees it (ops_whoami), once per request. */
export const getWhoAmI = cache(async () => rpc<WhoAmI | null>('ops_whoami'));

/**
 * Gate for every console page: signed in, MFA-verified in this session (aal2), a console account (never a runner
 * account), active and holding at least one role. The database checks roles again on every call; this only
 * decides what to render.
 */
export const requireStaff = cache(async (): Promise<StaffContext> => {
  const claims = await getClaims();
  if (!claims) redirect('/sign-in');
  if (claims.aal !== 'aal2') redirect('/mfa');
  const who = await getWhoAmI();
  const problem = accessProblem(who);
  if (problem || !who) redirect(`/no-access?reason=${problem ?? 'runner'}`);
  return {
    userId: who.user_id,
    email: who.email ?? (typeof claims.email === 'string' ? claims.email : null),
    name: who.name ?? who.display_name ?? 'Console user',
    roles: who.roles,
    roleLabels: who.role_labels ?? who.roles,
    permissions: who.permissions ?? [],
    requireMfa: who.require_mfa
  };
});

/** Page-level permission gate; console users without it see a clear explanation instead of an error. */
export async function requirePermission(permission: Permission): Promise<StaffContext> {
  const ctx = await requireStaff();
  if (!hasPermission(ctx.permissions, permission)) redirect(`/no-access?permission=${permission}`);
  return ctx;
}

/** Whether the signed-in console user holds a permission (the database checks again on every call). */
export function can(ctx: StaffContext, permission: Permission): boolean {
  return hasPermission(ctx.permissions, permission);
}
