import type { Metadata } from 'next';
import Link from 'next/link';
import { Banner } from '@/components/ui';
import { CodeForm, LinkForm } from './welcome-forms';

export const metadata: Metadata = { title: 'Set your password' };

/**
 * Where set-password and reset emails lead: the button's link (checked only when the person presses Continue, so a
 * mail scanner opening it uses nothing up), or the code from the email typed by hand.
 */
export default async function WelcomePage({ searchParams }: { searchParams: Promise<{ token_hash?: string; email?: string; sent?: string }> }) {
  const { token_hash: tokenHash, email, sent } = await searchParams;
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="type-title">Set your password</h1>
        <p className="type-body text-muted">
          {tokenHash ? 'Continue to choose a password for your console account.' : 'Enter the code from the email to choose a password for your console account.'}
        </p>
      </div>
      {sent ? <Banner tone="info" text="If that address belongs to a console account, a code is on its way. It can take a minute to arrive." /> : null}
      {tokenHash ? <LinkForm tokenHash={tokenHash} /> : null}
      {tokenHash ? <p className="type-label text-muted">Or enter the code from the email</p> : null}
      <CodeForm email={email ?? ''} autoFocus={!tokenHash} />
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <Link href="/forgot" className="type-label text-primary hover:underline">Send me a new code</Link>
        <Link href="/sign-in" className="type-label text-primary hover:underline">Back to sign in</Link>
      </div>
    </>
  );
}
