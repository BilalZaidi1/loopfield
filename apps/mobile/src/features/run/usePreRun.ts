import { useCallback, useState } from 'react';
import { Alert, Linking, Platform } from 'react-native';
import * as Location from 'expo-location';
import { useQuery } from '@tanstack/react-query';
import { ApiError, friendlyError, rpc } from '@/lib/api';
import { isExpoGo } from '@/lib/runtime';
import { useTerritoryRules } from '@/lib/gameRules';
import type { IconName } from '@/components/icons';
import type { RunMode } from '@/recording/db';
import { createSession, discardRun, ensureLocationPermission, startRun } from '@/recording/recorder';
import { retryLivePosition, useLivePosition, type LivePositionState } from '@/lib/livePosition';
import { useCompetition, type Competition, type Season } from '@/state/competition';
import { useEvents, type EventRow } from '@/features/events/api';
import { useSession } from '@/state/session';
import { PAUSED_TEXT, useAppConfig } from '@/lib/appConfig';
import type { LatLng } from '@loopfield/core';
import { routeLine, usePlannedRoutes } from '@/features/plan/api';
import { useMyLiveLinks } from '@/features/live/api';
import type { FollowChoice } from '@/recording/follow';
import { pendingLiveShare, setPendingLiveShare, type LiveKind } from '@/recording/livePush';

/** Runs are recorded only in the phone app; the browser shows the recorder for reference. */
export const BROWSER = Platform.OS === 'web';

/** `reason` says why it is off: Loopfield may not use location, or location is switched off on the phone. */
export type Gps = { state: 'checking' | 'off' | 'weak' | 'good'; accuracy: number | null; reason?: 'permission' | 'services' };

export const RUN_MODES: { value: RunMode; title: string; body: string; icon: IconName }[] = [
  { value: 'private', title: 'Private', body: 'Just for your history. It never claims land or titles and only you see it.', icon: 'lock' },
  { value: 'territory', title: 'Territory', body: 'Close a loop to claim the land inside it.', icon: 'hexagon' },
  { value: 'speed', title: 'Speed', body: 'Race a route for its title.', icon: 'stopwatch' },
  { value: 'territory_speed', title: 'Both', body: 'Claim land and race a route title in one run.', icon: 'bolt' }
];

/** What the GPS pill shows for the phone's live position: only fixes arriving now count, not one it had cached. */
export function gpsFrom(live: LivePositionState, maxAccuracyM: number): Gps {
  if (live.status === 'denied') return { state: 'off', accuracy: null, reason: 'permission' };
  if (live.status === 'off') return { state: 'off', accuracy: null, reason: 'services' };
  if (live.status !== 'live' || !live.position) return { state: 'checking', accuracy: null };
  const acc = live.position.accuracy;
  return { state: acc != null && acc <= maxAccuracyM ? 'good' : 'weak', accuracy: acc };
}

/**
 * GPS readiness before the run (not the recording itself): good, weak, off or still looking. It reads the same
 * fixes that move the map's position dot (`useLivePosition`), so the pill and the dot always agree.
 */
export function useGpsReadiness(enabled: boolean): Gps & { recheck: () => void } {
  const rules = useTerritoryRules();
  const live = useLivePosition(enabled && !BROWSER);
  const gps = BROWSER ? { state: 'checking' as const, accuracy: null } : gpsFrom(live, rules.closureEndpointMaxAccuracyMeters.value);
  const recheck = useCallback(() => retryLivePosition(), []);
  return { ...gps, recheck };
}

/**
 * The recorder's "Allow" or "Turn on": asks for location permission, or (Android) shows the system dialog that
 * switches location on, or opens Loopfield's settings (iPhone), then looks for the phone's position again.
 */
export async function allowLocation(reason: Gps['reason']): Promise<void> {
  if (reason === 'services') {
    if (Platform.OS === 'android') await Location.enableNetworkProviderAsync().catch(() => {});
    else await Linking.openSettings().catch(() => {});
  } else {
    await ensureLocationPermission().catch(() => null);
  }
  retryLivePosition();
}

export function gpsLabel(gps: Gps): string {
  if (BROWSER) return 'Phone app only';
  return gps.state === 'good' ? 'GPS good' : gps.state === 'weak' ? 'GPS weak' : gps.state === 'off' ? 'Location off' : 'Finding GPS…';
}

export function gpsColor(gps: Gps): string {
  if (BROWSER) return '#8A8F9E';
  return gps.state === 'good' ? '#2FB45A' : gps.state === 'weak' ? '#E8A317' : gps.state === 'off' ? '#E5484D' : '#A3A7B5';
}

/** Where a competitive run counts, in one sentence (the server decides the result after upload). */
export function countsFor(c: Competition, season: Season | null, territory: boolean, landEvents: EventRow[]): string {
  if (c.kind === 'club') return `Counts in ${c.name} only: group races stay inside the group.`;
  const race = season ? `the season ${season.number} race` : 'the season race';
  if (!territory) return `Route titles count in ${race}.`;
  const events = landEvents.length ? (landEvents.length === 1 ? ` and in ${landEvents[0]!.name}` : ` and in ${landEvents.length} events you joined`) : '';
  return `A loop counts on the all-time map, in ${race}${events}.`;
}

interface CourseOption {
  course_id: string;
  course_version_id: string;
  name: string;
  status: string;
  length_m: number;
  /** The course line (GeoJSON), followed during the run like a planned route. */
  path?: GeoJSON.LineString | null;
}

const lineOf = (g: GeoJSON.LineString | null | undefined): LatLng[] => (g?.coordinates ?? []).map(([lng, lat]) => ({ lat: lat!, lng: lng! }));

/**
 * Everything the recorder needs before a run: the run type, the loop-capture choice, the chosen speed
 * route, what would block a competitive run, and `start`, which creates and starts the recording session
 * (the recorder screen then switches to the live view on its own).
 */
export function usePreRun(initialCourse?: string | null, initialPlan?: string | null) {
  const { userId, settings, profile } = useSession();
  // App control switches and the account's status decide which competitive run types are open right now.
  const { settings: cfg } = useAppConfig();
  const suspended = profile?.status === 'suspended';
  const captureOn = cfg.enabled.territory_capture_enabled && !suspended;
  const titlesOn = cfg.enabled.speed_titles_enabled && !suspended;
  const { competition, season } = useCompetition();
  const events = useEvents('current');
  const [mode, setMode] = useState<RunMode>(initialCourse ? 'speed' : 'private');
  const [captureNow, setCaptureNow] = useState(true);
  const [courseId, setCourseId] = useState<string | null>(initialCourse ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A route chosen while the recorder is open arrives as a new parameter: race it (keeping territory if on).
  const [seenCourse, setSeenCourse] = useState(initialCourse ?? null);
  if ((initialCourse ?? null) !== seenCourse) {
    setSeenCourse(initialCourse ?? null);
    if (initialCourse) {
      setCourseId(initialCourse);
      setMode((m) => (m === 'territory' || m === 'territory_speed' ? 'territory_speed' : 'speed'));
    }
  }

  // A planned route to follow (R1), and the speed route's own line when racing one.
  const planned = usePlannedRoutes(!BROWSER);
  const [planId, setPlanId] = useState<string | null>(initialPlan ?? null);
  const [seenPlan, setSeenPlan] = useState(initialPlan ?? null);
  if ((initialPlan ?? null) !== seenPlan) {
    setSeenPlan(initialPlan ?? null);
    if (initialPlan) setPlanId(initialPlan);
  }
  const [followCourse, setFollowCourse] = useState(true);
  // Live location (R1): a link chosen before GO, or the standing link unless skipped for this run.
  const liveOn = cfg.enabled.live_links_enabled;
  const liveLinks = useMyLiveLinks(!BROWSER && liveOn);
  const standing = liveOn ? (liveLinks.data ?? []).find((l) => l.kind === 'standing') ?? null : null;
  const [skipStanding, setSkipStanding] = useState(false);
  // Live runs with friends (R2): on when the runner shares with friends, unless skipped for this run.
  const friendsMode = cfg.enabled.friends_live_enabled ? settings?.friends_live_mode ?? 'off' : 'off';
  const [skipFriends, setSkipFriends] = useState(false);
  const friends = friendsMode !== 'off' && !skipFriends ? friendsMode : null;
  // Runners out right now (R2): counted unless the runner opted out.
  const countMe = cfg.enabled.running_now_enabled && settings?.running_now_counted !== false;
  const [pendingLive, setPendingLiveState] = useState(pendingLiveShare());
  const setPendingLive = useCallback((v: { token: string; kind: LiveKind } | null) => {
    setPendingLiveShare(v);
    setPendingLiveState(v);
  }, []);

  const course = useQuery({
    queryKey: ['course-option', courseId, competition?.id, season?.id],
    enabled: Boolean(courseId && competition && season),
    queryFn: () => rpc<CourseOption | null>('speed_route_detail', { p_course: courseId, p_competition: competition!.id, p_season: season!.id })
  });

  const wantsTerritory = mode === 'territory' || mode === 'territory_speed';
  const wantsSpeed = mode === 'speed' || mode === 'territory_speed';
  const joinedEvents = (events.data ?? []).filter((e) => e.joined && e.phase === 'live');
  const landEvents = joinedEvents.filter((e) => e.event_type === 'territory' && e.region_id === competition?.region_id);
  const distanceEvents = joinedEvents.filter((e) => e.event_type === 'distance');
  const blockers: { text: string; settings?: boolean; route?: boolean; support?: boolean }[] = [];
  if (BROWSER) blockers.push({ text: 'Runs are recorded in the Loopfield phone app. The browser version shows everything else.' });
  if (mode !== 'private') {
    if (suspended) blockers.push({ text: 'Competing is paused while your account is suspended. You can still record privately.', support: true });
    if (wantsTerritory && !suspended && !cfg.enabled.territory_capture_enabled) blockers.push({ text: PAUSED_TEXT.territory_capture_enabled });
    if (wantsSpeed && !suspended && !cfg.enabled.speed_titles_enabled) blockers.push({ text: PAUSED_TEXT.speed_titles_enabled });
    if (settings?.full_private_mode) blockers.push({ text: 'Full private mode is on, so competitive runs are unavailable.', settings: true });
    if (!competition || !season) blockers.push({ text: 'There is no active season here yet.' });
    if (wantsTerritory && !settings?.territory_competition_enabled) blockers.push({ text: 'Turn on territory in Privacy settings to claim land.', settings: true });
    if (wantsSpeed && !settings?.speed_competition_enabled) blockers.push({ text: 'Turn on route titles in Privacy settings to race routes.', settings: true });
    if (wantsSpeed && !courseId) blockers.push({ text: 'Choose a route to race for its title.', route: true });
    if (wantsSpeed && course.data && course.data.status !== 'active') blockers.push({ text: 'This route is not accepting attempts right now.', route: true });
  }
  const counts = mode !== 'private' && competition ? countsFor(competition, season, wantsTerritory, landEvents) : null;
  const plannedRoute = planId ? (planned.data ?? []).find((r) => r.id === planId) ?? null : null;
  const coursePath = lineOf(course.data?.path);
  const follow: FollowChoice | null = wantsSpeed && courseId && course.data && followCourse && coursePath.length > 1
    ? { kind: 'speed_route', refId: courseId, name: course.data.name, path: coursePath }
    : plannedRoute ? { kind: 'planned', refId: plannedRoute.id, name: plannedRoute.name, path: routeLine(plannedRoute) } : null;
  const live = liveOn ? pendingLive ?? (standing && !skipStanding ? { token: standing.token, kind: 'standing' as const } : null) : null;
  // Run types that cannot start right now (shown as paused in the picker).
  const paused = new Set<RunMode>([...(captureOn ? [] : (['territory', 'territory_speed'] as const)), ...(titlesOn ? [] : (['speed', 'territory_speed'] as const))]);

  const start = async (forceMode?: RunMode): Promise<boolean> => {
    const m = forceMode ?? mode;
    setBusy(true);
    setError(null);
    let sessionId: string | null = null;
    try {
      const perm = await ensureLocationPermission();
      if (perm === 'denied' || perm === 'services_disabled') {
        setError(perm === 'services_disabled' ? 'Location services are off on this phone.' : 'Location permission is needed to record a run.');
        return false;
      }
      // Location may have just been allowed: the map's dot starts following the phone too.
      retryLivePosition();
      if (perm === 'foreground_only') {
        const proceed = await new Promise<boolean>((resolve) =>
          isExpoGo
            ? Alert.alert('Keep Loopfield open', 'Expo Go records only while the app is on screen, so the screen stays on during the run. Time spent outside the app is kept as a gap, never filled in.', [
                { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
                { text: 'Record', onPress: () => resolve(true) }
              ])
            : Alert.alert('Recording may stop when locked', 'Without "Always" location access, the phone can stop recording when the screen locks. Missing time is shown as a gap, never filled in.', [
                { text: 'Open settings', onPress: () => { void Linking.openSettings(); resolve(false); } },
                { text: 'Record anyway', onPress: () => resolve(true) }
              ])
        );
        if (!proceed) return false;
      }
      const s = await createSession({ userId: userId!, mode: m, competitionId: m === 'private' ? null : competition?.id ?? null, courseVersionId: m === 'speed' || m === 'territory_speed' ? course.data?.course_version_id ?? null : null });
      sessionId = s.sessionId;
      await startRun(s.sessionId, {
        startCaptureNow: captureNow,
        startSpeedNow: true,
        follow: follow ? { choice: follow, offRouteM: cfg.offRouteDistanceM, offRouteSeconds: cfg.offRouteSeconds } : null,
        live: live ? { ...live, everyS: cfg.liveLinkPushSeconds } : null,
        friends,
        countMe,
        strap: cfg.enabled.ble_sensors_enabled
      });
      setPendingLive(null);
      return true;
    } catch (e) {
      if (sessionId) await discardRun(sessionId).catch(() => {});
      if (m !== 'private' && e instanceof ApiError && e.code === 'network') {
        Alert.alert('Competition needs a connection to start', 'A competitive run needs an online ticket before it starts. You can record privately now; it will not claim land or titles.', [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Record privately', onPress: () => void start('private') }
        ]);
      } else setError(friendlyError(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return {
    mode, setMode, captureNow, setCaptureNow, courseId, course, wantsTerritory, wantsSpeed, distanceEvents, blockers, counts, paused, busy, error, start,
    planned, planId, setPlanId, follow, followCourse, setFollowCourse, standing, skipStanding, setSkipStanding, pendingLive, setPendingLive, live,
    friendsMode, skipFriends, setSkipFriends
  };
}

export type PreRun = ReturnType<typeof usePreRun>;
