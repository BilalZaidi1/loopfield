import type { JobHandler } from '../../../../supabase/functions/_shared/jobs/context.ts';
import { OvertureSource, OVERTURE_ROOT, type BoardSource } from './overture.ts';
import { prepareBoardTileJob } from './prepare.ts';

export { OvertureSource, OVERTURE_ROOT } from './overture.ts';
export type { BoardFeature, BoardSource, DivisionRow } from './overture.ts';
export { prepareBoardTile, placesFor } from './prepare.ts';
export { tileFrame } from './tiles.ts';

/** Board settings from the worker's environment (all optional). */
export interface BoardEnv {
  /** BOARD_DATA_ROOT: Overture's bucket by default; a local folder with the same layout works too. */
  root?: string;
  /** DUCKDB_EXTENSION_DIRECTORY: where the image installed httpfs. */
  extensionDirectory?: string;
  /** DUCKDB_MEMORY_LIMIT, e.g. 256MB. */
  memoryLimit?: string;
  /** DUCKDB_THREADS. */
  threads?: number;
}

export function boardEnv(get: (key: string) => string | undefined): BoardEnv {
  const threads = Number(get('DUCKDB_THREADS'));
  return {
    root: get('BOARD_DATA_ROOT') || OVERTURE_ROOT,
    extensionDirectory: get('DUCKDB_EXTENSION_DIRECTORY') || undefined,
    memoryLimit: get('DUCKDB_MEMORY_LIMIT') || undefined,
    threads: Number.isFinite(threads) && threads > 0 ? threads : undefined
  };
}

/** Handlers only the worker runs. The data source opens on the first tile, so other queues never load DuckDB. */
export function boardHandlers(env: BoardEnv): { handlers: Record<string, JobHandler>; close(): void } {
  let source: BoardSource | null = null;
  const get = () => (source ??= new OvertureSource(env));
  return {
    handlers: { prepare_board_tile: prepareBoardTileJob(get) },
    close: () => {
      source?.close();
      source = null;
    }
  };
}
