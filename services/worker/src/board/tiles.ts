import { cellToBoundary, cellToChildren, cellToLatLng, getResolution, isValidCell } from 'h3-js';

/** Board tiles are H3 resolution 5 (about 250 km²); blocks, which carry a country and a city, are resolution 7. */
export const TILE_RESOLUTION = 5;
export const BLOCK_RESOLUTION = 7;
/** A tile's cells reach a little past its own hexagon; their resolution-9 ancestors show how far. */
const FRAME_RESOLUTION = 9;
/** About 300 m around that, so edges and strips just outside are clipped cleanly. */
const FRAME_MARGIN_DEG = 0.003;

export type BBox = readonly [minLng: number, minLat: number, maxLng: number, maxLat: number];

export interface Block {
  /** H3 index as a decimal string (how the database stores it). */
  block: string;
  lng: number;
  lat: number;
}

export interface TileFrame {
  /** H3 index as h3-js writes it. */
  tile: string;
  /** The same index as a decimal string. */
  tileDec: string;
  /** Box holding every cell of the tile: the data is read for it and clipped to it. */
  bbox: BBox;
  /** The tile's 49 resolution-7 blocks with their centres. */
  blocks: Block[];
}

export const h3ToDec = (h: string): string => BigInt(`0x${h}`).toString();
export const decToH3 = (dec: string): string => BigInt(dec).toString(16);

/** Accepts a tile as h3-js writes it or as the database stores it. */
export function tileFrame(tile: string): TileFrame {
  const hex = /^\d+$/.test(tile) ? decToH3(tile) : tile.toLowerCase();
  if (!isValidCell(hex) || getResolution(hex) !== TILE_RESOLUTION) throw new Error(`not a board tile: ${tile}`);
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const cell of cellToChildren(hex, FRAME_RESOLUTION)) {
    for (const [lat, lng] of cellToBoundary(cell)) {
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
  }
  // The rest of the system draws cells as plain lng/lat polygons, which cannot cross the antimeridian.
  if (maxLng - minLng > 180) throw new Error(`tile ${hex} crosses the antimeridian, which the board does not support`);
  const bbox: BBox = [
    Math.max(-180, minLng - FRAME_MARGIN_DEG),
    Math.max(-90, minLat - FRAME_MARGIN_DEG),
    Math.min(180, maxLng + FRAME_MARGIN_DEG),
    Math.min(90, maxLat + FRAME_MARGIN_DEG)
  ];
  const blocks = cellToChildren(hex, BLOCK_RESOLUTION).map((b) => {
    const [lat, lng] = cellToLatLng(b);
    return { block: h3ToDec(b), lng, lat };
  });
  return { tile: hex, tileDec: h3ToDec(hex), bbox, blocks };
}
