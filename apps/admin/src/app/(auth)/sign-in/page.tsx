import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getClaims } from '@/lib/auth';
import { safeNext } from '@/lib/next-path';
import { SignInForm } from './sign-in-form';

export const metadata: Metadata = { title: 'Sign in' };

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const claims = await getClaims();
  if (claims) redirect(claims.aal === 'aal2' ? safeNext(next) ?? '/overview' : `/mfa${next ? `?next=${encodeURIComponent(next)}` : ''}`);
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="type-title">Sign in</h1>
        <p className="type-body text-muted">Use your console account. Accounts from the Loopfield app cannot sign in here.</p>
      </div>
      <SignInForm next={safeNext(next)} />
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <Link href="/forgot" className="type-label text-primary hover:underline">Forgot password?</Link>
        <Link href="/welcome" className="type-label text-primary hover:underline">I have a code</Link>
      </div>
    </>
  );
}
