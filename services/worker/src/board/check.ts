/**
 * Prepares board tiles from the real Overture release into a database and prints what they hold, to check the
 * data path end to end: before the first deploy, and after adopting a newer release.
 *
 *   SUPABASE_DB_URL=postgres://… npm run board:check -w @loopfield/worker -- [tile …]
 *
 * With no tiles it prepares the Karachi development area. A scratch database with the migrations applied is
 * enough (scripts/test-db.sh --migrate-only); never point it at production. Reading S3 needs httpfs installed in
 * DUCKDB_EXTENSION_DIRECTORY (scripts/install-duckdb-extensions.mjs). GitHub Actions: "Board data check".
 */
import postgres from 'postgres';
import { cellToParent, getResolution, isValidCell, latLngToCell } from 'h3-js';
import type { Sql } from '../../../../supabase/functions/_shared/clients.ts';
import type { JobContext } from '../../../../supabase/functions/_shared/jobs/context.ts';
import { boardEnv } from './index.ts';
import { OvertureSource } from './overture.ts';
import { prepareBoardTile } from './prepare.ts';
import { h3ToDec } from './tiles.ts';

/** The tiles under the development area (66.95–67.15 E, 24.80–24.98 N). */
function karachiTiles(): string[] {
  const tiles = new Set<string>();
  for (let lat = 24.80; lat <= 24.98 + 1e-9; lat += 0.02) {
    for (let lng = 66.95; lng <= 67.15 + 1e-9; lng += 0.02) tiles.add(cellToParent(latLngToCell(lat, lng, 9), 5));
  }
  return [...tiles].sort();
}

const url = process.env.SUPABASE_DB_URL;
if (!url) {
  console.error('Set SUPABASE_DB_URL to a scratch database with the migrations applied.');
  process.exit(2);
}
const asked = process.argv.slice(2).flatMap((a) => a.split(/[\s,]+/)).filter(Boolean);
const bad = asked.filter((t) => !isValidCell(t) || getResolution(t) !== 5);
if (bad.length) {
  console.error(`Not H3 resolution-5 tiles: ${bad.join(', ')}`);
  process.exit(2);
}
const tiles = asked.length ? asked : karachiTiles();
const sql = postgres(url, { max: 2, prepare: false, onnotice: () => {} }) as unknown as Sql;
const source = new OvertureSource(boardEnv((k) => process.env[k]));
const ctx = { sql, log: () => {} } as unknown as JobContext;

let failed = 0;
for (const tile of tiles) {
  const started = Date.now();
  try {
    const done = await prepareBoardTile(ctx, source, tile);
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    const places = await sql`
      select coalesce(country_code, case when disputed then '(disputed)' else '(none)' end) as country, coalesce(city_name, '(no city)') as city, count(*)::int as blocks
        from internal.place_blocks where tile = ${h3ToDec(tile)}::bigint group by 1, 2 order by 3 desc`;
    const named = await sql`
      select kind, name from public.off_board_areas
       where source = 'data' and tile = ${h3ToDec(tile)}::bigint and name is not null and kind <> 'water'
       group by kind, name order by kind, name limit 12`;
    console.log(`\n${tile}  ready in ${seconds} s from ${done.release}`);
    console.log(`  areas: ${JSON.stringify(done.counts)}`);
    console.log(`  places: ${places.map((p) => `${p.country}/${p.city} ×${p.blocks}`).join(', ')}`);
    if (named.length) console.log(`  named: ${named.map((n) => `${n.kind}: ${n.name}`).join('; ')}`);
  } catch (err) {
    failed++;
    console.error(`\n${tile}  FAILED after ${((Date.now() - started) / 1000).toFixed(1)} s: ${(err as Error).message}`);
  }
}
source.close();
await sql.end();
console.log(`\n${tiles.length - failed} of ${tiles.length} tiles prepared.`);
process.exit(failed ? 1 : 0);
