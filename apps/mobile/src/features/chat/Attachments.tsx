import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { Icon } from '@/components/icons';
import { Txt } from '@/components/ui';
import { useChatMediaUrl } from '@/chat/media';
import { fmtVoiceTime } from '@/chat/format';
import type { ChatAttachment } from '@/chat/types';
import { radius, spacing, usePalette } from '@/theme/tokens';

/** What the full-screen viewer needs for one photo or video (kept short: it travels as a route parameter). */
export interface ViewerItem {
  k: 'image' | 'video';
  p: string;
  t: string;
  l: string;
}

function Tile({ a, all, size, mine }: { a: ChatAttachment; all: ChatAttachment[]; size: { w: number; h: number }; mine: boolean }) {
  const p = usePalette();
  const remote = useChatMediaUrl(a.kind === 'video' ? a.thumb_path : a.path);
  const uri = a.localThumbUri ?? (a.kind === 'image' ? a.localUri : undefined) ?? remote.data ?? undefined;
  const waiting = a.status === 'pending' || a.status === 'processing';
  const rejected = a.status === 'rejected';
  // Opens the viewer on this item; the others of the message are a swipe away.
  const open = () => {
    const viewable = all.filter((x) => x.kind !== 'voice' && x.status !== 'rejected' && (x.path || x.localUri));
    const at = viewable.findIndex((x) => x.id === a.id);
    if (at < 0) return;
    const items: ViewerItem[] = viewable.map((x) => ({ k: x.kind === 'video' ? 'video' : 'image', p: x.path ?? '', t: x.thumb_path ?? '', l: x.localUri ?? '' }));
    router.push({ pathname: '/inbox/media', params: { items: JSON.stringify(items), index: String(at) } });
  };
  return (
    <Pressable
      onPress={open}
      accessibilityRole="imagebutton"
      accessibilityLabel={rejected ? `${a.kind === 'video' ? 'Video' : 'Photo'} could not be sent` : a.kind === 'video' ? `Video, ${fmtVoiceTime(a.duration_ms ?? 0)}. Opens full screen.` : 'Photo. Opens full screen.'}
      style={{ width: size.w, height: size.h, borderRadius: radius.sm, overflow: 'hidden', backgroundColor: mine ? 'rgba(255,255,255,0.18)' : p.surfaceSunken, alignItems: 'center', justifyContent: 'center' }}>
      {uri && !rejected ? <Image source={{ uri }} style={{ width: '100%', height: '100%' }} contentFit="cover" transition={120} accessible={false} /> : null}
      {rejected ? <Txt variant="caption" color="textMuted" align="center">Could not be sent</Txt> : null}
      {a.kind === 'video' && !rejected ? (
        <View style={{ position: 'absolute', alignItems: 'center', justifyContent: 'center', width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <Icon name="play" color="#FFFFFF" size={22} />
        </View>
      ) : null}
      {a.kind === 'video' && a.duration_ms ? (
        <View style={{ position: 'absolute', right: 6, bottom: 6, paddingHorizontal: 6, borderRadius: radius.pill, backgroundColor: 'rgba(0,0,0,0.55)' }}>
          <Txt variant="micro" style={{ color: '#FFFFFF' }}>{fmtVoiceTime(a.duration_ms)}</Txt>
        </View>
      ) : null}
      {waiting && !uri ? <ActivityIndicator color={p.textMuted} /> : null}
    </Pressable>
  );
}

/** Photos and videos of one message: one large, two side by side, or a grid (the fourth tile shows "+n"). */
export function MediaGrid({ items, mine, width }: { items: ChatAttachment[]; mine: boolean; width: number }) {
  const gap = 4;
  if (!items.length) return null;
  if (items.length === 1) {
    const a = items[0]!;
    const ratio = a.width && a.height ? Math.min(Math.max(a.height / a.width, 0.56), 1.33) : 0.75;
    return <Tile a={a} all={items} size={{ w: width, h: Math.round(width * ratio) }} mine={mine} />;
  }
  const half = Math.floor((width - gap) / 2);
  const shown = items.slice(0, 4);
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap, width }}>
      {shown.map((a, i) => (
        <View key={a.id}>
          <Tile a={a} all={items} size={{ w: half, h: half }} mine={mine} />
          {i === 3 && items.length > 4 ? (
            <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: radius.sm, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' }}>
              <Txt variant="headline" style={{ color: '#FFFFFF' }}>+{items.length - 3}</Txt>
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
}

const SPEEDS = [1, 1.5, 2] as const;

/** One voice note plays at a time: starting another pauses the one playing. */
const nowPlaying: { id: string | null; pause: (() => void) | null } = { id: null, pause: null };
function claimPlayback(id: string, pause: () => void) {
  if (nowPlaying.id && nowPlaying.id !== id) nowPlaying.pause?.();
  nowPlaying.id = id;
  nowPlaying.pause = pause;
}

function Waveform({ bars, progress, fg, dim }: { bars: number[]; progress: number; fg: string; dim: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', height: 28, gap: 2 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {bars.map((h, i) => (
        <View key={i} style={{ flex: 1, height: Math.max(3, Math.round((h / 100) * 26)), borderRadius: 2, backgroundColor: i / bars.length < progress ? fg : dim }} />
      ))}
    </View>
  );
}

function PlayDisc({ playing, loading, mine, fg, onPress, label }: { playing: boolean; loading: boolean; mine: boolean; fg: string; onPress: () => void; label: string }) {
  const p = usePalette();
  return (
    <Pressable onPress={onPress} disabled={loading} accessibilityRole="button" accessibilityLabel={label}
      style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: mine ? 'rgba(255,255,255,0.22)' : p.primarySoft }}>
      {loading ? <ActivityIndicator color={fg} /> : <Icon name={playing ? 'pause' : 'play'} color={fg} size={20} />}
    </Pressable>
  );
}

/** The player itself, mounted on first play (no native player or link for notes nobody plays). */
function ActiveVoice({ a, uri, mine, speed, fg, dim, bars, onSpeedRow }: { a: ChatAttachment; uri: string; mine: boolean; speed: number; fg: string; dim: string; bars: number[]; onSpeedRow: ReactNode }) {
  const p = usePalette();
  const player = useAudioPlayer({ uri }, { updateInterval: 200 });
  const status = useAudioPlayerStatus(player);
  const duration = status.duration > 0 ? status.duration * 1000 : a.duration_ms ?? 0;
  const progress = duration > 0 ? Math.min(1, (status.currentTime * 1000) / duration) : 0;

  useEffect(() => {
    claimPlayback(a.id, () => player.pause());
    player.play();
  }, [player, a.id]);
  useEffect(() => {
    player.setPlaybackRate(speed);
  }, [player, speed]);
  useEffect(() => {
    if (status.didJustFinish) void player.seekTo(0);
  }, [status.didJustFinish, player]);

  const toggle = () => {
    if (status.playing) player.pause();
    else {
      claimPlayback(a.id, () => player.pause());
      player.play();
    }
  };
  return (
    <>
      <PlayDisc playing={status.playing} loading={false} mine={mine} fg={fg} onPress={toggle} label={status.playing ? 'Pause voice note' : `Play voice note, ${fmtVoiceTime(duration)}`} />
      <View style={{ flex: 1, gap: 2 }}>
        <Waveform bars={bars} progress={progress} fg={fg} dim={dim} />
        <Txt variant="micro" style={{ color: mine ? 'rgba(255,255,255,0.85)' : p.textMuted }}>
          {fmtVoiceTime(status.playing || status.currentTime > 0 ? status.currentTime * 1000 : duration)}
        </Txt>
      </View>
      {onSpeedRow}
    </>
  );
}

/** Inline voice note: play and pause, a waveform that fills as it plays, and speed. */
export function VoiceNote({ a, mine, speed, onSpeed }: { a: ChatAttachment; mine: boolean; speed: number; onSpeed: (s: number) => void }) {
  const p = usePalette();
  const [active, setActive] = useState(false);
  const remote = useChatMediaUrl(active && !a.localUri ? a.path : null);
  const uri = a.localUri ?? remote.data ?? null;
  const bars = a.waveform?.length ? a.waveform : new Array(40).fill(20);
  const fg = mine ? '#FFFFFF' : p.primary;
  const dim = mine ? 'rgba(255,255,255,0.45)' : p.borderStrong;
  const nextSpeed = SPEEDS[(SPEEDS.indexOf(speed as (typeof SPEEDS)[number]) + 1) % SPEEDS.length]!;
  const speedButton = (
    <Pressable onPress={() => onSpeed(nextSpeed)} accessibilityRole="button" accessibilityLabel={`Playback speed ${speed} times. Change to ${nextSpeed} times.`} hitSlop={8}
      style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: radius.pill, backgroundColor: mine ? 'rgba(255,255,255,0.22)' : p.surfaceAlt }}>
      <Txt variant="micro" style={{ color: fg }}>{speed}×</Txt>
    </Pressable>
  );
  const ready = a.status === 'ready' || Boolean(a.localUri);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minWidth: 220 }}>
      {active && uri ? (
        <ActiveVoice a={a} uri={uri} mine={mine} speed={speed} fg={fg} dim={dim} bars={bars} onSpeedRow={speedButton} />
      ) : (
        <>
          <PlayDisc
            playing={false}
            loading={active && !uri && !remote.error}
            mine={mine}
            fg={fg}
            onPress={() => setActive(true)}
            label={ready ? `Play voice note, ${fmtVoiceTime(a.duration_ms ?? 0)}` : 'Voice note, still being checked'}
          />
          <View style={{ flex: 1, gap: 2 }}>
            <Waveform bars={bars} progress={0} fg={fg} dim={dim} />
            <Txt variant="micro" style={{ color: mine ? 'rgba(255,255,255,0.85)' : p.textMuted }}>
              {remote.error ? 'Could not load' : fmtVoiceTime(a.duration_ms ?? 0)}
            </Txt>
          </View>
          {speedButton}
        </>
      )}
    </View>
  );
}
