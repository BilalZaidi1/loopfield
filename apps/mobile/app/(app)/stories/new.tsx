import { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, ScrollView, StyleSheet, View, useWindowDimensions, type HostInstance } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { Image } from 'expo-image';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { GestureDetector, usePanGesture, usePinchGesture, useSimultaneousGestures } from 'react-native-gesture-handler';
import { captureRef } from 'react-native-view-shot';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { heartRateSummary } from '@loopfield/core';
import { Banner, Button, IconButton, ListGroup, Row, Segmented, Sheet, TextField, Toggle, Txt } from '@/components/ui';
import { PausedNote, SuspendedNotice, useSuspended } from '@/components/Notices';
import { env } from '@/config/env';
import { quantities, useHealthStore } from '@/health/useHealth';
import { useActivities, type ActivityRow } from '@/features/results/useActivities';
import { useSharePreview } from '@/features/share/api';
import { postStory, useStoriesInvalidate, useStoryList } from '@/features/stories/api';
import { StorySticker } from '@/features/stories/StorySticker';
import { DEFAULT_SWITCHES, STICKER_SCALE, clampCenter, defaultPlacement, effectiveSwitches, stickerAvailability, stickerBaseSize, stickerStats, type StickerRun, type StickerSwitches } from '@/features/stories/sticker';
import type { StoryAudience } from '@/features/stories/types';
import type { ShareField } from '@/features/social/publish';
import { ApiError, friendlyError } from '@/lib/api';
import { track } from '@/lib/analytics';
import { useAppConfig, useFeature } from '@/lib/appConfig';
import { fmtDate, fmtDistance } from '@/lib/format';
import { useNow } from '@/lib/useNow';
import { useSession, useUnits } from '@/state/session';
import { spacing } from '@/theme/tokens';

interface Photo { uri: string; width: number; height: number }

const STICKER_FIELDS: ShareField[] = ['distance', 'duration', 'pace', 'route', 'land'];
/** Room under the picture for the buttons and Post. */
const PANEL_H = 132;
const TOP_H = 52;

async function pickPhoto(source: 'camera' | 'library'): Promise<Photo | null> {
  if (source === 'camera') {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) throw new ApiError('camera_denied', 'Allow camera access in Settings to take a photo for your story.');
  }
  const res = source === 'camera'
    ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1, exif: false })
    : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1, exif: false });
  const a = res.canceled ? null : res.assets[0];
  return a ? { uri: a.uri, width: a.width || 1080, height: a.height || 1920 } : null;
}

/** Waits (up to `ms`) until the sticker's map has loaded, so the picture is never taken half-drawn. */
async function untilReady(ready: { current: boolean }, ms = 6000) {
  const end = Date.now() + ms;
  while (!ready.current && Date.now() < end) await new Promise((r) => setTimeout(r, 120));
}

function clampAxis(v: number, max: number): number {
  'worklet';
  return Math.min(Math.max(v, -Math.max(0, max)), Math.max(0, max));
}

/**
 * New story (docs/STORIES.md): a photo in a 9:16 frame (pinch and drag to place it), an optional run sticker
 * (drag and pinch), an optional caption and who sees it. The phone draws it all into one picture and uploads
 * it; the server re-encodes it, and it goes out at once for a day. Heart rate is drawn into the picture only
 * when the runner switches it on, and is never sent anywhere as a value.
 */
export default function NewStory() {
  const { source } = useLocalSearchParams<{ source?: string }>();
  const insets = useSafeAreaInsets();
  const { width: screenW, height: screenH } = useWindowDimensions();
  const units = useUnits();
  const { userId } = useSession();
  const { settings } = useAppConfig();
  const storiesOn = useFeature('stories_enabled');
  const photosOn = useFeature('photo_uploads_enabled');
  const suspended = useSuspended();
  const invalidate = useStoriesInvalidate();
  const list = useStoryList();
  const store = useHealthStore();
  const runs = useActivities(60);
  const now = useNow(60_000);

  const [photo, setPhoto] = useState<Photo | null>(null);
  const [picking, setPicking] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [switches, setSwitches] = useState<StickerSwitches>(DEFAULT_SWITCHES);
  const [caption, setCaption] = useState('');
  const [audience, setAudience] = useState<StoryAudience>('followers');
  const [sheet, setSheet] = useState<'sticker' | 'caption' | 'audience' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canvas = useRef<HostInstance>(null);
  const stickerReady = useRef(true);

  // The frame: 9:16, as large as the screen allows above the panel.
  const availH = screenH - insets.top - insets.bottom - PANEL_H - TOP_H;
  const canvasW = Math.max(200, Math.floor(Math.min(screenW - spacing.md * 2, (availH * 9) / 16)));
  const canvasH = Math.round((canvasW * 16) / 9);

  // The photo covers the frame at its natural proportions; pinch to enlarge, drag to place.
  const cover = photo ? Math.max(canvasW / photo.width, canvasH / photo.height) : 1;
  const dispW = photo ? photo.width * cover : canvasW;
  const dispH = photo ? photo.height * cover : canvasH;

  // The sticker's run: the server's trimmed route and published land (share_preview), heart rate from the phone.
  const run: ActivityRow | null = runs.data?.find((r) => r.id === runId) ?? null;
  const preview = useSharePreview(runId ?? undefined, STICKER_FIELDS);
  const avgHr = useMemo(() => {
    if (!run) return null;
    const hr = heartRateSummary(quantities(store, 'heart_rate'), Date.parse(run.started_at), Date.parse(run.ended_at));
    return hr.coverage >= 0.5 && hr.avg ? hr.avg : null;
  }, [run, store]);
  const stickerRun: StickerRun | null = useMemo(() => {
    if (!run || !preview.data) return null;
    const s = preview.data.summary ?? null;
    const land = preview.data.land ?? null;
    const landLive = land && (!land.publish_after || Date.parse(land.publish_after) <= now);
    return {
      distanceM: s?.distance_m ?? run.distance_m,
      elapsedMs: s?.elapsed_ms ?? run.elapsed_ms,
      paceSecPerKm: s?.avg_pace_s_per_km ?? run.avg_pace_s_per_km,
      route: preview.data.route ?? null,
      cells: landLive ? land.cell_count : null,
      avgHr
    };
  }, [run, preview.data, avgHr, now]);
  const available = stickerRun ? stickerAvailability(stickerRun) : null;
  const on = stickerRun ? effectiveSwitches(switches, stickerRun) : null;
  const base = stickerRun && on ? stickerBaseSize(on.map, stickerStats(stickerRun, switches, units).length) : { w: 1, h: 1 };
  const mapToken = env.mapboxToken && settings.shareStreetMap ? env.mapboxToken : null;

  // Gesture state lives on the UI thread: the photo (scale and offset) and the sticker (centre and scale).
  const pS = useSharedValue(1);
  const pX = useSharedValue(0);
  const pY = useSharedValue(0);
  const sX = useSharedValue(canvasW / 2);
  const sY = useSharedValue(canvasH * 0.68);
  const sS = useSharedValue(1);
  const bW = useSharedValue(base.w);
  const bH = useSharedValue(base.h);
  const hasSticker = useSharedValue(0);
  const target = useSharedValue<0 | 1>(0);
  const pinchTarget = useSharedValue<0 | 1>(0);

  // A new run (or a new shape) places the sticker afresh; switching a number on or off keeps it where it is.
  const placedFor = useRef<string | null>(null);
  useEffect(() => {
    bW.set(base.w);
    bH.set(base.h);
    hasSticker.set(stickerRun ? 1 : 0);
    if (stickerRun && placedFor.current !== runId) {
      placedFor.current = runId;
      const at = defaultPlacement({ w: canvasW, h: canvasH }, base);
      sX.set(at.x);
      sY.set(at.y);
      sS.set(at.scale);
    } else if (stickerRun) {
      const c = clampCenter(sX.get(), sY.get(), sS.get(), base, { w: canvasW, h: canvasH });
      sX.set(c.x);
      sY.set(c.y);
    }
  }, [stickerRun, runId, base.w, base.h, canvasW, canvasH]); // eslint-disable-line react-hooks/exhaustive-deps

  // A new photo starts centred at its covering size.
  useEffect(() => {
    pS.set(1);
    pX.set(0);
    pY.set(0);
  }, [photo?.uri]); // eslint-disable-line react-hooks/exhaustive-deps

  const insideSticker = (x: number, y: number) => {
    'worklet';
    return hasSticker.get() === 1 && Math.abs(x - sX.get()) <= (bW.get() * sS.get()) / 2 && Math.abs(y - sY.get()) <= (bH.get() * sS.get()) / 2;
  };
  // A quarter of the sticker always stays on the picture (the same rule as clampCenter).
  const keepSticker = () => {
    'worklet';
    const hw = (bW.get() * sS.get()) / 4;
    const hh = (bH.get() * sS.get()) / 4;
    sX.set(Math.min(canvasW - Math.min(canvasW / 2, hw), Math.max(Math.min(canvasW / 2, hw), sX.get())));
    sY.set(Math.min(canvasH - Math.min(canvasH / 2, hh), Math.max(Math.min(canvasH / 2, hh), sY.get())));
  };
  // The photo always covers the frame.
  const keepPhoto = () => {
    'worklet';
    pX.set(clampAxis(pX.get(), (dispW * pS.get() - canvasW) / 2));
    pY.set(clampAxis(pY.get(), (dispH * pS.get() - canvasH) / 2));
  };

  const pan = usePanGesture({
    maxPointers: 2,
    onBegin: (e) => {
      'worklet';
      target.set(insideSticker(e.x, e.y) ? 1 : 0);
    },
    onUpdate: (e) => {
      'worklet';
      if (target.get() === 1) {
        sX.set(sX.get() + e.changeX);
        sY.set(sY.get() + e.changeY);
        keepSticker();
      } else {
        pX.set(pX.get() + e.changeX);
        pY.set(pY.get() + e.changeY);
        keepPhoto();
      }
    }
  });
  const pinch = usePinchGesture({
    onActivate: (e) => {
      'worklet';
      pinchTarget.set(insideSticker(e.focalX, e.focalY) || target.get() === 1 ? 1 : 0);
    },
    onUpdate: (e) => {
      'worklet';
      if (pinchTarget.get() === 1) {
        sS.set(Math.min(STICKER_SCALE.max, Math.max(STICKER_SCALE.min, sS.get() * e.scaleChange)));
        keepSticker();
      } else {
        pS.set(Math.min(4, Math.max(1, pS.get() * e.scaleChange)));
        keepPhoto();
      }
    }
  });
  const gestures = useSimultaneousGestures(pan, pinch);

  const photoStyle = useAnimatedStyle(() => ({ transform: [{ translateX: pX.get() }, { translateY: pY.get() }, { scale: pS.get() }] }));
  const stickerStyle = useAnimatedStyle(() => ({ transform: [{ translateX: sX.get() - bW.get() / 2 }, { translateY: sY.get() - bH.get() / 2 }, { scale: sS.get() }] }));

  const choosePhoto = async (from: 'camera' | 'library', leaveIfNone: boolean) => {
    setPicking(true);
    setError(null);
    try {
      const picked = await pickPhoto(from);
      if (picked) setPhoto(picked);
      else if (leaveIfNone) router.back();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setPicking(false);
    }
  };
  // The Home sheet chose camera or library; open it straight away.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void choosePhoto(source === 'camera' ? 'camera' : 'library', true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const captionMax = settings.storyCaptionMax;
  const blocked = !storiesOn || !photosOn || suspended;
  const withHeartRate = Boolean(on?.heartRate);

  const post = async () => {
    if (!photo || !canvas.current || blocked) return;
    setBusy(true);
    setError(null);
    try {
      if (stickerRun) await untilReady(stickerReady);
      const shot = await captureRef(canvas, { format: 'jpg', quality: 0.9, width: 1080, height: 1920, result: Platform.OS === 'web' ? 'data-uri' : 'tmpfile' });
      const uri = /^(file|data|content|blob):/.test(shot) ? shot : `file://${shot}`;
      await postStory({ uri, width: 1080, height: 1920, audience, caption: caption.trim() || null, activityId: stickerRun ? runId : null, hasHeartRate: withHeartRate });
      track('story_posted', { with_run: Boolean(stickerRun), with_heart_rate: withHeartRate, audience });
      invalidate(userId);
      router.back();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const healthName = Platform.OS === 'ios' ? 'Apple Health' : 'Health Connect';
  const listCount = list.data?.length ?? 0;

  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={styles.top}>
        <IconButton icon="close" label="Close without posting" color="#FFFFFF" onPress={() => router.back()} />
        <Txt variant="headline" style={{ color: '#FFFFFF', flex: 1, textAlign: 'center' }}>New story</Txt>
        <IconButton icon="image" label="Choose another photo" color="#FFFFFF" onPress={() => void choosePhoto('library', false)} disabled={picking || busy} />
      </View>

      <View style={{ alignItems: 'center', flex: 1, justifyContent: 'center' }}>
        <GestureDetector gesture={gestures}>
          <View ref={canvas} collapsable={false} style={{ width: canvasW, height: canvasH, overflow: 'hidden', backgroundColor: '#15161B', borderRadius: Platform.OS === 'web' ? 0 : 2 }}
            accessibilityLabel={photo ? 'Your story picture. Pinch and drag to place the photo and the sticker.' : 'No photo yet'}>
            {photo ? (
              <Animated.View style={[{ position: 'absolute', left: (canvasW - dispW) / 2, top: (canvasH - dispH) / 2, width: dispW, height: dispH }, photoStyle]}>
                <Image source={{ uri: photo.uri }} style={{ width: dispW, height: dispH }} contentFit="cover" accessible={false} />
              </Animated.View>
            ) : (
              <View style={styles.empty}>
                <Txt style={{ color: '#A6A8B7' }} align="center">{picking ? 'Opening your photos…' : 'Choose a photo to start your story.'}</Txt>
                {!picking ? (
                  <View style={{ gap: spacing.sm, alignSelf: 'stretch', paddingHorizontal: spacing.xl }}>
                    <Button label="Take a photo" icon="camera" onPress={() => void choosePhoto('camera', false)} />
                    <Button label="Choose a photo" icon="image" variant="secondary" onPress={() => void choosePhoto('library', false)} />
                  </View>
                ) : null}
              </View>
            )}
            {stickerRun && on ? (
              <Animated.View pointerEvents="none" style={[{ position: 'absolute', left: 0, top: 0, width: base.w, height: base.h }, stickerStyle]}>
                <StorySticker run={stickerRun} switches={switches} units={units} mapToken={mapToken} onReady={(r) => { stickerReady.current = r; }} />
              </Animated.View>
            ) : null}
            {caption.trim() ? (
              <View pointerEvents="none" style={[styles.caption, { bottom: canvasH * 0.07 }]}>
                <Txt style={{ color: '#FFFFFF', fontSize: canvasW * 0.048, lineHeight: canvasW * 0.064, textAlign: 'center' }}>{caption.trim()}</Txt>
              </View>
            ) : null}
          </View>
        </GestureDetector>
      </View>

      <View style={[styles.panel, { minHeight: PANEL_H }]}>
        {blocked ? (!storiesOn || !photosOn ? <PausedNote feature={!storiesOn ? 'stories_enabled' : 'photo_uploads_enabled'} text="Stories are paused for now. Please try again later." /> : <SuspendedNotice what="account" />) : null}
        {error ? <Banner tone="danger" text={error} /> : null}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
          <Button size="sm" variant="secondary" icon="route" label={stickerRun ? 'Run sticker' : 'Add run sticker'} onPress={() => setSheet('sticker')} disabled={!photo} />
          <Button size="sm" variant="secondary" icon="edit" label={caption.trim() ? 'Caption' : 'Add caption'} onPress={() => setSheet('caption')} disabled={!photo} />
          <Button size="sm" variant="secondary" icon="eye" label={audience === 'followers' ? 'All followers' : `My list (${listCount})`} onPress={() => setSheet('audience')} />
        </ScrollView>
        <Button label={busy ? 'Posting…' : 'Post to your story'} size="lg" arrow onPress={() => void post()} loading={busy} disabled={!photo || busy || blocked || (audience === 'list' && listCount === 0)} />
      </View>

      <Sheet visible={sheet === 'sticker'} title="Run sticker" onClose={() => setSheet(null)}>
        <Txt color="textMuted">Your route with its first and last 200 m and private areas left out, with your numbers. Drag and pinch it on the picture.</Txt>
        {runs.isLoading ? <Txt color="textMuted">Loading your runs…</Txt> : runs.data?.length ? (
          <ListGroup>
            {runs.data.slice(0, 12).map((r) => (
              <Row key={r.id} icon="record" title={r.title ?? fmtDate(r.started_at)} subtitle={`${fmtDate(r.started_at)} · ${fmtDistance(r.distance_m, units, 2)}`}
                right={r.id === runId ? <Txt variant="label" color="primary">On</Txt> : undefined}
                onPress={() => { setRunId(r.id); setSwitches(DEFAULT_SWITCHES); }} />
            ))}
          </ListGroup>
        ) : <Txt color="textMuted">No runs in the last 60 days.</Txt>}
        {runId && preview.isLoading ? <Txt color="textMuted">Getting the run ready…</Txt> : null}
        {runId && preview.error ? <Banner tone="danger" text={friendlyError(preview.error)} /> : null}
        {stickerRun && available ? (
          <View style={{ gap: spacing.md }}>
            {available.map ? (
              <Segmented label="Sticker style" value={switches.map ? 'map' : 'numbers'} onChange={(v) => setSwitches((s) => ({ ...s, map: v === 'map' }))}
                options={[{ value: 'map', label: 'Map and numbers' }, { value: 'numbers', label: 'Numbers only' }]} />
            ) : <Txt variant="caption">Once its ends are hidden, too little of this route is left to show, so the sticker shows numbers only.</Txt>}
            <Toggle label="Pace" value={switches.pace} onChange={(v) => setSwitches((s) => ({ ...s, pace: v }))} />
            {available.cells ? <Toggle label="Cells claimed" value={switches.cells} onChange={(v) => setSwitches((s) => ({ ...s, cells: v }))} /> : null}
            {available.heartRate ? (
              <Toggle label="Average heart rate" description={`From ${healthName} on this phone. It is drawn into the picture only, never sent anywhere as a number.`}
                value={switches.heartRate} onChange={(v) => setSwitches((s) => ({ ...s, heartRate: v }))} />
            ) : null}
            <Button label="Remove sticker" variant="secondary" icon="trash" onPress={() => { setRunId(null); setSheet(null); }} />
          </View>
        ) : null}
        <Button label="Done" onPress={() => setSheet(null)} />
      </Sheet>

      <Sheet visible={sheet === 'caption'} title="Caption" onClose={() => setSheet(null)}>
        <TextField label="Caption" labelHidden value={caption} onChangeText={setCaption} multiline maxLength={captionMax} placeholder="Say something about it" hint={`${caption.length} / ${captionMax}`} autoFocus />
        <Button label="Done" onPress={() => setSheet(null)} />
      </Sheet>

      <Sheet visible={sheet === 'audience'} title="Who sees it" onClose={() => setSheet(null)}>
        <Segmented label="Who sees it" value={audience} onChange={setAudience} options={[{ value: 'followers', label: 'All followers' }, { value: 'list', label: 'My list' }]} />
        <Txt color="textMuted">
          {audience === 'followers'
            ? 'Everyone who follows you sees it for a day. People you block never do.'
            : listCount ? `Only the ${listCount} ${listCount === 1 ? 'person' : 'people'} on your list see it for a day.` : 'Your list is empty. Add followers to it first.'}
        </Txt>
        <Button label="Edit My list" variant="secondary" icon="edit" onPress={() => { setSheet(null); router.push('/settings/story-list'); }} />
        <Button label="Done" onPress={() => setSheet(null)} />
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000' },
  top: { height: TOP_H, flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.sm },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.lg, padding: spacing.lg },
  caption: { position: 'absolute', left: '8%', right: '8%', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 14, backgroundColor: 'rgba(0,0,0,0.55)' },
  panel: { gap: spacing.sm, paddingHorizontal: spacing.md, paddingTop: spacing.sm, justifyContent: 'flex-end' }
});
