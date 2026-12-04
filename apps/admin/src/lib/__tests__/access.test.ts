import { describe, expect, it } from 'vitest';
import { accessProblem, isConsoleAccount, type WhoAmI } from '../access';
import { PERMISSION_LABEL } from '../roles';

const who = (over: Partial<WhoAmI>): WhoAmI => ({ user_id: 'u', kind: 'console', name: 'Ayesha', status: 'active', roles: ['support'], require_mfa: false, ...over });

describe('console access: console users only, never runner accounts', () => {
  it('lets an active console user with a role in', () => {
    expect(accessProblem(who({}))).toBeNull();
  });
  it('turns away runner accounts from the app, whatever roles they report', () => {
    expect(accessProblem(who({ kind: 'runner', roles: ['admin'] }))).toBe('runner');
    expect(accessProblem(who({ kind: undefined }))).toBe('runner');
    expect(accessProblem(null)).toBe('runner');
  });
  it('turns away disabled console users and those without a role', () => {
    expect(accessProblem(who({ status: 'disabled' }))).toBe('disabled');
    expect(accessProblem(who({ roles: [] }))).toBe('no-role');
  });
  it('reads the console marker Supabase Auth carries in app_metadata', () => {
    expect(isConsoleAccount({ provider: 'email', loopfield_account: 'console' })).toBe(true);
    expect(isConsoleAccount({ provider: 'email' })).toBe(false);
    expect(isConsoleAccount(null)).toBe(false);
    expect(isConsoleAccount(undefined)).toBe(false);
  });
  it('calls the section Users', () => {
    expect(PERMISSION_LABEL.staff).toBe('Users');
  });
});
