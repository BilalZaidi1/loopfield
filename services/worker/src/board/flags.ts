/**
 * Overture's road_flags and rail_flags: rules of flag values, each for the whole segment (between = null) or for
 * a stretch of it (between = [start, end], fractions of its length).
 */
export interface FlagRule {
  values?: readonly string[] | null;
  between?: readonly number[] | null;
}

export type Range = [number, number];

/** Stretches that are not ground to keep off: in a tunnel, or no longer used as a railway or road. */
export const RAIL_SKIP_FLAGS = ['is_tunnel', 'is_abandoned', 'is_disused'] as const;
export const ROAD_SKIP_FLAGS = ['is_tunnel', 'is_abandoned'] as const;

/**
 * The stretches of a segment to keep, as sorted, non-overlapping fractions: everything except where one of
 * `skip` applies. `null` means the whole segment; an empty list means none of it.
 */
export function keptRanges(rules: readonly FlagRule[] | null | undefined, skip: readonly string[]): Range[] | null {
  const dropped: Range[] = [];
  for (const rule of rules ?? []) {
    if (!rule?.values?.some((v) => skip.includes(v))) continue;
    const b = rule.between;
    if (!b || b.length !== 2) return [];
    const a = clamp(Math.min(b[0]!, b[1]!));
    const z = clamp(Math.max(b[0]!, b[1]!));
    if (z > a) dropped.push([a, z]);
  }
  if (!dropped.length) return null;
  dropped.sort((x, y) => x[0] - y[0]);
  const kept: Range[] = [];
  let at = 0;
  for (const [a, z] of dropped) {
    if (a > at) kept.push([at, a]);
    at = Math.max(at, z);
  }
  if (at < 1) kept.push([at, 1]);
  return kept.filter(([a, z]) => z - a > 1e-6);
}

const clamp = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** Parses a flags column read as JSON text (DuckDB `to_json`), tolerating nulls and the single-array form. */
export function parseFlags(json: string | null | undefined): FlagRule[] {
  if (!json) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    // A plain array of flag values applies to the whole segment.
    if (parsed.every((v) => typeof v === 'string')) return [{ values: parsed as string[], between: null }];
    return parsed.filter((r): r is FlagRule => !!r && typeof r === 'object');
  } catch {
    return [];
  }
}
