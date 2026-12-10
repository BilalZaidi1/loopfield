'use client';

import { useActionState } from 'react';
import { Banner, Button, inputClass } from '@/components/ui';
import { setPassword, verifyPasswordCode, verifyPasswordLink, type FormState } from '../actions';

export function LinkForm({ tokenHash }: { tokenHash: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(verifyPasswordLink, { error: null });
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="token_hash" value={tokenHash} />
      {state.error ? <Banner tone="danger" text={state.error} /> : null}
      <Button type="submit" arrow disabled={pending}>{pending ? 'Checking…' : 'Continue'}</Button>
    </form>
  );
}

export function CodeForm({ email, autoFocus }: { email: string; autoFocus: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(verifyPasswordCode, { error: null });
  return (
    <form action={action} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <label htmlFor="email" className="type-label">Email</label>
        <input id="email" name="email" type="email" autoComplete="email" required defaultValue={email} autoFocus={autoFocus && !email} className={inputClass} />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="code" className="type-label">Code from the email</label>
        <input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]*" maxLength={12} required autoFocus={autoFocus && Boolean(email)}
          className={`${inputClass} text-center tabular tracking-[0.3em] text-[20px] font-bold`} />
      </div>
      {state.error ? <Banner tone="danger" text={state.error} /> : null}
      <Button type="submit" variant="secondary" arrow disabled={pending}>{pending ? 'Checking…' : 'Use this code'}</Button>
    </form>
  );
}

export function PasswordForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(setPassword, { error: null });
  return (
    <form action={action} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <label htmlFor="password" className="type-label">New password</label>
        <input id="password" name="password" type="password" autoComplete="new-password" minLength={10} required autoFocus className={inputClass} />
        <span className="type-caption text-muted">At least 10 characters, with lower and upper case letters and a number.</span>
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="confirm" className="type-label">Type it again</label>
        <input id="confirm" name="confirm" type="password" autoComplete="new-password" minLength={10} required className={inputClass} />
      </div>
      {state.error ? <Banner tone="danger" text={state.error} /> : null}
      <Button type="submit" arrow disabled={pending}>{pending ? 'Saving…' : 'Save password'}</Button>
    </form>
  );
}
