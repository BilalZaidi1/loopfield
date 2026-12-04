import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { identify, resetAnalytics, setAnalyticsConsent } from '@/lib/analytics';
import { queryClient } from '@/lib/query';
import { log } from '@/lib/log';
import { clearChatOnPhone } from '@/chat/store';
import { purchasesLogIn, purchasesLogOut } from '@/billing/purchases';
import { clearHealthCache } from '@/health/cache';
import { clearRunningToolsOnPhone } from '@/lib/runningCleanup';
import { unregisterPushToken } from '@/notifications/push';

export interface Profile {
  id: string;
  handle: string;
  display_name: string;
  bio: string | null;
  avatar_path: string | null;
  /** What avatar_path shows: a photo or a cartoon (saved as an image); null before either was chosen. */
  avatar_kind?: 'photo' | 'cartoon' | null;
  /** The cartoon's parts, to edit it later. */
  avatar_style?: unknown;
  /** The last photo uploaded, to switch back from a cartoon. */
  avatar_photo_path?: string | null;
  /** Loopfield's playing area the phone found the runner in (set only by "Use my location"). */
  district_id: string | null;
  /** Where the runner runs: a city name and an ISO country code, shown with the profile. */
  city_label: string | null;
  country_code?: string | null;
  visibility: 'public' | 'private';
  discoverable: boolean;
  status: string;
  /** When the status last changed, for example when a suspension started. */
  status_changed_at?: string | null;
  onboarding_completed_at: string | null;
}

export interface Settings {
  messages_from: 'mutual' | 'followers' | 'nobody';
  default_post_audience: 'only_me' | 'followers' | 'public';
  full_private_mode: boolean;
  units: 'metric' | 'imperial';
  analytics_enabled: boolean;
  territory_competition_enabled: boolean;
  speed_competition_enabled: boolean;
  selected_competition_id: string | null;
  /** The runner's neighbourhood: only they can read it; shown on the profile when show_area is on. */
  area_label?: string | null;
  show_area?: boolean;
  /** Running features (R2): counted in runners out right now (on), and live runs with friends (off). */
  running_now_counted?: boolean;
  friends_live_mode?: 'off' | 'chosen' | 'all';
  /** Chat: share when you have read messages (and see others'), and when you are typing. */
  chat_read_receipts?: boolean;
  chat_typing?: boolean;
}

/**
 * A back-office (console) account: console users have accounts of their own and never use the app. Supabase Auth
 * marks them in app_metadata when the back office creates them.
 */
export function isConsoleAccount(session: Session | null): boolean {
  return (session?.user.app_metadata as { loopfield_account?: unknown } | undefined)?.loopfield_account === 'console';
}

interface SessionState {
  session: Session | null;
  userId: string | null;
  profile: Profile | null;
  settings: Settings | null;
  /** Signed in with a console account, which cannot use the app (the root layout says so and offers to sign out). */
  consoleAccount: boolean;
  loading: boolean;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<SessionState | null>(null);

/** The account status (a suspension from the back office) is read again on returning to the foreground, at most this often. */
const ACCESS_REFRESH_MS = 60_000;

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(true);
  const accessReadAt = useRef(0);

  /** The account's status (a suspension from the back office). */
  const loadAccess = useCallback(async () => {
    const { data, error } = await supabase().rpc('ops_whoami');
    if (error) return log.warn(`access load failed: ${error.message}`);
    const who = data as { status?: unknown } | null;
    accessReadAt.current = Date.now();
    const status = typeof who?.status === 'string' ? who.status : null;
    if (status) setProfile((cur) => (cur && cur.status !== status ? { ...cur, status } : cur));
  }, []);

  const loadUser = useCallback(async (s: Session | null) => {
    // A console account has no runner profile to load: the root layout explains and offers to sign out.
    if (!s || isConsoleAccount(s)) {
      setProfile(null);
      setSettings(null);
      return;
    }
    const sb = supabase();
    const [p, st] = await Promise.all([
      sb.from('profiles').select('*').eq('id', s.user.id).single(),
      sb.from('user_settings').select('*').eq('user_id', s.user.id).single()
    ]);
    if (p.error) log.error('profile load failed', p.error);
    setProfile((p.data as Profile) ?? null);
    setSettings((st.data as Settings) ?? null);
    accessReadAt.current = Date.now();
    const consent = Boolean((st.data as Settings | null)?.analytics_enabled);
    await setAnalyticsConsent(consent);
    if (consent) identify(s.user.id, { platform: 'mobile' });
    void purchasesLogIn(s.user.id);
  }, []);

  useEffect(() => {
    let mounted = true;
    const sb = supabase();
    sb.auth.getSession().then(async ({ data }) => {
      if (!mounted) return;
      setSession(data.session);
      await loadUser(data.session).catch((e) => log.error('session load', e));
      setLoading(false);
    });
    const { data: sub } = sb.auth.onAuthStateChange((event, s) => {
      setSession(s);
      // Token refreshes and an authenticator code (the session moves to aal2) keep the same user; only
      // identity changes reload the profile. Reloading would also reset the screen the person is on.
      if (event === 'TOKEN_REFRESHED' || event === 'INITIAL_SESSION' || event === 'MFA_CHALLENGE_VERIFIED') return;
      setLoading(true);
      void loadUser(s)
        .catch((e) => log.error('session change', e))
        .finally(() => setLoading(false));
    });
    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, [loadUser]);

  // A suspension from the back office reaches an open app when it returns to the foreground.
  const signedIn = Boolean(session) && !isConsoleAccount(session);
  useEffect(() => {
    if (!signedIn) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && Date.now() - accessReadAt.current > ACCESS_REFRESH_MS) void loadAccess();
    });
    return () => sub.remove();
  }, [signedIn, loadAccess]);

  const refresh = useCallback(async () => {
    await loadUser(session);
  }, [loadUser, session]);

  /** Sign-out clears every identity-bound client and the on-device health cache (FR51). */
  const signOut = useCallback(async () => {
    await unregisterPushToken().catch(() => {});
    await clearChatOnPhone().catch(() => {});
    await purchasesLogOut().catch(() => {});
    await clearHealthCache().catch((e) => log.error('health cache clear failed', e));
    await clearRunningToolsOnPhone().catch(() => {});
    resetAnalytics();
    queryClient.clear();
    await supabase().auth.signOut();
  }, []);

  const consoleAccount = isConsoleAccount(session);
  const value = useMemo<SessionState>(
    () => ({ session, userId: session?.user.id ?? null, profile, settings, consoleAccount, loading, refresh, signOut }),
    [session, profile, settings, consoleAccount, loading, refresh, signOut]
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession outside SessionProvider');
  return v;
}

export function useUnits(): 'metric' | 'imperial' {
  return useSession().settings?.units ?? 'metric';
}
