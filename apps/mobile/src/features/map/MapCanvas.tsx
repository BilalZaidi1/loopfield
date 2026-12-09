import { useEffect, useImperativeHandle, useMemo, useRef, useState, type ComponentProps, type ReactNode, type Ref } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import Svg, { Polygon } from 'react-native-svg';
import { env } from '@/config/env';
import { useLivePosition } from '@/lib/livePosition';
import { isExpoGo } from '@/lib/runtime';
import { Txt } from '@/components/ui';
import { Icon } from '@/components/icons';
import { boundsOf, lineFeature, type Bounds } from '@/territory/h3';
import { useReducedMotion } from '@/theme/motion';
import { AvatarPin, MIN_AVATAR_ZOOM, type AvatarPinData } from './AvatarPin';
import { FriendMarker, type FriendMarkerData } from './FriendMarker';
import { radius, spacing, useTheme } from '@/theme/tokens';

/**
 * Mapbox renders only (PRD §14): every layer is data the backend already published. The public token
 * is a restricted client token (EXPO_PUBLIC_MAPBOX_TOKEN); download/build tokens never ship in the app.
 * Mapbox attribution and logo remain visible as the terms require; Mapbox telemetry is disabled.
 */
let Mapbox: typeof import('@rnmapbox/maps') | null = null;
let mapboxError: string | null = null;
if (Platform.OS === 'web') {
  // The browser version does not bundle the Mapbox SDK (metro.config.js); maps are a phone-app feature.
  mapboxError = 'Maps are not available in the browser version. The Loopfield phone app shows this map.';
} else if (isExpoGo) {
  // Expo Go has no Mapbox code; loading it there fails at render time, so it is never loaded.
  mapboxError = 'Maps are not included in Expo Go, so this map cannot be drawn here. The installed Loopfield app shows it.';
} else {
  try {
    Mapbox = require('@rnmapbox/maps');
    if (env.mapboxToken) {
      void Mapbox!.default.setAccessToken(env.mapboxToken);
      Mapbox!.default.setTelemetryEnabled(false);
    }
  } catch {
    mapboxError = 'The map module is not available in this build.';
  }
}

/** How long the camera must stay put before `onIdle` gets the visible area (a pan or zoom ends, a fly-to lands). */
export const AREA_SETTLE_MS = 350;
/** The part of Mapbox's camera and idle events that `onIdle` reads; any of it may be missing. */
type CameraState = { properties?: { bounds?: { ne?: number[]; sw?: number[] }; zoom?: number } } | null | undefined;

export interface MapMarker {
  id: string;
  coord: [number, number];
  label: string;
  kind: 'start' | 'finish' | 'checkpoint' | 'cell' | 'km';
}

export interface MapLayers {
  /** Published territory cells (properties: cell, status, mine, color). */
  cells?: GeoJSON.FeatureCollection;
  /** Unavailable areas (exclusions) drawn grey with a dashed edge. */
  exclusions?: GeoJSON.FeatureCollection;
  /** Private overlays such as your exploration cells (properties.color). */
  overlayCells?: GeoJSON.FeatureCollection;
  /** Cells I held and lost (properties: cell, reclaimable, selected): dashed in my colour; selected ones filled. */
  lost?: GeoJSON.FeatureCollection;
  /** Faint outline of the ownership grid (visual only). */
  grid?: GeoJSON.FeatureCollection | null;
  routes?: GeoJSON.FeatureCollection;
  path?: [number, number][];
  /** A route in several parts (a shared route with private areas left out); used when `path` is not set. */
  pathParts?: [number, number][][];
  closing?: [number, number][];
  markers?: MapMarker[];
  /** Pictures of the runners holding land in view (already grouped so they do not crowd the map). */
  avatars?: AvatarPinData[];
  /** Friends running now who share with me (R2), and the last few minutes of their paths ([lng, lat]). */
  friends?: FriendMarkerData[];
  friendTrails?: [number, number][][];
  /** The rest of a run, drawn thin and quiet under `path` (choosing part of a run). */
  faint?: [number, number][];
  /** A line in coloured parts (a replay's pace shading), each with its own colour. */
  paceLines?: { coords: [number, number][]; color: string }[];
  /** One position dot (where a replay has got to). */
  dot?: [number, number] | null;
}

export interface CameraConfig {
  centerCoordinate?: [number, number];
  zoomLevel?: number;
  pitch?: number;
  heading?: number;
  animationDuration: number;
  animationMode: 'flyTo' | 'easeTo' | 'linearTo' | 'moveTo' | 'none';
}

export interface MapHandle {
  flyTo: (coord: [number, number], zoom?: number) => void;
  /** Moves the camera directly (a replay steps it from frame to frame). */
  setCamera: (config: CameraConfig) => void;
}

/** The Mapbox module when this build can draw maps (native build with a token), otherwise null. */
export function mapboxModule(): typeof import('@rnmapbox/maps') | null {
  return mapAvailability().ok ? Mapbox : null;
}

export function mapAvailability(): { ok: true } | { ok: false; reason: string } {
  if (mapboxError) return { ok: false, reason: mapboxError };
  if (!env.mapboxToken) return { ok: false, reason: 'Maps are not configured for this build (EXPO_PUBLIC_MAPBOX_TOKEN is missing).' };
  return { ok: true };
}

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

type PuckProps = Omit<ComponentProps<NonNullable<typeof Mapbox>['LocationPuck']>, 'visible'>;

/**
 * The runner's position dot, placed from the app's own GPS fixes (`useLivePosition`) rather than Mapbox's location
 * client, so it moves with the same fixes that record the run. Mapbox still draws the dot, eases it between fixes
 * and lets a follow camera track it. The provider comes first, so it is in place before the dot switches the
 * location layer on and Mapbox's client never feeds this dot. The direction of travel is passed as the provider's
 * heading: give the dot `puckBearing="heading"` and a follow camera `bearing: 'heading'` to turn with it.
 *
 * Fixes are taken only while `live` (pass the screen's focus, `useIsFocused()`) and the app is open; only this small
 * part re-renders with each one. Without a position (location off or not allowed) the dot is hidden. Use only
 * inside a Mapbox `MapView`.
 */
export function LivePuck({ live = true, ...puck }: { live?: boolean } & PuckProps) {
  const { CustomLocationProvider, LocationPuck } = Mapbox!;
  const { position } = useLivePosition(live);
  return (
    <>
      <CustomLocationProvider {...(position ? { coordinate: position.coord } : null)} {...(position?.course != null ? { heading: position.course } : null)} />
      <LocationPuck {...puck} visible={position != null} />
    </>
  );
}

/** The part of the Mapbox camera handle this screen uses. */
interface CameraHandle {
  setCamera: (config: CameraConfig) => void;
}

export function MapCanvas({
  layers,
  fit,
  center,
  zoom = 14,
  showUser = false,
  userLive = true,
  followUser = false,
  onIdle,
  onPressCell,
  onPressRoute,
  onPressMap,
  onPressAvatar,
  onPressFriend,
  selectedCell,
  height = 320,
  fill = false,
  ornamentBottom = 8,
  accessibilityLabel,
  fallback,
  mapRef,
  threeD = false,
  animate = false,
  userImage = null,
  initialPitch,
  initialHeading,
  locked = false,
  onLoaded
}: {
  layers: MapLayers;
  fit?: Bounds | null;
  center?: [number, number] | null;
  zoom?: number;
  /** Show the runner's position dot (`LivePuck`), moving with the phone's own GPS fixes. */
  showUser?: boolean;
  /** Keep the dot moving: pass the screen's focus (`useIsFocused()`), so fixes are taken only while it is on display. */
  userLive?: boolean;
  followUser?: boolean;
  onIdle?: (b: Bounds, zoom: number) => void;
  onPressCell?: (cell: string) => void;
  onPressRoute?: (id: string) => void;
  /** Tap on the map outside any feature (used to clear a selection). */
  onPressMap?: () => void;
  onPressAvatar?: (pin: AvatarPinData) => void;
  onPressFriend?: (friend: FriendMarkerData) => void;
  selectedCell?: string | null;
  height?: number | `${number}%`;
  /** Fill the parent edge to edge (the Map tab) instead of a rounded card. */
  fill?: boolean;
  /** Distance of the Mapbox logo and attribution from the bottom, kept clear of overlays. */
  ornamentBottom?: number;
  accessibilityLabel: string;
  fallback?: ReactNode;
  mapRef?: Ref<MapHandle>;
  /** Perspective camera with extruded buildings and terrain (the explore map; off while recording). */
  threeD?: boolean;
  /** Let your own land breathe gently (skipped with Reduce Motion). */
  animate?: boolean;
  /** The runner's picture as their position dot (a file URI), or null for the plain dot. */
  userImage?: string | null;
  /** Camera tilt and heading to open with (a replay), instead of the 3D default. */
  initialPitch?: number;
  initialHeading?: number;
  /** No panning, zooming or turning by hand (while a replay flies the camera). */
  locked?: boolean;
  /** Called once the map has loaded its style, when the camera can be moved. */
  onLoaded?: () => void;
}) {
  const t = useTheme();
  const tc = t.territory;
  const avail = mapAvailability();
  const camera = useRef<CameraHandle>(null);
  const featureTap = useRef(0);
  useImperativeHandle(mapRef, () => ({
    flyTo: (coord, z) => camera.current?.setCamera({ centerCoordinate: coord, zoomLevel: z ?? 15, animationDuration: 700, animationMode: 'flyTo' }),
    setCamera: (config) => camera.current?.setCamera(config)
  }), []);
  // The visible area for `onIdle`, once the camera has settled. Mapbox's idle event waits until the map stops
  // drawing, which may never happen while the position dot pulses or moves with live fixes and your land
  // breathes (on a phone it never came, 10 Dec), so it cannot be relied on: every camera change (the opening
  // camera included) restarts a short timer, and an idle event, when one comes, reports at once. The same area
  // is never reported twice.
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reported = useRef('');
  useEffect(() => () => {
    if (settle.current) clearTimeout(settle.current);
  }, []);
  const reduced = useReducedMotion();
  useEffect(() => {
    if (!Mapbox || initialPitch !== undefined) return;
    camera.current?.setCamera({ pitch: threeD ? 55 : 0, animationDuration: reduced ? 0 : 800, animationMode: 'easeTo' });
  }, [threeD, reduced, initialPitch]);
  // Own land "breathes": one state flip every few seconds; Mapbox animates the change natively.
  const [glow, setGlow] = useState(false);
  useEffect(() => {
    if (!animate || reduced || !Mapbox) return;
    const id = setInterval(() => setGlow((g) => !g), 2400);
    return () => clearInterval(id);
  }, [animate, reduced]);
  const pathFc = useMemo(() => {
    const parts = (layers.path ? [layers.path] : layers.pathParts ?? []).filter((x) => x.length > 1);
    return parts.length ? { type: 'FeatureCollection' as const, features: parts.map((x) => lineFeature(x)) } : null;
  }, [layers.path, layers.pathParts]);
  const closingFc = useMemo(() => (layers.closing && layers.closing.length > 1 ? { type: 'FeatureCollection' as const, features: [lineFeature(layers.closing)] } : null), [layers.closing]);
  const faintFc = useMemo(() => (layers.faint && layers.faint.length > 1 ? { type: 'FeatureCollection' as const, features: [lineFeature(layers.faint)] } : null), [layers.faint]);
  const paceFc = useMemo<GeoJSON.FeatureCollection | null>(() => {
    const parts = (layers.paceLines ?? []).filter((x) => x.coords.length > 1);
    return parts.length ? { type: 'FeatureCollection', features: parts.map((x) => ({ ...lineFeature(x.coords), properties: { color: x.color } })) } : null;
  }, [layers.paceLines]);
  const dotFc = useMemo<GeoJSON.FeatureCollection | null>(
    () => (layers.dot ? { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: layers.dot }, properties: {} }] } : null),
    [layers.dot]
  );
  const friendTrailsFc = useMemo(() => {
    const parts = (layers.friendTrails ?? []).filter((x) => x.length > 1);
    return parts.length ? { type: 'FeatureCollection' as const, features: parts.map((x) => lineFeature(x)) } : null;
  }, [layers.friendTrails]);
  const markerFc = useMemo<GeoJSON.FeatureCollection | null>(
    () =>
      layers.markers?.length
        ? { type: 'FeatureCollection', features: layers.markers.map((m) => ({ type: 'Feature', id: m.id, geometry: { type: 'Point', coordinates: m.coord }, properties: { label: m.label, kind: m.kind } })) }
        : null,
    [layers.markers]
  );
  const fitBounds = fit ?? (layers.faint?.length ? boundsOf(layers.faint) : layers.path?.length ? boundsOf(layers.path) : layers.pathParts?.length ? boundsOf(layers.pathParts.flat()) : null);
  const frame = fill ? { flex: 1 } : { height, borderRadius: radius.lg, overflow: 'hidden' as const };

  if (!avail.ok || !Mapbox) {
    return (
      <View style={[frame, { backgroundColor: t.scheme === 'dark' ? '#17181C' : '#E9ECF2', overflow: 'hidden' }]} accessibilityRole="summary">
        <BoardPattern />
        <View style={[styles.fallbackCard, { backgroundColor: t.palette.surface }, t.elevation.raised, fill ? { marginTop: '42%', marginHorizontal: 76 } : null]}>
          <Icon name="map" color={t.palette.primary} size={26} />
          <Txt variant="heading" align="center">Map not shown here</Txt>
          <Txt variant="caption" align="center">{avail.ok ? 'The map could not be loaded.' : avail.reason}</Txt>
          {fallback}
        </View>
      </View>
    );
  }
  const { MapView, Camera, ShapeSource, FillLayer, LineLayer, CircleLayer, SymbolLayer, FillExtrusionLayer, RasterDemSource, Terrain, SkyLayer, MarkerView, Images } = Mapbox;
  const onFeature = () => {
    featureTap.current = Date.now();
  };
  const reportArea = (state: CameraState, delay: number) => {
    const b = state?.properties?.bounds;
    const z = state?.properties?.zoom;
    if (!onIdle || !b?.ne || !b.sw || typeof z !== 'number') return;
    const area: Bounds = { minLng: b.sw[0]!, minLat: b.sw[1]!, maxLng: b.ne[0]!, maxLat: b.ne[1]! };
    if (![area.minLng, area.minLat, area.maxLng, area.maxLat].every(Number.isFinite)) return;
    const send = () => {
      settle.current = null;
      const key = [area.minLng, area.minLat, area.maxLng, area.maxLat].map((v) => v.toFixed(5)).join(',') + `@${z.toFixed(2)}`;
      if (key === reported.current) return;
      reported.current = key;
      onIdle(area, z);
    };
    if (settle.current) clearTimeout(settle.current);
    if (delay > 0) settle.current = setTimeout(send, delay);
    else send();
  };
  return (
    <View style={frame} accessible accessibilityLabel={accessibilityLabel}>
      <MapView
        style={{ flex: 1 }}
        styleURL={t.mapStyleUrl}
        attributionEnabled
        attributionPosition={{ bottom: ornamentBottom, right: 8 }}
        logoEnabled
        logoPosition={{ bottom: ornamentBottom, left: 8 }}
        compassEnabled
        compassPosition={{ top: fill ? 120 : 8, right: 12 }}
        scaleBarEnabled={false}
        pitchEnabled={!locked}
        rotateEnabled={!locked}
        scrollEnabled={!locked}
        zoomEnabled={!locked}
        onDidFinishLoadingMap={onLoaded}
        onPress={() => {
          if (Date.now() - featureTap.current > 300) onPressMap?.();
        }}
        onCameraChanged={onIdle ? (s) => reportArea(s, AREA_SETTLE_MS) : undefined}
        onMapIdle={onIdle ? (s) => reportArea(s, 0) : undefined}>
        <Camera
          ref={camera as never}
          defaultSettings={center ? { centerCoordinate: center, zoomLevel: zoom, ...(initialPitch !== undefined ? { pitch: initialPitch } : null), ...(initialHeading !== undefined ? { heading: initialHeading } : null) } : undefined}
          bounds={fitBounds ? { ne: [fitBounds.maxLng, fitBounds.maxLat], sw: [fitBounds.minLng, fitBounds.minLat], paddingTop: 48, paddingBottom: 48, paddingLeft: 40, paddingRight: 40 } : undefined}
          followUserLocation={followUser}
          followZoomLevel={followUser ? 16 : undefined}
          animationDuration={0}
        />
        {threeD ? (
          <>
            <RasterDemSource id="terrain-dem" url="mapbox://mapbox.mapbox-terrain-dem-v1" tileSize={514} maxZoomLevel={14} />
            <Terrain sourceID="terrain-dem" style={{ exaggeration: 1.2 }} />
            <SkyLayer id="sky" style={{ skyType: 'atmosphere', skyAtmosphereSun: [0, 0], skyAtmosphereSunIntensity: 12 }} />
            <FillExtrusionLayer
              id="buildings-3d"
              sourceID="composite"
              sourceLayerID="building"
              minZoomLevel={14.5}
              maxZoomLevel={22}
              filter={['==', ['get', 'extrude'], 'true']}
              style={{
                fillExtrusionColor: tc.building,
                fillExtrusionOpacity: tc.buildingOpacity,
                fillExtrusionHeight: ['interpolate', ['linear'], ['zoom'], 14.5, 0, 15.2, ['get', 'height']],
                fillExtrusionBase: ['interpolate', ['linear'], ['zoom'], 14.5, 0, 15.2, ['get', 'min_height']]
              }}
            />
          </>
        ) : null}
        {layers.grid ? (
          <ShapeSource id="grid" shape={layers.grid}>
            <LineLayer id="grid-line" minZoomLevel={14.5} style={{ lineColor: tc.grid, lineWidth: 0.8 }} />
          </ShapeSource>
        ) : null}
        {layers.exclusions ? (
          <ShapeSource id="exclusions" shape={layers.exclusions}>
            <FillLayer id="exclusions-fill" style={{ fillColor: tc.unavailableFill, fillOpacity: 0.2 }} />
            <LineLayer id="exclusions-line" style={{ lineColor: tc.unavailableLine, lineWidth: 1.5, lineDasharray: [2, 2] }} />
          </ShapeSource>
        ) : null}
        {layers.overlayCells ? (
          <ShapeSource id="overlay" shape={layers.overlayCells}>
            <FillLayer id="overlay-fill" style={{ fillColor: ['get', 'color'], fillOpacity: 0.32 }} />
            <LineLayer id="overlay-line" style={{ lineColor: ['get', 'color'], lineWidth: 0.8, lineOpacity: 0.6 }} />
          </ShapeSource>
        ) : null}
        {layers.cells ? (
          <ShapeSource
            id="cells"
            shape={layers.cells}
            onPress={(e) => {
              onFeature();
              const c = e.features[0]?.properties?.cell;
              if (c && onPressCell) onPressCell(String(c));
            }}>
            <FillLayer id="cells-fill" style={{ fillColor: ['get', 'color'], fillOpacity: ['case', ['==', ['get', 'status'], 'excluded'], 0.2, ['==', ['get', 'mine'], true], 0.5, tc.rivalOpacity] }} />
            <LineLayer
              id="cells-glow"
              filter={['==', ['get', 'mine'], true]}
              style={{ lineColor: tc.mineGlow, lineWidth: glow ? 9 : 6, lineBlur: 3, lineOpacity: glow ? 1 : 0.7, lineWidthTransition: { duration: 2200, delay: 0 }, lineOpacityTransition: { duration: 2200, delay: 0 } }}
            />
            <LineLayer id="cells-line" filter={['!=', ['get', 'status'], 'excluded']} style={{ lineColor: ['case', ['==', ['get', 'mine'], true], tc.mineLine, ['get', 'color']], lineWidth: ['case', ['==', ['get', 'mine'], true], 2, 1], lineOpacity: 0.95 }} />
            <LineLayer id="cells-excluded-line" filter={['==', ['get', 'status'], 'excluded']} style={{ lineColor: tc.unavailableLine, lineWidth: 1.2, lineDasharray: [2, 2] }} />
            <LineLayer id="cells-selected-casing" filter={['==', ['get', 'cell'], selectedCell ?? '']} style={{ lineColor: tc.selectedCasing, lineWidth: 7 }} />
            <LineLayer id="cells-selected" filter={['==', ['get', 'cell'], selectedCell ?? '']} style={{ lineColor: tc.selectedLine, lineWidth: 3 }} />
          </ShapeSource>
        ) : null}
        {layers.lost?.features.length ? (
          <ShapeSource
            id="lost"
            shape={layers.lost}
            onPress={(e) => {
              onFeature();
              const c = e.features[0]?.properties?.cell;
              if (c && onPressCell) onPressCell(String(c));
            }}>
            <FillLayer id="lost-hit" style={{ fillColor: tc.mineFill, fillOpacity: ['case', ['==', ['get', 'selected'], true], 0.6, 0.01] }} />
            <LineLayer id="lost-line" filter={['!=', ['get', 'selected'], true]}
              style={{ lineColor: tc.mineLine, lineWidth: ['case', ['==', ['get', 'reclaimable'], true], 2.4, 1.4], lineOpacity: ['case', ['==', ['get', 'reclaimable'], true], 1, 0.45], lineDasharray: [1.4, 1.1] }} />
            <LineLayer id="lost-selected-casing" filter={['==', ['get', 'selected'], true]} style={{ lineColor: tc.selectedCasing, lineWidth: 6 }} />
            <LineLayer id="lost-selected-line" filter={['==', ['get', 'selected'], true]} style={{ lineColor: tc.selectedLine, lineWidth: 2.6 }} />
          </ShapeSource>
        ) : null}
        <ShapeSource
          id="routes"
          shape={layers.routes ?? EMPTY}
          hitbox={{ width: 24, height: 24 }}
          onPress={(e) => {
            onFeature();
            const id = e.features[0]?.properties?.id;
            if (id && onPressRoute) onPressRoute(String(id));
          }}>
          <LineLayer id="routes-casing" filter={['!=', ['get', 'status'], 'suspended']} style={{ lineColor: tc.routeCasing, lineWidth: 8.5, lineCap: 'round', lineJoin: 'round' }} />
          <LineLayer id="routes-line" filter={['!=', ['get', 'status'], 'suspended']} style={{ lineColor: ['case', ['==', ['get', 'mine'], true], tc.routeMine, tc.route], lineWidth: 4.5, lineCap: 'round', lineJoin: 'round' }} />
          <LineLayer id="routes-suspended" filter={['==', ['get', 'status'], 'suspended']} style={{ lineColor: tc.routeSuspended, lineWidth: 3.5, lineDasharray: [1, 2], lineCap: 'round' }} />
        </ShapeSource>
        {faintFc ? (
          <ShapeSource id="faint" shape={faintFc}>
            <LineLayer id="faint-line" style={{ lineColor: tc.routeSuspended, lineWidth: 3, lineOpacity: 0.7, lineCap: 'round', lineJoin: 'round' }} />
          </ShapeSource>
        ) : null}
        {paceFc ? (
          <ShapeSource id="pace" shape={paceFc}>
            <LineLayer id="pace-casing" style={{ lineColor: tc.pathCasing, lineWidth: 9, lineCap: 'round', lineJoin: 'round' }} />
            <LineLayer id="pace-line" style={{ lineColor: ['get', 'color'], lineWidth: 5.5, lineCap: 'round', lineJoin: 'round' }} />
          </ShapeSource>
        ) : null}
        {pathFc ? (
          <ShapeSource id="path" shape={pathFc} lineMetrics>
            <LineLayer id="path-casing" style={{ lineColor: tc.pathCasing, lineWidth: 9, lineCap: 'round', lineJoin: 'round' }} />
            {/* Light at the start, full colour at the finish: the direction of travel reads at a glance. */}
            <LineLayer id="path-line" style={{ lineWidth: 5, lineCap: 'round', lineJoin: 'round', lineGradient: ['interpolate', ['linear'], ['line-progress'], 0, tc.pathStart, 1, tc.path] }} />
          </ShapeSource>
        ) : null}
        {closingFc ? (
          <ShapeSource id="closing" shape={closingFc}>
            <LineLayer id="closing-line" style={{ lineColor: tc.closing, lineWidth: 3, lineDasharray: [1.5, 1.5], lineCap: 'round' }} />
          </ShapeSource>
        ) : null}
        {markerFc ? (
          <ShapeSource id="markers" shape={markerFc}>
            <CircleLayer id="markers-circle" style={{ circleRadius: ['match', ['get', 'kind'], 'km', 5, 8], circleColor: ['match', ['get', 'kind'], 'start', tc.start, 'finish', tc.finish, 'km', tc.pathCasing, tc.checkpoint], circleStrokeColor: ['match', ['get', 'kind'], 'km', tc.label, tc.pathCasing], circleStrokeWidth: ['match', ['get', 'kind'], 'km', 2, 3] }} />
            <SymbolLayer id="markers-label" style={{ textField: ['get', 'label'], textSize: 12, textOffset: [0, 1.5], textColor: tc.label, textHaloColor: tc.labelHalo, textHaloWidth: 1.5 }} />
          </ShapeSource>
        ) : null}
        {dotFc ? (
          <ShapeSource id="dot" shape={dotFc}>
            <CircleLayer id="dot-circle" style={{ circleRadius: 9, circleColor: tc.path, circleStrokeColor: tc.pathCasing, circleStrokeWidth: 3, circlePitchAlignment: 'map' }} />
          </ShapeSource>
        ) : null}
        {friendTrailsFc ? (
          <ShapeSource id="friend-trails" shape={friendTrailsFc}>
            <LineLayer id="friend-trails-line" style={{ lineColor: t.palette.primary, lineOpacity: 0.55, lineWidth: 3, lineCap: 'round', lineJoin: 'round' }} />
          </ShapeSource>
        ) : null}
        {layers.friends?.map((f) => (
          <MarkerView key={`friend-${f.id}`} coordinate={f.coord} anchor={{ x: 0.5, y: 0.6 }} allowOverlap allowOverlapWithPuck priority={2_000_000} allowZElevate={threeD}>
            <FriendMarker friend={f} onPress={() => {
              onFeature();
              onPressFriend?.(f);
            }} />
          </MarkerView>
        ))}
        {layers.avatars?.map((pin) => (
          // Hidden below the avatar zoom and wherever pins would collide (the heavier pin wins).
          <MarkerView key={pin.id} coordinate={pin.coord} anchor={{ x: 0.5, y: 0.5 }} allowOverlap={false} allowOverlapWithPuck
            priority={pin.mine ? 1_000_000 : pin.weight} minZoom={MIN_AVATAR_ZOOM} allowZElevate={threeD}>
            <AvatarPin pin={pin} onPress={() => {
              onFeature();
              onPressAvatar?.(pin);
            }} />
          </MarkerView>
        ))}
        {showUser && userImage ? <Images images={{ 'runner-picture': { uri: userImage } }} /> : null}
        {showUser ? (
          // The pulse keeps its default size: positions from the app carry no accuracy ring for Mapbox to follow.
          <LivePuck live={userLive} puckBearingEnabled={false} pulsing={{ isEnabled: true, color: tc.path }}
            {...(userImage ? { topImage: 'runner-picture', scale: ['interpolate', ['linear'], ['zoom'], 10, 0.55, 16, 0.9] as never } : null)} />
        ) : null}
      </MapView>
    </View>
  );
}

/** Decorative hex texture behind the "map not shown" message. */
function BoardPattern() {
  const t = useTheme();
  const r = 22;
  const w = Math.sqrt(3) * r;
  const cells: string[] = [];
  for (let row = 0; row < 26; row++)
    for (let col = 0; col < 14; col++) {
      const cx = col * w + (row % 2 ? w / 2 : 0);
      const cy = row * r * 1.5;
      cells.push(
        Array.from({ length: 6 }, (_, i) => {
          const a = ((60 * i - 30) * Math.PI) / 180;
          return `${(cx + (r - 1) * Math.cos(a)).toFixed(1)},${(cy + (r - 1) * Math.sin(a)).toFixed(1)}`;
        }).join(' ')
      );
    }
  return (
    <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" viewBox="0 0 520 820" preserveAspectRatio="xMidYMid slice" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {cells.map((pts, i) => (
        <Polygon key={i} points={pts} fill="none" stroke={t.territory.grid} strokeWidth={1.2} />
      ))}
    </Svg>
  );
}

const styles = StyleSheet.create({
  fallbackCard: { alignSelf: 'center', marginTop: spacing.xl, marginHorizontal: spacing.xl, maxWidth: 340, padding: spacing.xl, borderRadius: radius.lg, alignItems: 'center', gap: spacing.sm }
});
