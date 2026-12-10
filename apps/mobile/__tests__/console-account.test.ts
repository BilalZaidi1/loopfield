import type { Session } from '@supabase/supabase-js';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

jest.mock('@/lib/supabase', () => ({ supabase: jest.fn() }));
jest.mock('@/lib/analytics', () => ({ identify: jest.fn(), resetAnalytics: jest.fn(), setAnalyticsConsent: jest.fn() }));
jest.mock('@/chat/store', () => ({ clearChatOnPhone: jest.fn() }));
jest.mock('@/billing/purchases', () => ({ purchasesLogIn: jest.fn(), purchasesLogOut: jest.fn() }));
jest.mock('@/health/cache', () => ({ clearHealthCache: jest.fn() }));
jest.mock('@/lib/runningCleanup', () => ({ clearRunningToolsOnPhone: jest.fn() }));
jest.mock('@/notifications/push', () => ({ unregisterPushToken: jest.fn() }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { isConsoleAccount } = require('@/state/session') as typeof import('@/state/session');

const session = (appMetadata: Record<string, unknown>) => ({ user: { id: 'u', app_metadata: appMetadata } }) as unknown as Session;

describe('console accounts are not runner accounts', () => {
  it('recognises a back-office account from the mark Supabase Auth carries', () => {
    expect(isConsoleAccount(session({ provider: 'email', loopfield_account: 'console' }))).toBe(true);
    expect(isConsoleAccount(session({ provider: 'email' }))).toBe(false);
    expect(isConsoleAccount(null)).toBe(false);
  });

  it('has no operator tools left in the app', () => {
    const root = join(__dirname, '..');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name)) files.push(path);
      }
    };
    walk(join(root, 'app'));
    walk(join(root, 'src'));
    const offenders = files.filter((f) => !f.endsWith('database.types.ts') && /\bops_(?!whoami)[a-z_]+|['"]\/ops\b|features\/ops/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
