import type { Metadata } from 'next';
import Link from 'next/link';
import { requirePermission } from '@/lib/auth';
import { getRbac } from '@/lib/data';
import { rpc } from '@/lib/rpc';
import { viewerTimeZone } from '@/lib/tz';
import { dateTime, relativeTime } from '@/lib/format';
import type { ConsoleUser, RoleDef } from '@/lib/types';
import { ActionButton } from '@/components/client';
import { Avatar, Badge, Card, EmptyState, PageHeader, Table } from '@/components/ui';
import { sendPasswordEmail, setConsoleRole, setConsoleUserStatus } from './actions';
import { AddUser, GrantRole, RenameUser } from './user-forms';

export const metadata: Metadata = { title: 'Users' };

/**
 * People who can sign in to the console. Console users are accounts of their own, added here; runner accounts from
 * the app never hold a role.
 */
export default async function UsersPage() {
  const ctx = await requirePermission('staff');
  const [users, tz, rbac] = await Promise.all([rpc<ConsoleUser[]>('ops_console_users'), viewerTimeZone(), getRbac()]);
  const label = (key: string) => rbac.roles.find((r) => r.key === key)?.label ?? key;
  // The roles you may give: admins any; everyone else only roles within their own permissions, never admin.
  const isAdmin = ctx.roles.includes('admin');
  const mine: readonly string[] = ctx.permissions;
  const grantable: RoleDef[] = rbac.roles.filter((r) => isAdmin || (r.key !== 'admin' && r.permissions.every((p) => mine.includes(p))));
  const active = users.filter((u) => u.status === 'active');
  const disabled = users.filter((u) => u.status !== 'active');

  const row = (u: ConsoleUser) => (
    <tr key={u.user_id} className={u.status === 'active' ? undefined : 'opacity-70'}>
      <td>
        <div className="flex items-center gap-2">
          <Avatar name={u.name} size={32} />
          <div className="leading-tight min-w-0">
            <div className="font-semibold">{u.name}{u.is_self ? <span className="type-caption text-muted"> (you)</span> : null}</div>
            <div className="type-caption text-muted truncate">{u.email ?? 'No email'}</div>
          </div>
        </div>
      </td>
      <td>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-1.5">
            {u.roles.length ? u.roles.map((r) => (
              <span key={r} className="inline-flex items-center gap-1">
                <Badge label={label(r)} tone={r === 'admin' ? 'title' : 'info'} />
                {u.can_manage && grantable.some((g) => g.key === r) && !(u.is_self && r === 'admin') ? (
                  <ActionButton label="Remove" size="sm" variant="ghost" requireReason={false}
                    confirmPhrase={r === 'admin' ? u.name : undefined}
                    title={`Remove ${label(r)} from ${u.name}?`}
                    action={setConsoleRole.bind(null, u.user_id, r, false)} />
                ) : null}
              </span>
            )) : <span className="type-caption text-muted">No role: they cannot use the console yet</span>}
          </div>
          {u.can_manage && u.status === 'active' && !u.roles.includes('admin') ? <GrantRole userId={u.user_id} name={u.name} existing={u.roles} roles={grantable} /> : null}
        </div>
      </td>
      <td>
        {u.status !== 'active' ? <Badge label="Disabled" tone="danger" />
          : u.mfa_enabled ? <Badge label="Set up" tone="success" icon="lock" />
          : <Badge label="Not set up" tone="warning" />}
      </td>
      <td className="whitespace-nowrap">
        {u.last_sign_in_at ? <span title={dateTime(u.last_sign_in_at, tz ?? 'UTC')}>{relativeTime(u.last_sign_in_at)}</span> : <Badge label="Never signed in" tone="muted" />}
        {u.password_email_at ? <div className="type-caption text-muted" title={dateTime(u.password_email_at, tz ?? 'UTC')}>Password email {relativeTime(u.password_email_at)}</div> : null}
      </td>
      <td>
        {u.can_manage ? (
          <div className="flex flex-wrap justify-end gap-1">
            <RenameUser userId={u.user_id} name={u.name} />
            {u.status === 'active' ? (
              <ActionButton label="Send password email" size="sm" variant="ghost" requireReason={false}
                title={`Email ${u.name} a password link?`}
                description={u.last_sign_in_at
                  ? 'They get a link and a code to choose a new password. Their current password works until they do.'
                  : 'They get a new link and code to set their password; older ones stop working.'}
                confirmLabel="Send"
                action={sendPasswordEmail.bind(null, u.user_id)} />
            ) : null}
            {u.is_self ? null : u.status === 'active' ? (
              <ActionButton label="Disable" size="sm" variant="danger"
                title={`Disable ${u.name}?`}
                description="They are signed out everywhere and cannot sign in to the console until enabled again. Their roles stay for when they come back."
                confirmLabel="Disable"
                action={setConsoleUserStatus.bind(null, u.user_id, 'disabled')} />
            ) : (
              <ActionButton label="Enable" size="sm" variant="secondary" requireReason={false}
                title={`Enable ${u.name}?`} description="They can sign in again with the roles they had." confirmLabel="Enable"
                action={setConsoleUserStatus.bind(null, u.user_id, 'active')} />
            )}
          </div>
        ) : null}
      </td>
    </tr>
  );

  return (
    <>
      <PageHeader
        title="Users"
        description={<>People who can sign in to this console. Each has a console account of their own: runners from the app never get a role here. What each role can do is set on <Link href="/roles" className="text-primary font-semibold">Roles and permissions</Link>. Every change is audited.</>}
        actions={<AddUser roles={grantable} />}
      />
      <Card title={`Console users (${active.length})`}>
        {active.length ? <Table head={['User', 'Roles', 'Two-step sign-in', 'Last sign-in', '']}>{active.map(row)}</Table>
          : <EmptyState title="No active console users" />}
      </Card>
      {disabled.length ? (
        <Card title={`Disabled (${disabled.length})`}>
          <Table head={['User', 'Roles', 'Status', 'Last sign-in', '']}>{disabled.map(row)}</Table>
        </Card>
      ) : null}
    </>
  );
}
