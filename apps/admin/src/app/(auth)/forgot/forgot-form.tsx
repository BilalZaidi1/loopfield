'use client';

import { useActionState } from 'react';
import { Banner, Button, inputClass } from '@/components/ui';
import { requestPasswordCode, type FormState } from '../actions';

export function ForgotForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(requestPasswordCode, { error: null });
  return (
    <form action={action} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <label htmlFor="email" className="type-label">Email</label>
        <input id="email" name="email" type="email" autoComplete="email" required autoFocus className={inputClass} />
      </div>
      {state.error ? <Banner tone="danger" text={state.error} /> : null}
      <Button type="submit" arrow disabled={pending}>{pending ? 'Sending…' : 'Send a code'}</Button>
    </form>
  );
}
