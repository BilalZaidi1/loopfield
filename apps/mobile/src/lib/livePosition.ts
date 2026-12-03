import { useEffect, useSyncExternalStore } from 'react';
import { AppState, Platform, type NativeEventSubscription } from 'react-native';
import * as Location from 'expo-location';
import { bearingDegrees, haversineMeters } from '@loopfield/core';

/**
 * Where the phone is right now: the position dot on every map, and the GPS check before a run.
 *
 * The maps draw the dot from these fixes, not from Mapbox's own location client. That client is a second GPS
 * feed inside the map SDK, separate from the one that records runs, which the app can neither see nor
 * restart. When it stopped delivering, the dot stayed where it first appeared while the run itself recorded
 * normally (field report, 3 Dec 2026). These fixes come from the same location service that records runs, so
 * the dot moves whenever the app is getting fixes, before and during a run, and ends where the run's line ends.
 *
 * One foreground watch is shared by every screen that shows the dot. It runs only while at least one of them
 * is on screen and the app is open, so it adds nothing in the background; a run in progress keeps recording
 * through its own background task. It never opens the system "turn on location" dialog by itself: with
 * location switched off it reports `off`, and the screen explains and offers the switch.
 */
export interface LivePosition {
  /** [lng, lat] */
  coord: [number, number];
  /** Horizontal accuracy in metres, when the phone gives one. */
  accuracy: number | null;
  /** Direction of travel in degrees clockwise from north, kept from the last time the phone moved; null until then. */
  course: number | null;
  /** When the fix was taken (ms since the epoch). */
  t: number;
}

/**
 * - idle: no screen is showing the dot, or the app is in the background.
 * - starting: waiting for the first live fix (a recent fix the phone already had may be shown meanwhile).
 * - live: fixes are arriving.
 * - denied: Loopfield may not use location.
 * - off: location is switched off on the phone, or the location service failed.
 */
export type LivePositionStatus = 'idle' | 'starting' | 'live' | 'denied' | 'off';

export interface LivePositionState {
  status: LivePositionStatus;
  position: LivePosition | null;
}

/** Where the direction of travel was last measured from. */
export interface CourseAnchor {
  lat: number;
  lng: number;
}

/** A fix every second at the best accuracy, as the recorder asks for, and never the system dialog. */
export const WATCH_OPTIONS: Location.LocationOptions = {
  accuracy: Location.Accuracy.BestForNavigation,
  timeInterval: 1000,
  distanceInterval: 0,
  mayShowUserSettingsDialog: false
};
/** A fix the phone already has, if younger than this, is shown at once while the first live fix arrives. */
export const SEED_MAX_AGE_MS = 60_000;
/** A position kept from an earlier screen is dropped when it is older than this. */
export const KEEP_MS = 2 * 60_000;
/** Moving at least this fast (m/s), the phone's own course is the direction of travel. */
export const MOVING_MPS = 0.8;
/** Otherwise the direction is measured between two fixes at least this far apart, each at least this accurate. */
export const COURSE_STEP_M = 8;
export const COURSE_MAX_ACCURACY_M = 25;

/**
 * A fix as the dot's position. The direction of travel is the phone's own course while moving; otherwise it is
 * measured between two good fixes far enough apart to rise above GPS wobble, and standing still keeps the last one.
 */
export function positionFrom(loc: Location.LocationObject, prev: LivePosition | null, anchor: CourseAnchor | null): { position: LivePosition; anchor: CourseAnchor | null } {
  const { latitude: lat, longitude: lng, accuracy, heading, speed } = loc.coords;
  const acc = accuracy != null && Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null;
  const here = { lat, lng };
  let course = prev?.course ?? null;
  let from = anchor;
  if (speed != null && speed >= MOVING_MPS && heading != null && Number.isFinite(heading) && heading >= 0) {
    course = heading % 360;
    from = here;
  } else if (acc != null && acc <= COURSE_MAX_ACCURACY_M) {
    if (!from) from = here;
    else if (haversineMeters(from, here) >= COURSE_STEP_M) {
      course = bearingDegrees(from, here);
      from = here;
    }
  }
  return { position: { coord: [lng, lat], accuracy: acc, course, t: loc.timestamp || Date.now() }, anchor: from };
}

const BROWSER = Platform.OS === 'web';
const IDLE: LivePositionState = { status: 'idle', position: null };

const listeners = new Set<() => void>();
let current: LivePositionState = IDLE;
let demand = 0;
let appActive = isActive(AppState.currentState);
let appStateSub: NativeEventSubscription | null = null;
let watch: Location.LocationSubscription | null = null;
/** Bumped on every start and stop, so an answer that arrives after the watch was stopped or restarted is dropped. */
let generation = 0;
let running = false;
let courseFrom: CourseAnchor | null = null;

function isActive(s: string | null | undefined): boolean {
  return s !== 'background' && s !== 'inactive';
}

function publish(next: LivePositionState): void {
  if (next.status === current.status && next.position === current.position) return;
  current = next;
  listeners.forEach((l) => l());
}

function take(loc: Location.LocationObject, status: 'starting' | 'live'): void {
  const next = positionFrom(loc, current.position, courseFrom);
  courseFrom = next.anchor;
  publish({ status, position: next.position });
}

async function start(): Promise<void> {
  const mine = ++generation;
  running = true;
  const kept = current.position && Date.now() - current.position.t <= KEEP_MS ? current.position : null;
  if (!kept) courseFrom = null;
  publish({ status: 'starting', position: kept });
  try {
    if (!(await Location.hasServicesEnabledAsync())) {
      if (mine === generation) publish({ status: 'off', position: null });
      return;
    }
    const perm = await Location.getForegroundPermissionsAsync();
    if (mine !== generation) return;
    if (perm.status !== 'granted') {
      publish({ status: 'denied', position: null });
      return;
    }
    // A recent fix the phone already has, so the dot appears at once; the watch then takes over.
    const last = await Location.getLastKnownPositionAsync({ maxAge: SEED_MAX_AGE_MS }).catch(() => null);
    if (mine !== generation) return;
    if (last && current.status === 'starting' && (!current.position || last.timestamp > current.position.t)) take(last, 'starting');
    const sub = await Location.watchPositionAsync(WATCH_OPTIONS, (loc) => {
      if (mine === generation) take(loc, 'live');
    });
    if (mine !== generation) {
      sub.remove();
      return;
    }
    watch = sub;
  } catch {
    if (mine === generation) publish({ status: 'off', position: current.position });
  }
}

function stop(): void {
  generation++;
  running = false;
  watch?.remove();
  watch = null;
  if (current.status !== 'idle') publish({ status: 'idle', position: current.position });
}

function sync(): void {
  const wanted = demand > 0 && appActive && !BROWSER;
  if (wanted && !running) void start();
  else if (!wanted && running) stop();
}

/** Starts the shared watch for one more screen; the returned function gives it up again. */
export function holdLivePosition(): () => void {
  demand++;
  if (!appStateSub) {
    appStateSub = AppState.addEventListener('change', (s) => {
      appActive = isActive(s);
      sync();
    });
  }
  sync();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    demand = Math.max(0, demand - 1);
    sync();
  };
}

/** Looks again after the runner allowed location or switched it on. Does nothing while fixes are arriving. */
export function retryLivePosition(): void {
  if (demand === 0 || !appActive || BROWSER) return;
  if (current.status === 'live' || current.status === 'starting') return;
  stop();
  sync();
}

export function livePositionNow(): LivePositionState {
  return current;
}

export function onLivePosition(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const subscribeNowhere = () => () => {};

/**
 * The phone's position, kept moving while `enabled` (the screen showing it is on screen). While disabled this
 * asks for no fixes, and fixes taken for other screens do not re-render it.
 */
export function useLivePosition(enabled: boolean): LivePositionState {
  useEffect(() => (enabled ? holdLivePosition() : undefined), [enabled]);
  return useSyncExternalStore(enabled ? onLivePosition : subscribeNowhere, livePositionNow, livePositionNow);
}

/** Clears the shared state (tests only). */
export function resetLivePositionForTests(): void {
  stop();
  demand = 0;
  current = IDLE;
  courseFrom = null;
  appStateSub?.remove();
  appStateSub = null;
  appActive = isActive(AppState.currentState);
  listeners.clear();
}
