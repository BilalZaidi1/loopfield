import type { Metadata } from 'next';
import Link from 'next/link';
import { ForgotForm } from './forgot-form';

export const metadata: Metadata = { title: 'Forgot password' };

/** Sends a console user a code (and, where the console's address is set, a link) to choose a new password. */
export default function ForgotPage() {
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="type-title">Forgot password</h1>
        <p className="type-body text-muted">Enter your console account&rsquo;s email address and we&rsquo;ll send you a code to choose a new password.</p>
      </div>
      <ForgotForm />
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <Link href="/welcome" className="type-label text-primary hover:underline">I have a code</Link>
        <Link href="/sign-in" className="type-label text-primary hover:underline">Back to sign in</Link>
      </div>
    </>
  );
}
