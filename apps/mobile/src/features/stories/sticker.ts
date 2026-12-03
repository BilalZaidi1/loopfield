import { fmtDistance, fmtDuration, fmtPace, type Units } from '@/lib/format';

/**
 * The run sticker on a story: built from the share card's data (the server's trimmed route, first and last
 * 200 m and private areas left out, on a street map) plus distance, time and pace, and optionally cells
 * claimed and the run's average heart rate. Heart rate is read from the phone's health store when the story
 * is made and drawn into the picture: it is never sent anywhere as a value.
 */
export interface StickerRun {
  distanceM: number | null;
  elapsedMs: number | null;
  paceSecPerKm: number | null;
  /** The server's trimmed route (encoded segments); null or empty when too little is left to show. */
  route: string[] | null;
  /** Land cells the run claimed on a published result; null when none. */
  cells: number | null;
  /** The run's average from the phone's health store; null when the phone has no heart rate for it. */
  avgHr: number | null;
}

export interface StickerSwitches {
  /** Map and numbers (on), or numbers only (off). */
  map: boolean;
  pace: boolean;
  cells: boolean;
  heartRate: boolean;
}

/** Heart rate is off until the runner switches it on for this story. */
export const DEFAULT_SWITCHES: StickerSwitches = { map: true, pace: true, cells: true, heartRate: false };

/** Which switches this run can offer: no map without a route left to show, no heart rate without data. */
export function stickerAvailability(run: StickerRun): { map: boolean; cells: boolean; heartRate: boolean } {
  return {
    map: Boolean(run.route && run.route.length > 0),
    cells: (run.cells ?? 0) > 0,
    heartRate: run.avgHr != null && Number.isFinite(run.avgHr) && run.avgHr > 0
  };
}

/** The switches as they apply to this run: anything it can't offer is off. */
export function effectiveSwitches(sw: StickerSwitches, run: StickerRun): StickerSwitches {
  const a = stickerAvailability(run);
  return { map: sw.map && a.map, pace: sw.pace, cells: sw.cells && a.cells, heartRate: sw.heartRate && a.heartRate };
}

export interface StickerStat {
  key: 'distance' | 'time' | 'pace' | 'cells' | 'heart_rate';
  label: string;
  value: string;
}

/** The numbers on the sticker, in order: distance and time always, then pace, cells and heart rate when on. */
export function stickerStats(run: StickerRun, sw: StickerSwitches, units: Units): StickerStat[] {
  const on = effectiveSwitches(sw, run);
  const out: StickerStat[] = [
    { key: 'distance', label: 'Distance', value: fmtDistance(run.distanceM, units, run.distanceM != null && run.distanceM >= 10_000 ? 1 : 2) },
    { key: 'time', label: 'Time', value: fmtDuration(run.elapsedMs) }
  ];
  if (on.pace && run.paceSecPerKm) out.push({ key: 'pace', label: 'Pace', value: fmtPace(run.paceSecPerKm, units) });
  if (on.cells && run.cells) out.push({ key: 'cells', label: 'Cells claimed', value: run.cells.toLocaleString('en') });
  if (on.heartRate && run.avgHr) out.push({ key: 'heart_rate', label: 'Avg heart rate', value: `${Math.round(run.avgHr)} bpm` });
  return out;
}

/** The sticker's size before scaling, in points: wider than tall with numbers only, a card with the map. */
export function stickerBaseSize(withMap: boolean, statCount: number): { w: number; h: number } {
  const rows = Math.ceil(Math.max(2, statCount) / 2);
  const stats = 18 + rows * 38;
  return withMap ? { w: 220, h: 150 + stats } : { w: 240, h: 26 + stats };
}

export const STICKER_SCALE = { min: 0.5, max: 2.4 } as const;

export const clampScale = (s: number) => Math.min(STICKER_SCALE.max, Math.max(STICKER_SCALE.min, Number.isFinite(s) ? s : 1));

/**
 * Keeps a dragged sticker on the picture: its centre stays inside the canvas with at least a quarter of the
 * sticker showing. Positions are the sticker's centre, in canvas points.
 */
export function clampCenter(x: number, y: number, scale: number, base: { w: number; h: number }, canvas: { w: number; h: number }): { x: number; y: number } {
  const hw = (base.w * clampScale(scale)) / 2;
  const hh = (base.h * clampScale(scale)) / 2;
  const minX = Math.min(canvas.w / 2, hw / 2);
  const minY = Math.min(canvas.h / 2, hh / 2);
  return { x: Math.min(canvas.w - minX, Math.max(minX, x)), y: Math.min(canvas.h - minY, Math.max(minY, y)) };
}

/** Where a new sticker goes: centred, in the lower third, sized to fit the picture's width. */
export function defaultPlacement(canvas: { w: number; h: number }, base: { w: number; h: number }): { x: number; y: number; scale: number } {
  const scale = clampScale(Math.min(1, (canvas.w * 0.7) / base.w));
  return { x: canvas.w / 2, y: Math.min(canvas.h - (base.h * scale) / 2 - canvas.h * 0.06, canvas.h * 0.68), scale };
}
