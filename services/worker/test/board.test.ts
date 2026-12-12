import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cellToParent, getResolution, latLngToCell } from 'h3-js';
import { ALL_QUEUES, HANDLERS, runBatch, WORKER_ONLY_QUEUES } from '../../../supabase/functions/_shared/jobs/registry.ts';
import { boardHandlers, OvertureSource, prepareBoardTile, tileFrame } from '../src/board/index.ts';
import { keptRanges, parseFlags, RAIL_SKIP_FLAGS } from '../src/board/flags.ts';
import { assignPlaces, uncovered } from '../src/board/places.ts';
import { box, line, point, writeExtract, type ExtractFeature } from './board-extract.ts';
import { makeCtx } from './helpers.ts';

const TILE = '8542e45bfffffff'; // the Karachi coast west of the city (frame 66.82–67.03 E, 24.73–24.91 N)
const RELEASE = '2026-11-18.0';
const dec = (h: string) => BigInt(`0x${h}`).toString();

/**
 * A coast, a lake, an airport, a railway, a motorway and a border between two countries, plus the features the
 * board must leave alone. Shapes are made up; columns and values follow Overture's schema.
 */
const EXTRACT: Record<string, ExtractFeature[]> = {
  'base/water': [
    { id: 'w-ocean', geometry: box(66.70, 24.60, 67.10, 24.775), subtype: 'ocean', class: 'ocean' },
    { id: 'w-sea-label', geometry: box(66.70, 24.60, 67.10, 24.80), subtype: 'physical', class: 'sea', name: 'Arabian Sea' },
    { id: 'w-lake', geometry: box(66.950, 24.850, 66.960, 24.860), subtype: 'lake', class: 'lake', name: 'Test Lake' },
    { id: 'w-dry-river', geometry: box(66.970, 24.830, 66.975, 24.880), subtype: 'river', class: 'river', is_intermittent: true, name: 'Lyari' },
    { id: 'w-stream-line', geometry: line([66.85, 24.82], [66.86, 24.84]), subtype: 'stream', class: 'stream' },
    { id: 'w-far-lake', geometry: box(67.50, 25.50, 67.51, 25.51), subtype: 'lake', class: 'lake' }
  ],
  'base/land': [
    { id: 'l-marsh', geometry: box(66.83, 24.78, 66.84, 24.79), subtype: 'wetland', class: 'wetland', source_tags: { natural: 'wetland', wetland: 'marsh' } },
    { id: 'l-tidal-flat', geometry: box(66.85, 24.775, 66.87, 24.785), subtype: 'wetland', class: 'wetland', source_tags: { natural: 'wetland', wetland: 'tidalflat' } },
    { id: 'l-beach', geometry: box(66.88, 24.775, 66.90, 24.780), subtype: 'sand', class: 'beach' }
  ],
  'base/land_use': [
    { id: 'u-military', geometry: box(66.995, 24.825, 67.005, 24.835), subtype: 'military', class: 'military', name: 'Test Cantonment' },
    { id: 'u-airfield', geometry: box(66.840, 24.860, 66.845, 24.865), subtype: 'military', class: 'airfield' },
    { id: 'u-park', geometry: box(66.93, 24.85, 66.94, 24.86), subtype: 'park', class: 'park' }
  ],
  'base/infrastructure': [
    { id: 'i-airport', geometry: box(66.87, 24.86, 66.89, 24.88), subtype: 'airport', class: 'international_airport', name: 'Test International' },
    { id: 'i-airport-dot', geometry: point(66.95, 24.89), subtype: 'airport', class: 'airport' },
    { id: 'i-runway', geometry: line([66.98, 24.88], [67.00, 24.88]), subtype: 'airport', class: 'runway' },
    { id: 'i-helipad', geometry: box(66.960, 24.870, 66.961, 24.871), subtype: 'airport', class: 'helipad' }
  ],
  'transportation/segment': [
    { id: 's-rail', geometry: line([66.83, 24.845], [67.02, 24.845]), subtype: 'rail', class: 'standard_gauge', name: 'Main Line',
      rail_flags: [{ values: ['is_tunnel'], between: [0.4, 0.6] }, { values: ['is_bridge'], between: [0.1, 0.2] }] },
    { id: 's-tram', geometry: line([66.83, 24.86], [67.02, 24.86]), subtype: 'rail', class: 'tram' },
    { id: 's-old-rail', geometry: line([66.83, 24.87], [67.02, 24.87]), subtype: 'rail', class: 'standard_gauge', rail_flags: [{ values: ['is_abandoned'], between: null }] },
    { id: 's-motorway', geometry: line([66.90, 24.60], [66.90, 25.00]), subtype: 'road', class: 'motorway', name: 'M-10' },
    { id: 's-street', geometry: line([66.91, 24.74], [66.91, 24.90]), subtype: 'road', class: 'residential' },
    { id: 's-motorway-tunnel', geometry: line([66.92, 24.80], [66.92, 24.82]), subtype: 'road', class: 'motorway', road_flags: [{ values: ['is_tunnel'], between: null }] }
  ],
  'divisions/division_area': [
    { id: 'd-west', geometry: box(66.70, 24.775, 66.93, 25.00), subtype: 'region', class: 'land', country: 'XA', name: 'West Province' },
    { id: 'd-east', geometry: box(66.93, 24.775, 67.10, 25.00), subtype: 'region', class: 'land', country: 'PK', name: 'Sindh' },
    { id: 'd-claim', geometry: box(66.96, 24.855, 67.10, 25.00), subtype: 'region', class: 'land', country: 'XB', name: 'Claimed Hills' },
    { id: 'd-karachi', geometry: box(66.95, 24.80, 67.10, 24.95), subtype: 'locality', class: 'land', country: 'PK', name: 'کراچی', enName: 'Karachi', division_id: 'div-karachi' },
    { id: 'd-kiamari', geometry: box(66.93, 24.775, 67.10, 24.95), subtype: 'localadmin', class: 'land', country: 'PK', name: 'Kiamari', division_id: 'div-kiamari' },
    { id: 'd-pakistan', geometry: box(66.0, 24.0, 68.0, 26.0), subtype: 'country', class: 'maritime', country: 'PK', name: 'Pakistan', is_territorial: true },
    { id: 'd-land-only', geometry: box(66.82, 24.73, 67.03, 24.91), subtype: 'locality', class: 'land', country: 'PK', name: 'Wrong', is_land: true, is_territorial: false }
  ]
};

/** What each block should get, from the same boxes (west/east at 66.93 E, coast at 24.775 N). */
function expectedPlace(lng: number, lat: number) {
  if (lat < 24.775) return { country: 'PK', disputed: false, city: null };
  if (lng < 66.93) return { country: 'XA', disputed: false, city: null };
  const disputed = lng >= 66.96 && lat >= 24.855;
  const city = lng >= 66.95 && lat >= 24.80 && lat <= 24.95 ? 'Karachi' : lat <= 24.95 ? 'Kiamari' : null;
  return { country: disputed ? null : 'PK', disputed, city };
}

describe('board helpers', () => {
  it('the SQL H3 helpers agree with h3-js', async () => {
    const ctx = makeCtx(2);
    try {
      const cells: string[] = [];
      for (let i = 0; i < 40; i++) {
        const lat = -80 + ((i * 37) % 160) + (i % 7) * 0.13;
        const lng = -170 + ((i * 53) % 340) + (i % 5) * 0.11;
        cells.push(latLngToCell(lat, lng, [5, 7, 9, 11, 15][i % 5]!));
      }
      for (const c of cells) {
        const res = getResolution(c);
        for (const r of [0, 5, 7, res]) {
          if (r > res) continue;
          const [row] = await ctx.sql`select internal.h3_parent(${dec(c)}::bigint, ${r})::text as p, internal.h3_resolution(${dec(c)}::bigint) as res`;
          expect(row!.p).toBe(dec(cellToParent(c, r)));
          expect(row!.res).toBe(res);
        }
      }
      const [none] = await ctx.sql`select internal.h3_parent(${dec(cells[0]!)}::bigint, 15) as p`;
      expect(none!.p).toBeNull();
    } finally {
      await ctx.sql.end();
    }
  });

  it('keeps railways and motorways outside tunnels and off disused track', () => {
    expect(keptRanges([], RAIL_SKIP_FLAGS)).toBeNull();
    expect(keptRanges([{ values: ['is_bridge'], between: [0.1, 0.2] }], RAIL_SKIP_FLAGS)).toBeNull();
    expect(keptRanges([{ values: ['is_tunnel'], between: [0.4, 0.6] }], RAIL_SKIP_FLAGS)).toEqual([[0, 0.4], [0.6, 1]]);
    expect(keptRanges([{ values: ['is_tunnel'], between: [0.5, 0.8] }, { values: ['is_disused'], between: [0.7, 1] }], RAIL_SKIP_FLAGS)).toEqual([[0, 0.5]]);
    expect(keptRanges([{ values: ['is_tunnel'], between: null }], RAIL_SKIP_FLAGS)).toEqual([]);
    expect(keptRanges(parseFlags('["is_abandoned"]'), RAIL_SKIP_FLAGS)).toEqual([]);
    expect(parseFlags('not json')).toEqual([]);
    expect(parseFlags(null)).toEqual([]);
  });

  it('gives a block in two countries no country, and the smallest city', () => {
    const blocks = [{ block: '1', lng: 0, lat: 0 }, { block: '2', lng: 1, lat: 1 }, { block: '3', lng: 2, lat: 2 }];
    const hits = [
      { divisionId: 'r1', subtype: 'region', country: 'AA', name: 'R1', bbox: [-1, -1, 3, 3] as const, contains: [0, 1] },
      { divisionId: 'r2', subtype: 'region', country: 'BB', name: 'R2', bbox: [0.5, 0.5, 3, 3] as const, contains: [1] },
      { divisionId: 'big', subtype: 'locality', country: 'AA', name: 'Big Town', bbox: [-1, -1, 3, 3] as const, contains: [0, 1] },
      { divisionId: 'small', subtype: 'locality', country: 'AA', name: 'Small Town', bbox: [-0.5, -0.5, 0.5, 0.5] as const, contains: [0] },
      { divisionId: 'county', subtype: 'county', country: 'AA', name: 'County', bbox: [-0.1, -0.1, 0.1, 0.1] as const, contains: [0] }
    ];
    const places = assignPlaces(blocks, hits);
    expect(places[0]).toEqual({ block: '1', country: 'AA', disputed: false, city_id: 'small', city: 'Small Town' });
    expect(places[1]).toEqual({ block: '2', country: null, disputed: true, city_id: 'big', city: 'Big Town' });
    expect(places[2]).toEqual({ block: '3', country: null, disputed: false, city_id: null, city: null });
    expect(uncovered(blocks, hits)).toEqual([2]);
  });

  it('refuses a cell that is not a board tile', () => {
    expect(() => tileFrame('8b42e4432d5cfff')).toThrow(/not a board tile/);
    const f = tileFrame(dec(TILE));
    expect(f.tile).toBe(TILE);
    expect(f.blocks).toHaveLength(49);
    expect(f.bbox[0]).toBeLessThan(66.83);
    expect(f.bbox[2]).toBeGreaterThan(67.02);
  });
});

describe('board tiles from a saved Overture extract', () => {
  const root = mkdtempSync(join(tmpdir(), 'loopfield-board-'));
  const ctx = makeCtx(4);
  const source = new OvertureSource({ root, threads: 1 });

  beforeAll(async () => {
    await writeExtract(root, RELEASE, EXTRACT);
    await ctx.sql`delete from internal.board_tiles where tile = ${dec(TILE)}::bigint`;
    await ctx.sql`delete from internal.place_blocks where tile = ${dec(TILE)}::bigint`;
    await ctx.sql`select internal.clear_board_tile(${dec(TILE)}::bigint)`;
  });
  afterAll(async () => {
    source.close();
    await ctx.sql.end();
    rmSync(root, { recursive: true, force: true });
  });

  const areas = () => ctx.sql`
    select kind, feature_id, name, extensions.st_area(geom) as area_m2, tile::text as tile, release
      from public.off_board_areas where source = 'data' and tile = ${dec(TILE)}::bigint order by feature_id`;
  const covers = async (id: string, lng: number, lat: number) => {
    const [r] = await ctx.sql`
      select extensions.st_intersects(geom, extensions.st_setsrid(extensions.st_makepoint(${lng}, ${lat}), 4326)::extensions.geography) as hit
        from public.off_board_areas where feature_id = ${id} and tile = ${dec(TILE)}::bigint`;
    return r?.hit === true;
  };

  it('keeps water, military land, airports, railways and motorways, and nothing else', async () => {
    const done = await prepareBoardTile(ctx, source, TILE);
    expect(done.release).toBe(RELEASE);
    const rows = await areas();
    expect(rows.map((r) => `${r.kind}:${r.feature_id}`)).toEqual([
      'airport:i-airport', 'airport:i-runway', 'water:l-marsh', 'motorway:s-motorway', 'railway:s-rail',
      'airport:u-airfield', 'military:u-military', 'water:w-lake', 'water:w-ocean'
    ]);
    expect(rows.find((r) => r.feature_id === 'w-lake')!.name).toBe('Test Lake');
    expect(rows.every((r) => r.release === RELEASE)).toBe(true);
    expect(done.counts).toMatchObject({ water: 3, military: 1, airport: 3, railway: 1, motorway: 1, blocks: 49 });
    const [tile] = await ctx.sql`select status, release, attempts, last_error from internal.board_tiles where tile = ${dec(TILE)}::bigint`;
    expect(tile).toMatchObject({ status: 'ready', release: RELEASE, last_error: null });
  });

  it('clips the sea to the tile, cuts the railway at its tunnel and widens lines into strips', async () => {
    const f = tileFrame(TILE);
    const [ocean] = await ctx.sql`
      select extensions.st_coveredby(geom::extensions.geometry, extensions.st_makeenvelope(${f.bbox[0]}, ${f.bbox[1]}, ${f.bbox[2]}, ${f.bbox[3]}, 4326)) as inside
        from public.off_board_areas where feature_id = 'w-ocean' and tile = ${dec(TILE)}::bigint`;
    expect(ocean!.inside).toBe(true);
    // The tunnel is 40–60 % along the line (66.906–66.944 E); the ends either side stay off-limits.
    expect(await covers('s-rail', 66.85, 24.845)).toBe(true);
    expect(await covers('s-rail', 66.925, 24.845)).toBe(false);
    expect(await covers('s-rail', 67.00, 24.845)).toBe(true);
    // Strips: about 4 m either side of a railway, 12 m of a motorway, 15 m of a runway.
    expect(await covers('s-rail', 66.85, 24.845 + 3 / 111_000)).toBe(true);
    expect(await covers('s-rail', 66.85, 24.845 + 8 / 111_000)).toBe(false);
    expect(await covers('s-motorway', 66.90 + 10 / 101_000, 24.80)).toBe(true);
    expect(await covers('s-motorway', 66.90 + 20 / 101_000, 24.80)).toBe(false);
    expect(await covers('i-runway', 66.99, 24.88 + 12 / 111_000)).toBe(true);
    // The motorway is cut at the frame's edge, not drawn to its far ends outside the tile.
    expect(await covers('s-motorway', 66.90, 24.90)).toBe(true);
    expect(await covers('s-motorway', 66.90, 24.95)).toBe(false);
    expect(await covers('s-motorway', 66.90, 24.65)).toBe(false);
  });

  it('gives each block its country and city, with a disputed strip and the sea in the country', async () => {
    const f = tileFrame(TILE);
    const rows = await ctx.sql`select block::text as block, country_code, disputed, city_id, city_name, release from internal.place_blocks where tile = ${dec(TILE)}::bigint`;
    expect(rows).toHaveLength(49);
    const byBlock = new Map(rows.map((r) => [r.block as string, r]));
    for (const b of f.blocks) {
      const want = expectedPlace(b.lng, b.lat);
      const got = byBlock.get(b.block)!;
      expect({ country: got.country_code, disputed: got.disputed, city: got.city_name }, `block at ${b.lng.toFixed(3)}, ${b.lat.toFixed(3)}`).toEqual(want);
      if (want.city === 'Karachi') expect(got.city_id).toBe('div-karachi');
    }
    const kinds = new Set(f.blocks.map((b) => JSON.stringify(expectedPlace(b.lng, b.lat))));
    expect(kinds.size).toBeGreaterThanOrEqual(5); // sea, west, Karachi, Kiamari and disputed blocks all occur
    const [xa] = await ctx.sql`select name, status from public.countries where code = 'XA'`;
    expect(xa).toMatchObject({ name: 'XA', status: 'open' });
  });

  it('prepares a tile again without duplicating anything', async () => {
    const before = (await areas()).length;
    await prepareBoardTile(ctx, source, dec(TILE));
    expect((await areas()).length).toBe(before);
    const [n] = await ctx.sql`select count(*)::int as n from internal.place_blocks where tile = ${dec(TILE)}::bigint`;
    expect(n!.n).toBe(49);
  });

  it('records a failure on the tile and keeps what an earlier preparation wrote', async () => {
    const broken = new OvertureSource({ root: join(root, 'missing') });
    try {
      await expect(prepareBoardTile(ctx, broken, TILE)).rejects.toThrow();
    } finally {
      broken.close();
    }
    const [tile] = await ctx.sql`select status, last_error from internal.board_tiles where tile = ${dec(TILE)}::bigint`;
    expect(tile!.status).toBe('ready'); // a ready tile keeps its data while a refresh fails
    expect(String(tile!.last_error)).toMatch(/missing|No files found/i);
    expect((await areas()).length).toBe(9);
    // A tile that never got ready shows as failed.
    const other = latLngToCell(24.95, 67.20, 5);
    await expect(prepareBoardTile(ctx, new OvertureSource({ root: join(root, 'missing') }), other)).rejects.toThrow();
    const [fresh] = await ctx.sql`select status, attempts from internal.board_tiles where tile = ${dec(other)}::bigint`;
    expect(fresh).toMatchObject({ status: 'failed', attempts: 1 });
    await ctx.sql`delete from internal.board_tiles where tile = ${dec(other)}::bigint`;
  });

  it('runs as the worker-only prepare_board_tile job, which the edge runner never claims', async () => {
    const other = latLngToCell(24.90, 67.05, 5); // a neighbouring tile: the extract's features reach into it
    await ctx.sql`delete from internal.jobs where queue = 'board'`;
    const [asked] = await ctx.sql`select internal.request_board_tiles(array[${dec(other)}::bigint, ${dec(TILE)}::bigint, ${dec(other)}::bigint]) as waiting`;
    expect(asked!.waiting).toBe(1); // TILE is ready already
    const [again] = await ctx.sql`select internal.request_board_tiles(array[${dec(other)}::bigint]) as waiting`;
    expect(again!.waiting).toBe(1);
    const jobs = await ctx.sql`select kind, payload, status from internal.jobs where queue = 'board'`;
    expect(jobs).toEqual([{ kind: 'prepare_board_tile', payload: { tile: dec(other) }, status: 'queued' }]);

    expect(ALL_QUEUES).not.toContain('board');
    const edge = await runBatch(ctx, 'edge-test', undefined, 5);
    expect((await ctx.sql`select status from internal.jobs where queue = 'board'`)[0]!.status).toBe('queued');
    expect(edge.claimed).toBeGreaterThanOrEqual(0);

    const board = boardHandlers({ root, threads: 1 });
    try {
      const r = await runBatch(ctx, 'worker-test', [...WORKER_ONLY_QUEUES], 5, () => {}, { ...HANDLERS, ...board.handlers });
      expect(r).toMatchObject({ claimed: 1, succeeded: 1, failed: 0 });
    } finally {
      board.close();
    }
    const [tile] = await ctx.sql`select status, counts from internal.board_tiles where tile = ${dec(other)}::bigint`;
    expect(tile!.status).toBe('ready');
    expect((tile!.counts as Record<string, number>).blocks).toBe(49);
    await ctx.sql`select internal.clear_board_tile(${dec(other)}::bigint)`;
    await ctx.sql`delete from internal.place_blocks where tile = ${dec(other)}::bigint`;
    await ctx.sql`delete from internal.board_tiles where tile = ${dec(other)}::bigint`;
  });
});
