/** Voice note waveform helpers (no native code, so they are easy to test). */

/** Recording level (dBFS, -160…0) as a bar height 0…100; quieter than -60 dB is silence. */
export function meterToLevel(db: number | null | undefined): number {
  if (typeof db !== 'number' || !Number.isFinite(db)) return 0;
  const clamped = Math.max(-60, Math.min(0, db));
  return Math.round(((clamped + 60) / 60) * 100);
}

/** A fixed number of bars from the level samples: the loudest sample of each slice. */
export function downsample(levels: number[], bars = 40): number[] {
  if (!levels.length) return new Array(bars).fill(4);
  const out: number[] = [];
  for (let i = 0; i < bars; i++) {
    const from = Math.floor((i * levels.length) / bars);
    const to = Math.max(from + 1, Math.floor(((i + 1) * levels.length) / bars));
    let peak = 0;
    for (let j = from; j < to && j < levels.length; j++) peak = Math.max(peak, levels[j]!);
    out.push(Math.max(4, Math.min(100, peak)));
  }
  return out;
}
