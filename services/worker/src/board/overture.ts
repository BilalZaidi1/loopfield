import { DuckDBInstance } from '@duckdb/node-api';
import { keptRanges, parseFlags, RAIL_SKIP_FLAGS, ROAD_SKIP_FLAGS, type Range } from './flags.ts';
import type { BBox } from './tiles.ts';

/** Off-board kinds that come from the data (manual places are drawn in the back office). */
export type AreaKind = 'water' | 'military' | 'airport' | 'railway' | 'motorway';

/** One feature of the data that keeps ground off the board, as internal.add_board_areas takes it. */
export interface BoardFeature {
  kind: AreaKind;
  id: string;
  name: string | null;
  /** Geometry as hex WKB, exactly as the data stores it. */
  wkb: string;
  /** Lines only: the stretches to keep (outside tunnels and disused track); null = all of it. */
  keep: Range[] | null;
  /** Lines only: half-width of the strip they keep off, in metres; polygons use 0. */
  width_m: number;
}

export interface DivisionRow {
  divisionId: string;
  subtype: string;
  country: string | null;
  name: string | null;
  bbox: BBox;
  wkb: string;
}

/** Where the board reads its data from: Overture Maps, or a saved extract laid out the same way (tests). */
export interface BoardSource {
  features(release: string, bbox: BBox): AsyncIterable<BoardFeature>;
  /** Division areas of the given subtypes whose box holds at least one of the points ([lng, lat]). */
  divisions(release: string, bbox: BBox, subtypes: readonly string[], points: ReadonlyArray<readonly [number, number]>): AsyncIterable<DivisionRow>;
  close(): void;
}

/** Half-widths of the strips that lines keep off the board, in metres (about half of each one's usual width). */
export const STRIP_HALF_WIDTH_M = { railway: 4, motorway: 12, runway: 15 } as const;

/** Overture's public bucket (anonymous S3 in us-west-2); the release and theme/type folders go below it. */
export const OVERTURE_ROOT = 's3://overturemaps-us-west-2/release';

export interface OvertureOptions {
  /** OVERTURE_ROOT, or a local folder with the same layout (`<release>/theme=…/type=…/*.parquet`). */
  root?: string;
  /** Where the image installed DuckDB's extensions (httpfs); nothing is downloaded at run time. */
  extensionDirectory?: string;
  memoryLimit?: string;
  threads?: number;
}

const RELEASE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}\.[0-9]+$/;
const NAME = `coalesce(map_extract(names.common, 'en')[1], names.primary)`;
const POLYGON = `left(hex(geometry), 10) in ('0103000000', '0106000000', '0000000003', '0000000006')`;
const LINE = `left(hex(geometry), 10) in ('0102000000', '0105000000', '0000000002', '0000000005')`;
const AIRPORT_CLASSES = ['airport', 'international_airport', 'military_airport', 'municipal_airport', 'private_airport', 'regional_airport', 'seaplane_airport', 'airstrip', 'runway'];

const num = (v: number): string => {
  if (!Number.isFinite(v)) throw new Error('non-finite coordinate');
  return v.toFixed(7);
};
const list = (values: readonly string[]): string => values.map((v) => `'${v.replace(/'/g, "''")}'`).join(', ');
const boxFilter = (b: BBox): string =>
  `bbox.xmin <= ${num(b[2])} and bbox.xmax >= ${num(b[0])} and bbox.ymin <= ${num(b[3])} and bbox.ymax >= ${num(b[1])}`;

/**
 * Reads the board's features for a box from Overture's GeoParquet files with DuckDB. Only rows whose bounding box
 * meets the tile are read (row groups are skipped on their statistics), and geometry comes back as WKB for PostGIS,
 * which stays the authority for every shape: DuckDB needs no spatial extension, only httpfs for S3.
 */
export class OvertureSource implements BoardSource {
  private readonly root: string;
  private instance: Promise<DuckDBInstance> | null = null;

  constructor(private readonly options: OvertureOptions = {}) {
    this.root = (options.root ?? OVERTURE_ROOT).replace(/\/+$/, '');
    if (/['\\]/.test(this.root)) throw new Error('invalid board data root');
  }

  private get remote(): boolean {
    return /^(s3|https?):\/\//.test(this.root);
  }

  /** One DuckDB instance for the process; each read gets its own connection, so jobs can run side by side. */
  private open(): Promise<DuckDBInstance> {
    this.instance ??= (async () => {
      const config: Record<string, string> = {
        threads: String(this.options.threads ?? 2),
        memory_limit: this.options.memoryLimit ?? '256MB',
        autoinstall_known_extensions: 'false'
      };
      if (this.options.extensionDirectory) config.extension_directory = this.options.extensionDirectory;
      const instance = await DuckDBInstance.create(':memory:', config);
      const c = await instance.connect();
      try {
        // Releases never change, so file footers are kept between tiles.
        // Geometry stays WKB (no spatial extension is used, whatever is installed).
        await c.run(`load parquet; set global parquet_metadata_cache = true; set global enable_geoparquet_conversion = false;`);
        if (this.remote) await c.run(`load httpfs; set global s3_region = 'us-west-2'; set global enable_http_metadata_cache = true;`);
      } finally {
        c.closeSync();
      }
      return instance;
    })();
    this.instance.catch(() => (this.instance = null));
    return this.instance;
  }

  private scan(release: string, theme: string, type: string): string {
    if (!RELEASE.test(release)) throw new Error(`invalid release ${release}`);
    return `read_parquet('${this.root}/${release}/theme=${theme}/type=${type}/*.parquet', hive_partitioning = false)`;
  }

  private async *rows(sql: string): AsyncGenerator<Record<string, unknown>> {
    const c = await (await this.open()).connect();
    try {
      const result = await c.stream(sql);
      for await (const chunk of result.yieldRowObjectJson()) yield* chunk as Record<string, unknown>[];
    } finally {
      c.closeSync();
    }
  }

  async *features(release: string, bbox: BBox): AsyncGenerator<BoardFeature> {
    const box = boxFilter(bbox);
    const polygon = (kind: AreaKind, r: Record<string, unknown>): BoardFeature => ({
      kind, id: String(r.id), name: (r.name as string | null) ?? null, wkb: String(r.wkb), keep: null, width_m: 0
    });

    // Water: sea (Overture's ocean pieces), lakes, reservoirs, ponds, and rivers and canals mapped as areas.
    // Physical features (named bays, seas) only label water and overlap it; intermittent water is dry ground.
    for await (const r of this.rows(`
      select id, hex(geometry) as wkb, ${NAME} as name from ${this.scan(release, 'base', 'water')}
       where ${box} and ${POLYGON} and subtype <> 'physical' and coalesce(is_intermittent, false) = false`)) {
      yield polygon('water', r);
    }
    // Wetlands and mangroves are water too; tidal flats are ground.
    for await (const r of this.rows(`
      select id, hex(geometry) as wkb, ${NAME} as name from ${this.scan(release, 'base', 'land')}
       where ${box} and ${POLYGON} and subtype = 'wetland'
         and not coalesce(list_contains(map_extract(source_tags, 'wetland'), 'tidalflat'), false)`)) {
      yield polygon('water', r);
    }
    // Military land, and military airfields mapped as land use.
    for await (const r of this.rows(`
      select id, hex(geometry) as wkb, ${NAME} as name, class from ${this.scan(release, 'base', 'land_use')}
       where ${box} and ${POLYGON} and (subtype = 'military' or class = 'airfield')`)) {
      yield polygon(r.class === 'airfield' ? 'airport' : 'military', r);
    }
    // Airports of every size; a strip mapped only as a runway line keeps a strip of ground off.
    for await (const r of this.rows(`
      select id, hex(geometry) as wkb, ${NAME} as name, class, ${LINE} as is_line from ${this.scan(release, 'base', 'infrastructure')}
       where ${box} and subtype = 'airport' and class in (${list(AIRPORT_CLASSES)})
         and (${POLYGON} or (class in ('runway', 'airstrip') and ${LINE}))`)) {
      yield r.is_line ? { ...polygon('airport', r), width_m: STRIP_HALF_WIDTH_M.runway } : polygon('airport', r);
    }
    // Railways (standard and narrow gauge) and motorways, outside tunnels where the data marks them. Trams,
    // light rail, subways and every other road are normal ground.
    for await (const r of this.rows(`
      select id, hex(geometry) as wkb, ${NAME} as name, subtype, to_json(rail_flags)::varchar as rail_flags, to_json(road_flags)::varchar as road_flags
        from ${this.scan(release, 'transportation', 'segment')}
       where ${box} and ${LINE}
         and ((subtype = 'rail' and class in ('standard_gauge', 'narrow_gauge')) or (subtype = 'road' and class = 'motorway'))`)) {
      const rail = r.subtype === 'rail';
      const keep = keptRanges(parseFlags((rail ? r.rail_flags : r.road_flags) as string | null), rail ? RAIL_SKIP_FLAGS : ROAD_SKIP_FLAGS);
      if (keep && keep.length === 0) continue;
      yield { ...polygon(rail ? 'railway' : 'motorway', r), keep, width_m: rail ? STRIP_HALF_WIDTH_M.railway : STRIP_HALF_WIDTH_M.motorway };
    }
  }

  async *divisions(release: string, bbox: BBox, subtypes: readonly string[], points: ReadonlyArray<readonly [number, number]>): AsyncGenerator<DivisionRow> {
    if (!points.length || !subtypes.length) return;
    // Only areas whose box holds a block centre: a box that merely meets the tile cannot contain one.
    const holds = points.map(([lng, lat]) => `(bbox.xmin <= ${num(lng)} and bbox.xmax >= ${num(lng)} and bbox.ymin <= ${num(lat)} and bbox.ymax >= ${num(lat)})`).join(' or ');
    for await (const r of this.rows(`
      select division_id, subtype, country, ${NAME} as name, bbox.xmin as xmin, bbox.ymin as ymin, bbox.xmax as xmax, bbox.ymax as ymax,
             hex(geometry) as wkb
        from ${this.scan(release, 'divisions', 'division_area')}
       where ${boxFilter(bbox)} and coalesce(is_territorial, false) and subtype in (${list(subtypes)}) and (${holds})`)) {
      yield {
        divisionId: String(r.division_id),
        subtype: String(r.subtype),
        country: (r.country as string | null) ?? null,
        name: (r.name as string | null) ?? null,
        bbox: [Number(r.xmin), Number(r.ymin), Number(r.xmax), Number(r.ymax)],
        wkb: String(r.wkb)
      };
    }
  }

  close(): void {
    const instance = this.instance;
    this.instance = null;
    void instance?.then((i) => i.closeSync()).catch(() => undefined);
  }
}
