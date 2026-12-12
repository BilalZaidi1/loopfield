import type { BBox, Block } from './tiles.ts';

/** Overture division_area subtypes the board reads, smallest first. */
export const CITY_SUBTYPES = ['locality', 'localadmin', 'county'] as const;
/** Read first: they give each block a country without loading whole countries. */
export const AREA_SUBTYPES = ['locality', 'localadmin', 'county', 'macrocounty', 'region', 'macroregion', 'dependency'] as const;
/** Read only for blocks that none of the above contains (open water near a coast, places without regions). */
export const COUNTRY_SUBTYPES = ['country'] as const;

export interface DivisionHit {
  divisionId: string;
  subtype: string;
  country: string | null;
  name: string | null;
  bbox: BBox;
  /** Positions in the tile's block list whose centres the area contains. */
  contains: readonly number[];
}

export interface BlockPlace {
  block: string;
  country: string | null;
  disputed: boolean;
  city_id: string | null;
  city: string | null;
}

const cityRank = (subtype: string): number => {
  const i = (CITY_SUBTYPES as readonly string[]).indexOf(subtype);
  return i < 0 ? Infinity : i;
};
const boxArea = (b: BBox): number => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);

/**
 * Each block's country and city from the areas containing its centre. A block inside areas of more than one
 * country is disputed and gets none (it still counts in its city and in the world). The city is the smallest
 * locality, local administrative area or county containing it.
 */
export function assignPlaces(blocks: readonly Block[], hits: readonly DivisionHit[]): BlockPlace[] {
  return blocks.map((b, i) => {
    const inside = hits.filter((h) => h.contains.includes(i));
    const countries = new Set(inside.map((h) => h.country?.toUpperCase()).filter((c): c is string => !!c && /^[A-Z]{2}$/.test(c)));
    const disputed = countries.size > 1;
    const city = inside
      .filter((h) => cityRank(h.subtype) < Infinity && h.name)
      .sort((x, y) => cityRank(x.subtype) - cityRank(y.subtype) || boxArea(x.bbox) - boxArea(y.bbox) || x.divisionId.localeCompare(y.divisionId))[0];
    return {
      block: b.block,
      country: disputed || countries.size === 0 ? null : [...countries][0]!,
      disputed,
      city_id: city?.divisionId ?? null,
      city: city?.name ?? null
    };
  });
}

/** Positions of the blocks that no area contains. */
export function uncovered(blocks: readonly Block[], hits: readonly DivisionHit[]): number[] {
  const covered = new Set(hits.flatMap((h) => h.contains));
  return blocks.map((_, i) => i).filter((i) => !covered.has(i));
}

/** Whether a box contains a point (cheap pre-check before asking PostGIS). */
export const boxContains = (b: BBox, lng: number, lat: number): boolean => lng >= b[0] && lng <= b[2] && lat >= b[1] && lat <= b[3];
