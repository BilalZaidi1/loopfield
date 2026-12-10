import { useRef } from 'react';
import type { GestureResponderEvent, GestureResponderHandlers } from 'react-native';
import { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';

/**
 * The Map tab's bottom panel has three sizes: docked to one line so the map has the screen, the In view
 * summary, and the full panel with what is around. A vertical swipe on the panel moves between them, and a tap
 * on the dock opens it again (owner's request, 10 Dec).
 */
export type PanelState = 'dock' | 'summary' | 'full';

/** A drag counts as a swipe once it has gone this far (pt), or is still this fast when the finger lifts (pt/ms). */
export const SWIPE_DISTANCE = 48;
export const SWIPE_SPEED = 0.5;
/** How far a touch must travel before the panel takes it, and how much more vertical than sideways it must be. */
const CLAIM_DISTANCE = 10;
const CLAIM_SLOPE = 1.5;
/** A finger that rests this long (ms) before lifting has no speed left. */
const RESTING_MS = 100;

/**
 * Where a vertical swipe leaves the panel. Down: a cell or route on show closes first, then the full panel folds
 * to the summary and the summary to the dock. Up: the dock opens to the summary and the summary to the full
 * panel. While reclaiming the panel stays as it is, and a short, slow drag changes nothing.
 */
export function panelAfterSwipe(
  panel: PanelState,
  dy: number,
  vy: number,
  { detail, reclaiming }: { detail: boolean; reclaiming: boolean }
): { panel: PanelState; closeDetail: boolean } {
  const unchanged = { panel, closeDetail: false };
  if (reclaiming) return unchanged;
  const down = dy >= SWIPE_DISTANCE || (dy > 0 && vy >= SWIPE_SPEED);
  const up = dy <= -SWIPE_DISTANCE || (dy < 0 && vy <= -SWIPE_SPEED);
  if (down) return detail ? { panel, closeDetail: true } : { panel: panel === 'full' ? 'summary' : 'dock', closeDetail: false };
  if (up && !detail) return { panel: panel === 'dock' ? 'summary' : 'full', closeDetail: false };
  return unchanged;
}

/** One size up or down: the grabber's tap and its screen-reader actions. */
export const panelMore = (panel: PanelState): PanelState => (panel === 'dock' ? 'summary' : 'full');
export const panelLess = (panel: PanelState): PanelState => (panel === 'full' ? 'summary' : 'dock');

type Track = { x0: number; y0: number; y: number; t: number; vy: number };
const point = (e: GestureResponderEvent) => ({ x: e.nativeEvent.pageX, y: e.nativeEvent.pageY, t: e.nativeEvent.timestamp });

/**
 * Swipes on the panel: spread `handlers` on the part that can be dragged and put `style` on the panel. Only
 * clearly vertical drags are taken, even ones that start on a button, so taps and sideways moves still reach
 * what is under the finger. The panel follows the finger down, gives a little upwards, and springs back when the
 * finger lifts, while `onRelease(dy, vy)` (pt, pt/ms) decides what the swipe did.
 */
export function usePanelDrag(onRelease: (dy: number, vy: number) => void, enabled: boolean) {
  const drag = useSharedValue(0);
  const track = useRef<Track | null>(null);
  const finish = (dy: number, vy: number) => {
    track.current = null;
    drag.value = withSpring(0, { damping: 24, stiffness: 240 });
    onRelease(dy, vy);
  };
  const handlers: GestureResponderHandlers = {
    // Notes where each touch starts without taking it.
    onStartShouldSetResponderCapture: (e) => {
      const { x, y, t } = point(e);
      track.current = { x0: x, y0: y, y, t, vy: 0 };
      return false;
    },
    onMoveShouldSetResponderCapture: (e) => {
      const s = track.current;
      if (!enabled || !s) return false;
      const { x, y } = point(e);
      return Math.abs(y - s.y0) > CLAIM_DISTANCE && Math.abs(y - s.y0) > Math.abs(x - s.x0) * CLAIM_SLOPE;
    },
    onResponderTerminationRequest: () => false,
    onResponderMove: (e) => {
      const s = track.current;
      if (!s) return;
      const { y, t } = point(e);
      if (t > s.t) s.vy = (y - s.y) / (t - s.t);
      s.y = y;
      s.t = t;
      const dy = y - s.y0;
      drag.value = dy > 0 ? dy : dy / 4;
    },
    onResponderRelease: (e) => {
      const s = track.current;
      const { y, t } = point(e);
      finish(s ? y - s.y0 : 0, s && t - s.t <= RESTING_MS ? s.vy : 0);
    },
    onResponderTerminate: () => finish(0, 0)
  };
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: drag.value }] }));
  return { handlers, style };
}
