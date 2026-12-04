import type { Metadata } from 'next';
import Link from 'next/link';
import { isPermission, PERMISSION_LABEL } from '@/lib/roles';
import { signOut } from '../actions';

export const metadata: Metadata = { title: 'No access' };

const REASONS: Record<string, { title: string; body: string }> = {
  runner: {
    title: 'Console accounts only',
    body: 'This is a Loopfield app account. Runners use the app; the console needs a console account of its own. Ask an admin to add you on Users.'
  },
  disabled: { title: 'Account disabled', body: 'Your console account is disabled. Ask an admin if you need it again.' },
  'no-role': { title: 'No role yet', body: 'Your console account has no role. Ask an admin to give you one on Users.' }
};

export default async function NoAccess({ searchParams }: { searchParams: Promise<{ permission?: string; reason?: string }> }) {
  const { permission, reason } = await searchParams;
  const needed = permission && isPermission(permission) ? PERMISSION_LABEL[permission] : null;
  const why = REASONS[reason ?? ''] ?? REASONS['no-role']!;
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="type-title">{needed ? 'Not part of your role' : why.title}</h1>
        <p className="type-body text-muted">
          {needed ? `This page needs the “${needed}” permission. Ask an admin to give you a role that includes it (Users, or Roles and permissions).` : why.body}
        </p>
      </div>
      <div className="flex flex-wrap gap-3">
        {needed ? <Link href="/overview" className="type-label text-primary hover:underline">Back to overview</Link> : null}
        <form action={signOut}>
          <button type="submit" className="type-label text-primary hover:underline">Sign out</button>
        </form>
      </div>
    </>
  );
}
