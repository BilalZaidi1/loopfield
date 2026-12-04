import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getClaims } from '@/lib/auth';
import { supabaseServer } from '@/lib/supabase/server';
import { signOut } from '../../actions';
import { PasswordForm } from '../welcome-forms';

export const metadata: Metadata = { title: 'Choose a password' };

/** After a set-password link or code: an account with an authenticator app confirms its code first (Supabase Auth asks for it). */
export default async function ChoosePasswordPage() {
  const claims = await getClaims();
  if (!claims) redirect('/welcome');
  if (claims.aal !== 'aal2') {
    const sb = await supabaseServer();
    const { data } = await sb.auth.mfa.listFactors();
    if (data?.totp?.some((f) => f.status === 'verified')) redirect('/mfa?next=/welcome/password');
  }
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="type-title">Choose a password</h1>
        <p className="type-body text-muted">
          {claims.aal === 'aal2'
            ? 'Choose a new password for your console account.'
            : 'Choose a password for your console account. Next you will set up an authenticator app, which the console asks for every time you sign in.'}
        </p>
      </div>
      <PasswordForm />
      <form action={signOut}>
        <button type="submit" className="type-label text-primary hover:underline">Cancel</button>
      </form>
    </>
  );
}
