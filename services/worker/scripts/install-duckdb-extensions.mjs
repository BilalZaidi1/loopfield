// Installs the DuckDB extension the board reads Overture Maps with (httpfs, for S3) into
// DUCKDB_EXTENSION_DIRECTORY when the image is built, so the worker never downloads code at run time
// (it starts DuckDB with autoinstall_known_extensions = false).
import { DuckDBInstance } from '@duckdb/node-api';

const dir = process.env.DUCKDB_EXTENSION_DIRECTORY;
if (!dir) {
  console.error('DUCKDB_EXTENSION_DIRECTORY is not set');
  process.exit(1);
}
const db = await DuckDBInstance.create(':memory:', { extension_directory: dir });
const c = await db.connect();
await c.run('install httpfs; load httpfs;');
const r = await c.runAndReadAll(`select extension_name, extension_version, install_path from duckdb_extensions() where extension_name = 'httpfs' and installed`);
const rows = await r.getRowObjectsJson();
if (!rows.length) {
  console.error('httpfs did not install');
  process.exit(1);
}
console.log(JSON.stringify(rows));
c.closeSync();
db.closeSync();
