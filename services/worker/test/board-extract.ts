/**
 * A small saved Overture extract for the board tests: features written as GeoParquet-shaped files (WKB geometry,
 * bbox struct, the same columns and nesting as Overture's base, transportation and divisions themes) under
 * `<root>/<release>/theme=…/type=…/part-0.parquet`, so OvertureSource reads them exactly as it reads the bucket.
 * Written at test time from the readable description below; no network is needed.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';

type Position = [number, number];
export type Geometry =
  | { type: 'Point'; coordinates: Position }
  | { type: 'LineString'; coordinates: Position[] }
  | { type: 'Polygon'; coordinates: Position[][] }
  | { type: 'MultiPolygon'; coordinates: Position[][][] };

/** Little-endian ISO WKB, as Overture writes it. */
export function wkb(g: Geometry): Buffer {
  const parts: Buffer[] = [];
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); parts.push(b); };
  const f64 = (n: number) => { const b = Buffer.alloc(8); b.writeDoubleLE(n); parts.push(b); };
  const head = (t: number) => { parts.push(Buffer.from([1])); u32(t); };
  const ring = (r: Position[]) => { u32(r.length); for (const [x, y] of r) { f64(x); f64(y); } };
  const polygon = (p: Position[][]) => { head(3); u32(p.length); p.forEach(ring); };
  switch (g.type) {
    case 'Point': head(1); f64(g.coordinates[0]); f64(g.coordinates[1]); break;
    case 'LineString': head(2); ring(g.coordinates); break;
    case 'Polygon': polygon(g.coordinates); break;
    case 'MultiPolygon': head(6); u32(g.coordinates.length); g.coordinates.forEach(polygon); break;
  }
  return Buffer.concat(parts);
}

const positions = (g: Geometry): Position[] =>
  g.type === 'Point' ? [g.coordinates] : g.type === 'LineString' ? g.coordinates : g.type === 'Polygon' ? g.coordinates.flat() : g.coordinates.flat(2);

/** A rectangle [west, south, east, north] as a closed polygon ring. */
export const box = (w: number, s: number, e: number, n: number): Geometry => ({
  type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]]
});
export const line = (...coords: Position[]): Geometry => ({ type: 'LineString', coordinates: coords });
export const point = (x: number, y: number): Geometry => ({ type: 'Point', coordinates: [x, y] });

export interface FlagRule { values: string[]; between: [number, number] | null }
export interface ExtractFeature {
  id: string;
  geometry: Geometry;
  subtype?: string | null;
  class?: string | null;
  name?: string;
  enName?: string;
  is_intermittent?: boolean | null;
  source_tags?: Record<string, string>;
  rail_flags?: FlagRule[] | null;
  road_flags?: FlagRule[] | null;
  // division_area
  division_id?: string;
  country?: string | null;
  is_land?: boolean;
  is_territorial?: boolean;
}

/** Overture's columns for each type the board reads (a subset of the real ones, same names and nesting). */
const COLUMNS: Record<string, string> = {
  'base/water': 'subtype varchar, class varchar, is_intermittent boolean, is_salt boolean, source_tags map(varchar, varchar)',
  'base/land': 'subtype varchar, class varchar, source_tags map(varchar, varchar)',
  'base/land_use': 'subtype varchar, class varchar, source_tags map(varchar, varchar)',
  'base/infrastructure': 'subtype varchar, class varchar, source_tags map(varchar, varchar)',
  'transportation/segment': 'subtype varchar, class varchar, rail_flags struct("values" varchar[], "between" double[])[], road_flags struct("values" varchar[], "between" double[])[]',
  'divisions/division_area': 'subtype varchar, class varchar, is_land boolean, is_territorial boolean, division_id varchar, country varchar, region varchar'
};

const q = (v: string | null | undefined): string => (v == null ? 'null' : `'${v.replace(/'/g, "''")}'`);
const bool = (v: boolean | null | undefined): string => (v == null ? 'null' : v ? 'true' : 'false');
const map = (m: Record<string, string> | undefined): string =>
  m ? `map([${Object.keys(m).map(q).join(', ')}]::varchar[], [${Object.values(m).map(q).join(', ')}]::varchar[])` : 'null';
const flags = (f: FlagRule[] | null | undefined): string =>
  f == null ? 'null' : `[${f.map((r) => `{'values': [${r.values.map(q).join(', ')}]::varchar[], 'between': ${r.between ? `[${r.between.join(', ')}]::double[]` : 'null::double[]'}}`).join(', ')}]`;

function row(key: string, f: ExtractFeature): string {
  const pts = positions(f.geometry);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const names = f.name || f.enName
    ? `{'primary': ${q(f.name ?? f.enName)}, 'common': ${f.enName ? `map(['en'], [${q(f.enName)}])` : 'null::map(varchar, varchar)'}}`
    : 'null';
  const common = [
    q(f.id), `from_hex('${wkb(f.geometry).toString('hex')}')`,
    `{'xmin': ${Math.min(...xs)}::float, 'xmax': ${Math.max(...xs)}::float, 'ymin': ${Math.min(...ys)}::float, 'ymax': ${Math.max(...ys)}::float}`,
    '1', names, q(f.subtype), q(f.class)
  ];
  switch (key) {
    case 'base/water': return [...common, bool(f.is_intermittent), 'null', map(f.source_tags)].join(', ');
    case 'base/land': case 'base/land_use': case 'base/infrastructure': return [...common, map(f.source_tags)].join(', ');
    case 'transportation/segment': return [...common, flags(f.rail_flags), flags(f.road_flags)].join(', ');
    default: return [...common, bool(f.is_land ?? false), bool(f.is_territorial ?? true), q(f.division_id ?? f.id), q(f.country), 'null'].join(', ');
  }
}

/** Writes the extract: one Parquet file per theme and type, laid out as Overture's release folders. */
export async function writeExtract(root: string, release: string, features: Record<string, ExtractFeature[]>): Promise<void> {
  const db = await DuckDBInstance.create(':memory:');
  const c = await db.connect();
  try {
    for (const [key, cols] of Object.entries(COLUMNS)) {
      const [theme, type] = key.split('/');
      const dir = join(root, release, `theme=${theme}`, `type=${type}`);
      mkdirSync(dir, { recursive: true });
      const table = `t_${theme}_${type}`;
      await c.run(`create table ${table} (id varchar, geometry blob, bbox struct(xmin float, xmax float, ymin float, ymax float), version integer,
                   names struct("primary" varchar, common map(varchar, varchar)), ${cols})`);
      const rows = features[key] ?? [];
      if (rows.length) await c.run(`insert into ${table} values ${rows.map((f) => `(${row(key, f)})`).join(',\n')}`);
      await c.run(`copy ${table} to '${join(dir, 'part-0.parquet')}' (format parquet)`);
    }
  } finally {
    c.closeSync();
    db.closeSync();
  }
}
