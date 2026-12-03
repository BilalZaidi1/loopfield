import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Image } from 'expo-image';
import { Txt } from '@/components/ui';
import { LoopMark } from '@/components/Brand';
import { RouteSketch } from '@/features/share/RouteSketch';
import { SHARE_LOOK } from '@/features/share/ShareCard';
import { buildSketch, staticMapUrl } from '@/features/share/sketch';
import type { Units } from '@/lib/format';
import { effectiveSwitches, stickerBaseSize, stickerStats, type StickerRun, type StickerSwitches } from './sticker';

const PAD_MAP = 10;
const PAD_NUMBERS = 12;
const GAP = 8;
/** Height of the map slot inside a map sticker (stickerBaseSize allows 150 for slot, padding and gap). */
export const STICKER_MAP_H = 150 - PAD_MAP - GAP;

type Load = 'loading' | 'ready' | 'failed';

/**
 * The run sticker, drawn at its base size (the editor scales it): the trimmed route on a street map with the
 * numbers under it, or the numbers alone. The same look as the share card. `onReady` says when the map has
 * loaded or failed, so the story picture is never taken half-drawn.
 */
export function StorySticker({ run, switches, units, mapToken, onReady }: {
  run: StickerRun;
  switches: StickerSwitches;
  units: Units;
  /** Public Mapbox token for the street map; without one the route is drawn on its own. */
  mapToken: string | null;
  onReady?: (ready: boolean) => void;
}) {
  const on = effectiveSwitches(switches, run);
  const stats = stickerStats(run, switches, units);
  const base = stickerBaseSize(on.map, stats.length);
  const pad = on.map ? PAD_MAP : PAD_NUMBERS;
  const inner = base.w - pad * 2;
  // Projected on each change of run or style; the compiler memoizes the rest.
  const sketch = on.map ? buildSketch({ route: run.route }, inner, STICKER_MAP_H, 12) : null;
  const mapUrl = sketch ? staticMapUrl(sketch.view, inner, STICKER_MAP_H, mapToken) : null;
  const [load, setLoad] = useState<{ url: string; state: Load } | null>(null);
  const mapState: Load | null = mapUrl ? (load?.url === mapUrl ? load.state : 'loading') : null;
  const ready = mapState !== 'loading';
  useEffect(() => {
    onReady?.(ready);
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  const showMap = Boolean(mapUrl) && mapState !== 'failed';
  const label = `Run sticker: ${stats.map((s) => `${s.label} ${s.value}`).join(', ')}`;

  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label}
      style={{ width: base.w, height: base.h, padding: pad, gap: GAP, borderRadius: 18, backgroundColor: 'rgba(16,17,20,0.88)', overflow: 'hidden' }}>
      {on.map ? (
        <View style={{ height: STICKER_MAP_H, borderRadius: 12, overflow: 'hidden', backgroundColor: SHARE_LOOK.panel }}>
          {showMap && mapUrl ? (
            <Image source={{ uri: mapUrl }} style={{ position: 'absolute', left: 0, top: 0, width: inner, height: STICKER_MAP_H }} contentFit="fill" cachePolicy="memory-disk"
              accessible={false} onLoad={() => setLoad({ url: mapUrl, state: 'ready' })} onError={() => setLoad({ url: mapUrl, state: 'failed' })} />
          ) : null}
          <RouteSketch input={{ route: run.route }} sketch={sketch} width={inner} height={STICKER_MAP_H} rounded={false} background={SHARE_LOOK.panel}
            colors={showMap ? SHARE_LOOK.sketchOnMap : SHARE_LOOK.sketch} overMap={showMap} />
          <View style={{ position: 'absolute', left: 8, top: 8 }}>
            <LoopMark size={18} ring={SHARE_LOOK.violet} dot={SHARE_LOOK.orange} />
          </View>
        </View>
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 14 }}>
          <LoopMark size={14} ring={SHARE_LOOK.violet} dot={SHARE_LOOK.orange} />
          <Txt variant="micro" style={{ color: SHARE_LOOK.muted, fontSize: 10, lineHeight: 14 }}>Loopfield</Txt>
        </View>
      )}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 2 }}>
        {stats.map((s) => (
          <View key={s.key} style={{ width: '50%', height: 36, paddingRight: 6 }}>
            <Txt variant="micro" style={{ color: SHARE_LOOK.muted, fontSize: 11, lineHeight: 14 }} numberOfLines={1}>{s.label}</Txt>
            <Txt variant="headline" style={{ color: SHARE_LOOK.white, fontSize: 18, lineHeight: 22 }} numberOfLines={1} tabular adjustsFontSizeToFit minimumFontScale={0.7}>{s.value}</Txt>
          </View>
        ))}
      </View>
    </View>
  );
}
