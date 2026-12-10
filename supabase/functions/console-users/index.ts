import {
  forgotConsolePassword,
  inviteConsoleUser,
  jwtAal,
  sendConsolePasswordEmail,
  supabaseAuthAdmin,
  type Caller,
  type ConsoleDeps
} from '../_shared/api/consoleUsers.ts';
import { requireUser, serviceClient } from '../_shared/clients.ts';
import { serve } from '../_shared/deno.ts';
import { sendEmail } from '../_shared/email.ts';
import { HttpError, json, readJson, requireMethod } from '../_shared/http.ts';

// Console users (back-office accounts), called by the console's server:
//   POST {action: 'invite', email, name, roles, consoleUrl}   add a console user and email them a set-password link
//   POST {action: 'password_email', userId, consoleUrl}       send a console user a set-password or reset email
//   POST {action: 'forgot', email}                            "Forgot password?" on the sign-in page (no session)
// The first two need a console user's session; the database checks the users permission and an MFA-verified session.
serve('console-users', async (req, rt) => {
  requireMethod(req, 'POST');
  const { body } = await readJson<Record<string, unknown>>(req, 4_000);
  const deps: ConsoleDeps = {
    sql: rt.sql,
    env: rt.env,
    auth: supabaseAuthAdmin(serviceClient(rt.env)),
    send: (m) => sendEmail(rt.env, m),
    report: (err, context) => rt.report(err, { action: String(body.action), ...context })
  };
  if (body.action === 'forgot') {
    // Same answer whatever happens, so nobody learns which addresses belong to console users.
    await forgotConsolePassword(deps, body).catch((e) => rt.report(e, { action: 'forgot' }));
    return json({ ok: true });
  }
  const { userId, jwt } = await requireUser(req, rt.env);
  const caller: Caller = { id: userId, aal: jwtAal(jwt) };
  switch (body.action) {
    case 'invite':
      return json(await inviteConsoleUser(deps, caller, body));
    case 'password_email':
      await sendConsolePasswordEmail(deps, caller, body);
      return json({ ok: true });
    default:
      throw new HttpError(400, 'unknown_action');
  }
});
