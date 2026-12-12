import { scrubText } from '../../../../supabase/functions/_shared/core/index.ts';
import type { Sql } from '../../../../supabase/functions/_shared/clients.ts';
import { NonRetryableError, type JobContext, type JobHandler } from '../../../../supabase/functions/_shared/jobs/context.ts';
import type { BoardFeature, BoardSource, DivisionRow } from './overture.ts';
import { AREA_SUBTYPES, assignPlaces, boxContains, COUNTRY_SUBTYPES, uncovered, type BlockPlace, type DivisionHit } from './places.ts';
import { tileFrame, type Block, type TileFrame } from './tiles.ts';

/** Areas per insert call: enough to keep round trips few, small enough to keep each statement modest. */
const BATCH = 200;

export interface PreparedTile {
  tile: string;
  release: string;
  counts: Record<string, unknown>;
}

/** Asks PostGIS which block centres a division area contains (geometry stays the database's call). */
async function hitsFor(sql: Sql, rows: AsyncIterable<DivisionRow>, blocks: readonly Block[]): Promise<DivisionHit[]> {
  const hits: DivisionHit[] = [];
  for await (const row of rows) {
    // Only the centres inside the area's box are worth a geometry test.
    const candidates = blocks.map((b, i) => ({ b, i })).filter(({ b }) => boxContains(row.bbox, b.lng, b.lat));
    if (!candidates.length) continue;
    const points = candidates.map(({ b }) => [b.lng, b.lat]);
    const [r] = await sql`select internal.points_in_geometry(${row.wkb}, ${sql.json(points as never)}::jsonb) as inside`;
    const inside = (r?.inside as number[] | null) ?? [];
    if (!inside.length) continue;
    hits.push({ divisionId: row.divisionId, subtype: row.subtype, country: row.country, name: row.name, bbox: row.bbox, contains: inside.map((k) => candidates[k]!.i) });
  }
  return hits;
}

/** Country and city for every block of the tile: smaller areas first, whole countries only where those leave gaps. */
export async function placesFor(sql: Sql, source: BoardSource, release: string, frame: TileFrame): Promise<BlockPlace[]> {
  const centre = (b: Block) => [b.lng, b.lat] as const;
  const hits = await hitsFor(sql, source.divisions(release, frame.bbox, AREA_SUBTYPES, frame.blocks.map(centre)), frame.blocks);
  const gaps = uncovered(frame.blocks, hits);
  if (gaps.length) {
    const subset = gaps.map((i) => frame.blocks[i]!);
    const more = await hitsFor(sql, source.divisions(release, frame.bbox, COUNTRY_SUBTYPES, subset.map(centre)), subset);
    hits.push(...more.map((h) => ({ ...h, contains: h.contains.map((k) => gaps[k]!) })));
  }
  return assignPlaces(frame.blocks, hits);
}

/**
 * Prepares one board tile from the pinned release: reads its water, military land, airports, railways, motorways
 * and divisions, then replaces the tile's data areas and blocks in one short transaction and marks it ready.
 * Idempotent per tile and release; a failure is recorded on the tile and the job retries with backoff.
 */
export async function prepareBoardTile(ctx: JobContext, source: BoardSource, tile: string): Promise<PreparedTile> {
  let frame: TileFrame;
  try {
    frame = tileFrame(tile);
  } catch (err) {
    throw new NonRetryableError(String((err as Error).message));
  }
  const [started] = await ctx.sql`select internal.start_board_tile(${frame.tileDec}::bigint) as release`;
  const release = started?.release as string | null;
  if (!release) throw new NonRetryableError('no Overture release is pinned (internal.board_releases)');
  try {
    const features: BoardFeature[] = [];
    for await (const f of source.features(release, frame.bbox)) features.push(f);
    const places = await placesFor(ctx.sql, source, release, frame);
    const frameJson = [...frame.bbox];
    const counts = await ctx.sql.begin(async (tx) => {
      await tx`select internal.clear_board_tile(${frame.tileDec}::bigint)`;
      for (let i = 0; i < features.length; i += BATCH) {
        await tx`select internal.add_board_areas(${frame.tileDec}::bigint, ${release}, ${tx.json(frameJson as never)}::jsonb, ${tx.json(features.slice(i, i + BATCH) as never)}::jsonb)`;
      }
      await tx`select internal.set_place_blocks(${frame.tileDec}::bigint, ${release}, ${tx.json(places as never)}::jsonb)`;
      const [done] = await tx`select internal.finish_board_tile(${frame.tileDec}::bigint, ${release}) as counts`;
      return (done?.counts ?? {}) as Record<string, unknown>;
    });
    ctx.log('board tile prepared', { tile: frame.tile, release, read: features.length, counts });
    return { tile: frame.tile, release, counts };
  } catch (err) {
    const message = scrubText(String((err as Error)?.message ?? err)).slice(0, 1500);
    await ctx.sql`select internal.fail_board_tile(${frame.tileDec}::bigint, ${message})`.catch(() => undefined);
    throw err;
  }
}

/** The `prepare_board_tile` job (queue "board", worker only: DuckDB is a native module). */
export function prepareBoardTileJob(source: () => BoardSource): JobHandler {
  return async (payload, ctx) => {
    const tile = payload.tile;
    if (typeof tile !== 'string' || !tile) throw new NonRetryableError('payload.tile missing');
    await prepareBoardTile(ctx, source(), tile);
  };
}
