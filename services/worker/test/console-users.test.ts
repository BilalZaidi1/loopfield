import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signStandardWebhook } from '../../../packages/core/src/index.ts';
import {
  consoleBase,
  forgotConsolePassword,
  inviteConsoleUser,
  jwtAal,
  sendConsolePasswordEmail,
  type ConsoleAuthAdmin,
  type ConsoleDeps
} from '../../../supabase/functions/_shared/api/consoleUsers.ts';
import { handleAuthEmailHook } from '../../../supabase/functions/_shared/api/webhooks.ts';
import type { EmailMessage } from '../../../supabase/functions/_shared/email.ts';
import { HttpError } from '../../../supabase/functions/_shared/http.ts';
import { createUser, makeCtx, TEST_SECRETS } from './helpers.ts';

const ctx = makeCtx(4);
afterAll(async () => {
  await (ctx.sql as unknown as { end(): Promise<void> }).end();
});

/**
 * Supabase Auth as far as these flows see it: creating a user inserts the auth.users row with its user metadata
 * (so internal.handle_new_user runs as it does in production), then applies app metadata in a second step.
 */
function fakeAuth(opts: { failCreate?: boolean } = {}) {
  const calls = { created: [] as string[], deleted: [] as string[], links: [] as string[] };
  const auth: ConsoleAuthAdmin = {
    async createUser({ email, userMetadata, appMetadata }) {
      if (opts.failCreate) throw new HttpError(409, 'create_failed');
      const id = crypto.randomUUID();
      await ctx.sql`insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values (${id}, ${email}, now(), ${ctx.sql.json(userMetadata as never)})`;
      await ctx.sql`update auth.users set raw_app_meta_data = raw_app_meta_data || ${ctx.sql.json(appMetadata as never)} where id = ${id}`;
      calls.created.push(id);
      return { id };
    },
    async deleteUser(id) {
      calls.deleted.push(id);
      await ctx.sql`delete from auth.users where id = ${id}`;
    },
    async recoveryLink(email) {
      calls.links.push(email);
      return { tokenHash: `hash-${crypto.randomUUID()}`, code: '12345678' };
    }
  };
  return { auth, calls };
}

function deps(auth: ConsoleAuthAdmin, consoleUrl?: string) {
  const sent: EmailMessage[] = [];
  const d: ConsoleDeps = {
    sql: ctx.sql,
    env: { ...ctx.env, CONSOLE_URL: consoleUrl },
    auth,
    send: async (m) => {
      sent.push(m);
      return { id: `email_${sent.length}` };
    }
  };
  return { d, sent };
}

let admin = '';
let lead = '';
beforeAll(async () => {
  admin = await createUser(ctx.sql, 'cu_admin');
  lead = await createUser(ctx.sql, 'cu_lead');
  await ctx.sql`insert into internal.staff_role_defs (key, label, permissions) values ('cu_team_lead', 'Team lead', '{staff,support,users.view}') on conflict do nothing`;
  await ctx.sql`select internal.make_console_user(${admin}, 'Ayesha Admin', array['admin'])`;
  await ctx.sql`select internal.make_console_user(${lead}, 'Lee Lead', array['cu_team_lead'], ${admin})`;
});

describe('adding a console user', () => {
  it('creates a console account, never a runner, and emails a set-password link and code', async () => {
    const { auth, calls } = fakeAuth();
    const { d, sent } = deps(auth);
    const r = await inviteConsoleUser(d, { id: admin, aal: 'aal2' }, {
      email: 'Nadia@Console-Test.example', name: 'Nadia Noor', roles: ['support', 'support'], consoleUrl: 'https://console.example.com/'
    });
    expect(r.emailed).toBe(true);
    const [c] = await ctx.sql`select name, created_by from internal.console_users where user_id = ${r.userId}`;
    expect(c).toMatchObject({ name: 'Nadia Noor', created_by: admin });
    const [p] = await ctx.sql`select count(*)::int as n from public.profiles where id = ${r.userId}`;
    expect(p!.n).toBe(0);
    const roles = await ctx.sql`select role from public.staff_roles where user_id = ${r.userId} and revoked_at is null`;
    expect(roles.map((x) => x.role)).toEqual(['support']);
    const [u] = await ctx.sql`select raw_user_meta_data, raw_app_meta_data from auth.users where id = ${r.userId}`;
    expect(u!.raw_user_meta_data).toEqual({});
    expect(u!.raw_app_meta_data).toMatchObject({ loopfield_account: 'console' });
    expect(calls.links).toEqual(['nadia@console-test.example']);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'nadia@console-test.example', tag: 'console_invite', subject: 'You have been added to the Loopfield console' });
    expect(sent[0]!.text).toContain('Ayesha Admin added you to the Loopfield console as Support.');
    expect(sent[0]!.text).toMatch(/Set your password: https:\/\/console\.example\.com\/welcome\?token_hash=hash-[0-9a-f-]+&type=recovery/);
    expect(sent[0]!.text).toContain('enter this code: 12345678');
    expect(sent[0]!.text).toContain('Runners use the Loopfield app with an account of their own.');
  });

  it('prefers the configured console address over the one the request names', async () => {
    const { auth } = fakeAuth();
    const { d, sent } = deps(auth, 'https://admin.loopfield.example');
    await inviteConsoleUser(d, { id: admin, aal: 'aal2' }, { email: 'omar@console-test.example', name: 'Omar', roles: ['analyst'], consoleUrl: 'https://evil.example' });
    expect(sent[0]!.text).toContain('https://admin.loopfield.example/welcome?token_hash=');
    expect(sent[0]!.text).not.toContain('evil.example');
  });

  it('turns database refusals into answers the console can show', async () => {
    const { auth, calls } = fakeAuth();
    const { d, sent } = deps(auth);
    const refuse = (caller: { id: string; aal: string | null }, body: Record<string, unknown>) =>
      inviteConsoleUser(d, caller, body).then(() => null, (e: HttpError) => [e.status, e.code, e.message]);
    expect(await refuse({ id: admin, aal: 'aal1' }, { email: 'x@console-test.example', name: 'X', roles: ['support'] }))
      .toEqual([403, 'forbidden', 'managing console users needs an MFA-verified session']);
    expect(await refuse({ id: lead, aal: 'aal2' }, { email: 'x@console-test.example', name: 'X', roles: ['admin'] }))
      .toEqual([403, 'forbidden', 'only an admin can grant or remove the Admin role']);
    expect(await refuse({ id: admin, aal: 'aal2' }, { email: 'cu_lead@example.test', name: 'X', roles: ['support'] }))
      .toEqual([409, 'conflict', 'that email address already has a Loopfield account; a console user needs an address of their own']);
    expect(await refuse({ id: admin, aal: 'aal2' }, { email: 'x@console-test.example', name: '', roles: ['support'] }))
      .toEqual([422, 'rejected', 'enter a name of 1 to 60 characters']);
    expect(calls.created).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('removes an account that did not become a console user', async () => {
    // Auth creating the user without the token (as if the metadata were lost) must not leave a runner behind.
    const { auth, calls } = fakeAuth();
    const lossy: ConsoleAuthAdmin = { ...auth, createUser: ({ email, appMetadata }) => auth.createUser({ email, appMetadata, userMetadata: {} }) };
    const { d } = deps(lossy);
    await expect(inviteConsoleUser(d, { id: admin, aal: 'aal2' }, { email: 'lost@console-test.example', name: 'Lost', roles: ['support'] })).rejects.toThrow(
      'not linked to its console invitation'
    );
    expect(calls.deleted).toHaveLength(1);
    const [u] = await ctx.sql`select count(*)::int as n from auth.users where email = 'lost@console-test.example'`;
    expect(u!.n).toBe(0);
  });

  it('keeps the account when the email cannot be sent, so it can be sent again', async () => {
    const { auth } = fakeAuth();
    const { d } = deps(auth);
    d.send = async () => {
      throw new Error('resend down');
    };
    const r = await inviteConsoleUser(d, { id: admin, aal: 'aal2' }, { email: 'later@console-test.example', name: 'Later', roles: ['support'] });
    expect(r.emailed).toBe(false);
    const [c] = await ctx.sql`select count(*)::int as n from internal.console_users where user_id = ${r.userId}`;
    expect(c!.n).toBe(1);
  });
});

describe('password emails', () => {
  it('sends a set-password email to someone who has never signed in, at most once a minute', async () => {
    const { auth } = fakeAuth();
    const { d, sent } = deps(auth);
    const r = await inviteConsoleUser(d, { id: admin, aal: 'aal2' }, { email: 'resend@console-test.example', name: 'Rafi', roles: ['support'] });
    await ctx.sql`update internal.console_users set password_email_at = null where user_id = ${r.userId}`;
    await sendConsolePasswordEmail(d, { id: lead, aal: 'aal2' }, { userId: r.userId, consoleUrl: 'http://localhost:3100' });
    expect(sent.at(-1)).toMatchObject({ to: 'resend@console-test.example', tag: 'console_password', subject: 'Set your password — Loopfield console' });
    expect(sent.at(-1)!.text).toContain('http://localhost:3100/welcome?token_hash=');
    await expect(sendConsolePasswordEmail(d, { id: lead, aal: 'aal2' }, { userId: r.userId })).rejects.toMatchObject({ status: 429, code: 'rate_limited' });
  });

  it('never lets someone send one to an account with more access than theirs', async () => {
    const { auth } = fakeAuth();
    const { d } = deps(auth);
    await expect(sendConsolePasswordEmail(d, { id: lead, aal: 'aal2' }, { userId: admin })).rejects.toMatchObject({ status: 403 });
    await expect(sendConsolePasswordEmail(d, { id: lead, aal: 'aal2' }, { userId: 'nope' })).rejects.toMatchObject({ status: 400 });
  });

  it('"Forgot password?" answers only for console users, with the code and no address taken from the request', async () => {
    const runner = await createUser(ctx.sql, 'cu_runner');
    const { auth, calls } = fakeAuth();
    const { d, sent } = deps(auth);
    await forgotConsolePassword(d, { email: 'cu_runner@example.test' });
    await forgotConsolePassword(d, { email: 'nobody@example.test' });
    expect(sent).toEqual([]);
    await ctx.sql`update internal.console_users set password_email_at = null where user_id = ${lead}`;
    await forgotConsolePassword(d, { email: 'CU_Lead@example.test' });
    expect(calls.links).toEqual(['cu_lead@example.test']);
    expect(sent[0]).toMatchObject({ to: 'cu_lead@example.test', subject: 'Reset your password — Loopfield console' });
    expect(sent[0]!.text).toContain('To continue, open the console, choose "Forgot password?" and then "I have a code", and enter this code: 12345678');
    expect(sent[0]!.text).not.toContain('token_hash');
    await forgotConsolePassword(d, { email: 'cu_lead@example.test' });
    expect(sent).toHaveLength(1);
    expect(runner).toBeTruthy();
  });
});

describe('helpers', () => {
  it('reads the MFA level from a verified JWT', () => {
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    expect(jwtAal(`${b64({ alg: 'HS256' })}.${b64({ sub: 'x', aal: 'aal2' })}.sig`)).toBe('aal2');
    expect(jwtAal('not-a-jwt')).toBeNull();
  });

  it('accepts only an https console address, or this machine', () => {
    expect(consoleBase(ctx.env, 'https://Console.Example.com/', true)).toBe('https://console.example.com');
    expect(consoleBase(ctx.env, 'http://localhost:3100', true)).toBe('http://localhost:3100');
    expect(consoleBase(ctx.env, 'http://console.example.com', true)).toBeNull();
    expect(consoleBase(ctx.env, 'https://console.example.com/welcome', true)).toBeNull();
    expect(consoleBase(ctx.env, 'https://console.example.com', false)).toBeNull();
  });
});

describe('auth emails for console accounts', () => {
  const hook = async (action: string, user: Record<string, unknown>, consoleUrl?: string) => {
    const raw = JSON.stringify({
      user: { id: crypto.randomUUID(), email: 'staff@example.test', ...user },
      email_data: { token: '87654321', token_hash: 'th_abc', redirect_to: '', email_action_type: action, site_url: 'loopfield://' }
    });
    const ts = Math.floor(Date.now() / 1000);
    const id = `wh_${crypto.randomUUID()}`;
    const headers = new Headers({ 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': await signStandardWebhook(raw, id, ts, TEST_SECRETS.authHook) });
    const sent: EmailMessage[] = [];
    await handleAuthEmailHook({ ...ctx.env, CONSOLE_URL: consoleUrl }, raw, headers, async (m) => {
      sent.push(m);
      return { id: 'x' };
    });
    return sent;
  };
  const consoleAccount = { app_metadata: { provider: 'email', loopfield_account: 'console' } };

  it('sends a console account reset to the console, not the app', async () => {
    const [mail] = await hook('recovery', consoleAccount, 'https://admin.loopfield.example');
    expect(mail!.subject).toBe('Reset your password — Loopfield console');
    expect(mail!.text).toContain('https://admin.loopfield.example/welcome?token_hash=th_abc&type=recovery');
    expect(mail!.text).not.toContain('/auth/v1/verify');
    const [codeOnly] = await hook('recovery', consoleAccount);
    expect(codeOnly!.text).toContain('enter this code: 87654321');
  });

  it('tells a console user to contact an admin about a change they did not make', async () => {
    const [mail] = await hook('password_changed_notification', consoleAccount);
    expect(mail!.subject).toBe('Your password was changed — Loopfield console');
    expect(mail!.text).toContain('tell an admin straight away');
    expect(mail!.text).not.toContain('Help in the app');
  });

  it('leaves runner emails as they were', async () => {
    const [mail] = await hook('recovery', { app_metadata: { provider: 'email' } }, 'https://admin.loopfield.example');
    expect(mail!.subject).toBe('Reset your password — Loopfield');
    expect(mail!.text).toContain('/auth/v1/verify?token=th_abc&type=recovery');
  });
});
