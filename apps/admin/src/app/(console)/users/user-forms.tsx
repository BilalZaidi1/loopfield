'use client';

import { useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { RoleDef } from '@/lib/types';
import { ActionButton, Modal, toast } from '@/components/client';
import { Banner, Button, inputClass } from '@/components/ui';
import { addConsoleUser, renameConsoleUser, setConsoleRole } from './actions';

/** "Add a user": a console account of its own, with roles from the ones you may give. */
export function AddUser({ roles }: { roles: RoleDef[] }) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const reset = () => { setName(''); setEmail(''); setPicked([]); setError(null); };
  const submit = () =>
    start(async () => {
      setError(null);
      const r = await addConsoleUser({ name, email, roles: picked });
      if (!r.ok) { setError(r.error); return; }
      setOpen(false);
      reset();
      toast(r.message ?? 'Added');
      router.refresh();
    });
  if (!roles.length) return null;
  return (
    <>
      <Button onClick={() => setOpen(true)} arrow>Add a user</Button>
      <Modal open={open} onClose={() => !pending && setOpen(false)} title="Add a console user">
        <p className="type-body text-muted">
          They get an account of their own and an email to set their password, then set up an authenticator app. Use their work address: an
          address that already has a Loopfield app account cannot be used.
        </p>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-name`} className="type-label">Name</label>
            <input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required autoComplete="off" className={inputClass} />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-email`} className="type-label">Email</label>
            <input id={`${id}-email`} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="off" className={inputClass} />
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="type-label mb-1">Roles</legend>
            {roles.map((r) => (
              <label key={r.key} className="flex items-start gap-3 type-body">
                <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--lf-primary-fill)]" checked={picked.includes(r.key)}
                  onChange={(e) => setPicked((p) => (e.target.checked ? [...p, r.key] : p.filter((k) => k !== r.key)))} />
                <span>
                  <span className="font-semibold">{r.label}</span>
                  {r.description ? <span className="block type-caption text-muted">{r.description}</span> : null}
                </span>
              </label>
            ))}
          </fieldset>
          {error ? <Banner tone="danger" text={error} /> : null}
          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            <Button type="submit" arrow disabled={pending || !name.trim() || !email.trim() || !picked.length}>{pending ? 'Adding…' : 'Add and send email'}</Button>
            <Button type="button" variant="ghost" disabled={pending} onClick={() => { setOpen(false); reset(); }}>Cancel</Button>
          </div>
        </form>
      </Modal>
    </>
  );
}

/** Give one more role (only roles within your own permissions are offered). */
export function GrantRole({ userId, name, existing, roles }: { userId: string; name: string; existing: string[]; roles: RoleDef[] }) {
  const options = roles.filter((r) => !existing.includes(r.key));
  const [key, setKey] = useState<string>(options.find((r) => r.key !== 'admin')?.key ?? options[0]?.key ?? '');
  const role = options.find((r) => r.key === key);
  if (!options.length || !role) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label={`Role to give ${name}`} value={key} onChange={(e) => setKey(e.target.value)}
        className="border border-line-strong focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary rounded-md px-2 min-h-9 type-label bg-surface text-ink">
        {options.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
      </select>
      <ActionButton
        label="Give"
        size="sm"
        variant="secondary"
        requireReason={false}
        confirmPhrase={key === 'admin' ? name : undefined}
        title={`Give ${role.label} to ${name}?`}
        description={role.description || `${role.permissions.length} permissions.`}
        action={() => setConsoleRole(userId, key, true)}
      />
    </div>
  );
}

export function RenameUser({ userId, name }: { userId: string; name: string }) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      setError(null);
      const r = await renameConsoleUser(userId, value);
      if (!r.ok) { setError(r.error); return; }
      setOpen(false);
      toast(r.message ?? 'Saved');
      router.refresh();
    });
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => { setValue(name); setError(null); setOpen(true); }}>Rename</Button>
      <Modal open={open} onClose={() => !pending && setOpen(false)} title={`Rename ${name}`}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-name`} className="type-label">Name</label>
            <input id={`${id}-name`} value={value} onChange={(e) => setValue(e.target.value)} maxLength={60} required autoFocus className={inputClass} />
          </div>
          {error ? <Banner tone="danger" text={error} /> : null}
          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            <Button type="submit" disabled={pending || !value.trim() || value.trim() === name}>{pending ? 'Saving…' : 'Save'}</Button>
            <Button type="button" variant="ghost" disabled={pending} onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
