/**
 * The position dot follows the app's own GPS fixes. Field report, 3 Dec 2026: on the record screen the dot stayed
 * where it first appeared while the runner moved, recording or not, although the GPS pill said the signal was good.
 * The dot was fed by Mapbox's own location client, a second GPS feed beside the one that records runs. Now one
 * shared foreground watch (expo-location, the recorder's own location service) feeds the dot on every map and the
 * GPS pill before a run; Mapbox only draws the dot and lets the follow camera track it.
 */
import { act, render, renderHook, screen } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { AppState } from 'react-native';
import * as Location from 'expo-location';
import { haversineMeters } from '@loopfield/core';
import {
  COURSE_STEP_M,
  holdLivePosition,
  livePositionNow,
  positionFrom,
  resetLivePositionForTests,
  retryLivePosition,
  WATCH_OPTIONS,
  type LivePosition
} from '@/lib/livePosition';
import { AREA_SETTLE_MS, LivePuck, MapCanvas } from '@/features/map/MapCanvas';
import { followPuckState, RunMap } from '@/features/map/RunMap';
import { gpsFrom, useGpsReadiness } from '@/features/run/usePreRun';

type Fix = { latitude: number; longitude: number; accuracy?: number | null; heading?: number | null; speed?: number | null; timestamp?: number };
type Watch = { options: Location.LocationOptions; deliver: (loc: Location.LocationObject) => void; remove: jest.Mock };

// The phone's location service as these tests set it (jest hoists the mock factories that read it).
const mockPhone = {
  services: true,
  permission: 'granted' as 'granted' | 'denied',
  last: null as Location.LocationObject | null,
  watches: [] as Watch[]
};

/* eslint-disable @typescript-eslint/no-require-imports -- jest.mock factories are hoisted above imports */
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@/recording/db', () => require('./helpers/recordingDbStub').dbModule);
jest.mock('expo-location', () => ({
  Accuracy: { Lowest: 1, Low: 2, Balanced: 3, High: 4, Highest: 5, BestForNavigation: 6 },
  hasServicesEnabledAsync: jest.fn(async () => mockPhone.services),
  getForegroundPermissionsAsync: jest.fn(async () => ({ status: mockPhone.permission, granted: mockPhone.permission === 'granted' })),
  getLastKnownPositionAsync: jest.fn(async () => mockPhone.last),
  watchPositionAsync: jest.fn(async (options: Location.LocationOptions, deliver: (loc: Location.LocationObject) => void) => {
    const w = { options, deliver, remove: jest.fn() };
    mockPhone.watches.push(w);
    return { remove: w.remove };
  }),
  enableNetworkProviderAsync: jest.fn(async () => {})
}));
// Mapbox's components as plain views carrying their props, so the tests can read what the map is given.
jest.mock('@rnmapbox/maps', () => {
  const { createElement, forwardRef, useImperativeHandle } = require('react');
  const { View } = require('react-native');
  const host = (name: string) => {
    const C = ({ children, ...props }: { children?: ReactNode }) => createElement(View, { ...props, testID: name }, children);
    C.displayName = name;
    return C;
  };
  const Viewport = forwardRef((props: object, ref: unknown) => {
    useImperativeHandle(ref, () => ({ transitionTo: jest.fn(async () => true) }));
    return createElement(View, { ...props, testID: 'Viewport' });
  });
  Viewport.displayName = 'Viewport';
  const Camera = forwardRef((props: object, ref: unknown) => {
    useImperativeHandle(ref, () => ({ setCamera: jest.fn() }));
    return createElement(View, { ...props, testID: 'Camera' });
  });
  Camera.displayName = 'Camera';
  const names = ['MapView', 'ShapeSource', 'LineLayer', 'CircleLayer', 'FillLayer', 'SymbolLayer', 'FillExtrusionLayer', 'RasterDemSource', 'Terrain', 'SkyLayer', 'MarkerView', 'Images', 'CustomLocationProvider', 'LocationPuck'];
  return { __esModule: true, default: { setAccessToken: jest.fn(async () => {}), setTelemetryEnabled: jest.fn() }, Viewport, Camera, ...Object.fromEntries(names.map((n) => [n, host(n)])) };
});
jest.mock('@/config/env', () => {
  const actual = jest.requireActual('@/config/env');
  return { ...actual, env: { ...actual.env, mapboxToken: 'pk.test' } };
});
/* eslint-enable @typescript-eslint/no-require-imports */
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false },
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({})
}));
jest.mock('expo-notifications', () => ({ getPermissionsAsync: jest.fn(async () => ({ granted: false })), scheduleNotificationAsync: jest.fn() }));
jest.mock('react-native-view-shot', () => ({ captureRef: jest.fn() }));
jest.mock('@/lib/supabase', () => ({ supabase: jest.fn() }));
jest.mock('@/lib/analytics', () => ({ track: jest.fn() }));
jest.mock('@/lib/cues', () => ({ emitCue: jest.fn() }));
jest.mock('@/lib/api', () => ({ ...jest.requireActual('@/lib/api'), rpc: jest.fn(async () => null), callFunction: jest.fn(async () => null) }));
jest.mock('@/recording/recorder', () => ({
  ensureLocationPermission: jest.fn(async () => 'granted'),
  createSession: jest.fn(),
  discardRun: jest.fn(),
  startRun: jest.fn()
}));
jest.mock('@/state/session', () => ({ useSession: () => ({ userId: 'me', session: null, profile: { avatar_path: null }, settings: null }), useUnits: () => 'metric' }));

const T0 = Date.UTC(2026, 11, 3, 5, 0, 0);
let clock = T0;
const fix = (f: Fix): Location.LocationObject => ({
  coords: { latitude: f.latitude, longitude: f.longitude, accuracy: f.accuracy === undefined ? 5 : f.accuracy, altitude: null, altitudeAccuracy: null, heading: f.heading ?? null, speed: f.speed ?? null },
  timestamp: f.timestamp ?? (clock += 1000)
});
// Karachi, about 10 m apart going north-east.
const A = { latitude: 24.8607, longitude: 67.0011 };
const B = { latitude: 24.86076, longitude: 67.00117 };

/** Lets the location service's answers arrive. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
const lastWatch = () => mockPhone.watches[mockPhone.watches.length - 1]!;
/** The phone reports a fix to the newest watch. */
const deliver = (f: Fix) => act(() => lastWatch().deliver(fix(f)));

let appStateChange: ((s: string) => void) | null = null;

beforeEach(() => {
  resetLivePositionForTests();
  jest.clearAllMocks();
  Object.assign(mockPhone, { services: true, permission: 'granted', last: null, watches: [] });
  clock = T0;
  appStateChange = null;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler) => {
    appStateChange = handler as (s: string) => void;
    return { remove: jest.fn() } as never;
  });
});

afterEach(() => resetLivePositionForTests());

describe('the phone position shared by the maps', () => {
  it('runs one watch for every screen showing the dot and stops when the last one leaves', async () => {
    const leaveRecorder = holdLivePosition();
    const leaveMapTab = holdLivePosition();
    await settle();
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    leaveMapTab();
    expect(lastWatch().remove).not.toHaveBeenCalled();
    leaveRecorder();
    expect(lastWatch().remove).toHaveBeenCalledTimes(1);
    expect(livePositionNow().status).toBe('idle');
  });

  it('asks for a fix every second at the best accuracy, like the recorder, and never opens the system location dialog', async () => {
    holdLivePosition();
    await settle();
    expect(lastWatch().options).toEqual(WATCH_OPTIONS);
    expect(WATCH_OPTIONS).toMatchObject({ accuracy: Location.Accuracy.BestForNavigation, timeInterval: 1000, distanceInterval: 0, mayShowUserSettingsDialog: false });
  });

  it("shows the fix the phone already had at once, then moves with every live fix", async () => {
    mockPhone.last = fix({ ...A, timestamp: T0 - 5000 });
    holdLivePosition();
    await settle();
    expect(livePositionNow()).toMatchObject({ status: 'starting', position: { coord: [A.longitude, A.latitude] } });
    await deliver(B);
    expect(livePositionNow()).toMatchObject({ status: 'live', position: { coord: [B.longitude, B.latitude], accuracy: 5 } });
    await deliver(A);
    expect(livePositionNow().position!.coord).toEqual([A.longitude, A.latitude]);
  });

  it('stops asking for fixes in the background and starts again when the app is back', async () => {
    holdLivePosition();
    await settle();
    await deliver(A);
    await act(() => appStateChange!('background'));
    expect(lastWatch().remove).toHaveBeenCalledTimes(1);
    expect(livePositionNow().status).toBe('idle');
    await act(() => appStateChange!('active'));
    await settle();
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(2);
    await deliver(B);
    expect(livePositionNow()).toMatchObject({ status: 'live', position: { coord: [B.longitude, B.latitude] } });
  });

  it('says location is switched off without starting a watch or opening a dialog', async () => {
    mockPhone.services = false;
    holdLivePosition();
    await settle();
    expect(livePositionNow()).toEqual({ status: 'off', position: null });
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
  });

  it('says location is not allowed, and follows the phone once it is', async () => {
    mockPhone.permission = 'denied';
    holdLivePosition();
    await settle();
    expect(livePositionNow()).toEqual({ status: 'denied', position: null });
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    mockPhone.permission = 'granted';
    retryLivePosition();
    await settle();
    await deliver(A);
    expect(livePositionNow().status).toBe('live');
  });

  it('drops a watch that starts after the screen has already gone', async () => {
    // The phone is slow to start the watch; the runner closes the screen meanwhile.
    let started: (() => void) | null = null;
    jest.mocked(Location.watchPositionAsync).mockImplementationOnce((options, cb) => new Promise((resolve) => {
      started = () => {
        const w = { options, deliver: cb, remove: jest.fn() };
        mockPhone.watches.push(w);
        resolve({ remove: w.remove });
      };
    }));
    const leave = holdLivePosition();
    await settle();
    expect(started).not.toBeNull();
    leave();
    await act(async () => started!());
    await settle();
    expect(lastWatch().remove).toHaveBeenCalledTimes(1);
    expect(livePositionNow().status).toBe('idle');
  });
});

describe('the direction of travel', () => {
  const at = (pos: LivePosition | null, f: Fix, anchor: { lat: number; lng: number } | null = null) => positionFrom(fix(f), pos, anchor);

  it("uses the phone's own course while moving and keeps it while standing still", () => {
    const moving = at(null, { ...A, heading: 42, speed: 2.8 });
    expect(moving.position.course).toBe(42);
    const still = at(moving.position, { ...A, heading: 0, speed: 0 }, moving.anchor);
    expect(still.position.course).toBe(42);
  });

  it('measures it between two good fixes far enough apart when the phone gives none', () => {
    expect(haversineMeters({ lat: A.latitude, lng: A.longitude }, { lat: B.latitude, lng: B.longitude })).toBeGreaterThan(COURSE_STEP_M);
    const first = at(null, { ...A, accuracy: 6 });
    expect(first.position.course).toBeNull();
    const second = at(first.position, { ...B, accuracy: 6 }, first.anchor);
    expect(second.position.course).toBeGreaterThan(30);
    expect(second.position.course).toBeLessThan(60);
  });

  it('ignores GPS wobble and poor fixes', () => {
    const first = at(null, { ...A, accuracy: 6 });
    const wobble = at(first.position, { latitude: A.latitude + 0.00002, longitude: A.longitude, accuracy: 6 }, first.anchor);
    expect(wobble.position.course).toBeNull();
    const poor = at(first.position, { ...B, accuracy: 60 }, first.anchor);
    expect(poor.position.course).toBeNull();
  });
});

describe('the dot on the maps', () => {
  it('places the dot from the app fixes, with the provider ahead of the dot and the dot hidden until the first fix', async () => {
    await render(<LivePuck puckBearingEnabled={false} pulsing={{ isEnabled: true }} />);
    expect(screen.getAllByTestId(/^(CustomLocationProvider|LocationPuck)$/).map((n) => n.props.testID)).toEqual(['CustomLocationProvider', 'LocationPuck']);
    expect(screen.getByTestId('CustomLocationProvider').props.coordinate).toBeUndefined();
    expect(screen.getByTestId('LocationPuck').props.visible).toBe(false);
    await settle();
    await deliver({ ...A, heading: 90, speed: 3 });
    expect(screen.getByTestId('CustomLocationProvider').props).toMatchObject({ coordinate: [A.longitude, A.latitude], heading: 90 });
    expect(screen.getByTestId('LocationPuck').props.visible).toBe(true);
    await deliver({ ...B, heading: 95, speed: 3 });
    expect(screen.getByTestId('CustomLocationProvider').props).toMatchObject({ coordinate: [B.longitude, B.latitude], heading: 95 });
  });

  it('moves the dot on the record map before a run starts, and the camera follows it course-up in 3D', async () => {
    await render(<RunMap path={[]} captureStart={null} closing={false} threeD insets={{ top: 80, bottom: 300 }} following onFollowingChange={() => {}} accessibilityLabel="Map around you" />);
    await settle();
    await deliver(A);
    expect(screen.getByTestId('CustomLocationProvider').props.coordinate).toEqual([A.longitude, A.latitude]);
    await deliver(B);
    expect(screen.getByTestId('CustomLocationProvider').props.coordinate).toEqual([B.longitude, B.latitude]);
    expect(screen.getByTestId('LocationPuck').props).toMatchObject({ visible: true, puckBearingEnabled: true, puckBearing: 'heading' });
    expect(followPuckState(true, { top: 80, bottom: 300 }).options.bearing).toBe('heading');
    expect(followPuckState(false, { top: 80, bottom: 300 }).options.bearing).toBe(0);
  });

  it('takes no fixes for a map whose screen is not on display', async () => {
    await render(<LivePuck live={false} puckBearingEnabled={false} />);
    await settle();
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    expect(screen.getByTestId('LocationPuck').props.visible).toBe(false);
  });
});

describe('the area a map reports', () => {
  // A camera or idle event as Mapbox sends it: the visible area and the zoom.
  const at = (minLng: number, minLat: number, maxLng: number, maxLat: number, zoom = 15) => ({
    properties: { bounds: { sw: [minLng, minLat], ne: [maxLng, maxLat] }, zoom, center: [(minLng + maxLng) / 2, (minLat + maxLat) / 2], heading: 0, pitch: 0 },
    gestures: { isGestureActive: false }
  });
  type Events = { onCameraChanged?: (s: unknown) => void; onMapIdle?: (s: unknown) => void };
  const map = () => screen.getByTestId('MapView').props as Events;
  const frame = { minLng: 67.02, minLat: 24.84, maxLng: 67.04, maxLat: 24.86 };

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('reports the opening camera and every pan once the camera settles, with no idle event (the dot keeps the map drawing)', async () => {
    const onIdle = jest.fn();
    await render(<MapCanvas layers={{}} center={[67.03, 24.85]} zoom={15} onIdle={onIdle} accessibilityLabel="Territory map" />);
    await act(async () => map().onCameraChanged!(at(67.02, 24.84, 67.04, 24.86)));
    expect(onIdle).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTime(AREA_SETTLE_MS));
    expect(onIdle).toHaveBeenCalledWith(frame, 15);
    // A pan is many camera changes: one report, where it ended.
    await act(async () => {
      for (let i = 1; i < 20; i++) map().onCameraChanged!(at(67.02 + i / 2000, 24.84, 67.04 + i / 2000, 24.86));
      map().onCameraChanged!(at(67.05, 24.84, 67.07, 24.86, 16));
    });
    await act(async () => jest.advanceTimersByTime(AREA_SETTLE_MS - 1));
    expect(onIdle).toHaveBeenCalledTimes(1);
    await act(async () => jest.advanceTimersByTime(1));
    expect(onIdle).toHaveBeenCalledTimes(2);
    expect(onIdle).toHaveBeenLastCalledWith({ minLng: 67.05, minLat: 24.84, maxLng: 67.07, maxLat: 24.86 }, 16);
  });

  it('reports at once when Mapbox does go idle, and never the same area twice', async () => {
    const onIdle = jest.fn();
    await render(<MapCanvas layers={{}} center={[67.03, 24.85]} zoom={15} onIdle={onIdle} accessibilityLabel="Territory map" />);
    await act(async () => map().onCameraChanged!(at(67.02, 24.84, 67.04, 24.86)));
    await act(async () => map().onMapIdle!(at(67.02, 24.84, 67.04, 24.86)));
    expect(onIdle).toHaveBeenCalledTimes(1);
    expect(onIdle).toHaveBeenCalledWith(frame, 15);
    await act(async () => jest.advanceTimersByTime(AREA_SETTLE_MS * 2));
    await act(async () => map().onMapIdle!(at(67.02, 24.84, 67.04, 24.86)));
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('ignores events without an area, and maps that need no area do not listen for camera changes', async () => {
    const onIdle = jest.fn();
    const view = await render(<MapCanvas layers={{}} center={[67.03, 24.85]} zoom={15} onIdle={onIdle} accessibilityLabel="Territory map" />);
    await act(async () => {
      map().onCameraChanged!({ properties: { zoom: 15 } });
      map().onMapIdle!(undefined);
    });
    await act(async () => jest.advanceTimersByTime(AREA_SETTLE_MS));
    expect(onIdle).not.toHaveBeenCalled();
    await view.rerender(<MapCanvas layers={{}} center={[67.03, 24.85]} zoom={15} accessibilityLabel="Run map" />);
    expect(map().onCameraChanged).toBeUndefined();
    expect(map().onMapIdle).toBeUndefined();
  });
});

describe('the GPS pill before a run', () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

  it('counts only live fixes, by accuracy, and says why location is off', () => {
    const pos = (accuracy: number | null): LivePosition => ({ coord: [A.longitude, A.latitude], accuracy, course: null, t: T0 });
    expect(gpsFrom({ status: 'starting', position: pos(5) }, 15)).toEqual({ state: 'checking', accuracy: null });
    expect(gpsFrom({ status: 'live', position: pos(5) }, 15)).toEqual({ state: 'good', accuracy: 5 });
    expect(gpsFrom({ status: 'live', position: pos(40) }, 15)).toEqual({ state: 'weak', accuracy: 40 });
    expect(gpsFrom({ status: 'denied', position: null }, 15)).toMatchObject({ state: 'off', reason: 'permission' });
    expect(gpsFrom({ status: 'off', position: null }, 15)).toMatchObject({ state: 'off', reason: 'services' });
  });

  it('reads the same watch as the dot, so the pill and the dot agree', async () => {
    const pill = await renderHook(() => useGpsReadiness(true), { wrapper });
    await render(<LivePuck puckBearingEnabled={false} />);
    await settle();
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    expect(pill.result.current.state).toBe('checking');
    await deliver({ ...A, accuracy: 4 });
    expect(pill.result.current).toMatchObject({ state: 'good', accuracy: 4 });
    expect(screen.getByTestId('CustomLocationProvider').props.coordinate).toEqual([A.longitude, A.latitude]);
  });
});
