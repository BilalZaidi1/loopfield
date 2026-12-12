/**
 * Long-running job worker. Polls the durable `internal.jobs` queue with SKIP LOCKED, runs the shared
 * handlers, retries with backoff and dead-letters after max attempts. Safe to run several replicas, and safe
 * to run beside the `jobs` edge function: each job is claimed once.
 *   WORKER_QUEUES=board  (default: every queue, the worker-only "board" queue included)
 *   WORKER_CONCURRENCY=2   WORKER_POLL_MS=1000
 * Board tiles (queue "board") read Overture Maps with DuckDB: BOARD_DATA_ROOT, DUCKDB_EXTENSION_DIRECTORY,
 * DUCKDB_MEMORY_LIMIT and DUCKDB_THREADS (see src/board/index.ts).
 */
import { createServer } from 'node:http';
import { scrubText } from '../../../supabase/functions/_shared/core/index.ts';
import { SupabaseBlobStore } from '../../../supabase/functions/_shared/blobs.ts';
import { closeSql, getSql, serviceClient } from '../../../supabase/functions/_shared/clients.ts';
import { readEnv } from '../../../supabase/functions/_shared/env.ts';
import { buildIntegrations } from '../../../supabase/functions/_shared/integrations.ts';
import { ALL_QUEUES, HANDLERS, runBatch, WORKER_ONLY_QUEUES } from '../../../supabase/functions/_shared/jobs/registry.ts';
import { reportError } from '../../../supabase/functions/_shared/posthog.ts';
import type { JobContext } from '../../../supabase/functions/_shared/jobs/context.ts';
import { boardEnv, boardHandlers } from './board/index.ts';

const env = readEnv((k) => process.env[k]);

// Errors go to PostHog error tracking in the background; shutdown waits for reports still being sent.
const pendingReports = new Set<Promise<void>>();
function report(err: unknown, tags: Record<string, string> = {}): void {
  const sent = reportError(env, err, 'worker', tags);
  pendingReports.add(sent);
  void sent.finally(() => pendingReports.delete(sent));
}

const configured = (process.env.WORKER_QUEUES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const queues = configured.length ? configured : [...ALL_QUEUES, ...WORKER_ONLY_QUEUES];
const board = boardHandlers(boardEnv((k) => process.env[k]));
const handlers = { ...HANDLERS, ...board.handlers };
const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 2);
const pollMs = Number(process.env.WORKER_POLL_MS ?? 1000);
const ctx: JobContext = {
  sql: getSql(env, concurrency + 2),
  blobs: new SupabaseBlobStore(serviceClient(env)),
  env,
  integrations: buildIntegrations(env),
  log: (message, data) => console.log(JSON.stringify({ level: 'info', message: scrubText(message), ...(data ? { data: JSON.parse(scrubText(JSON.stringify(data))) } : {}) }))
};

let running = true;
let lastBatchAt = Date.now();
let busy = 0;
async function loop(slot: number) {
  const workerId = `node-${process.pid}-${slot}`;
  while (running) {
    try {
      busy++;
      const r = await runBatch(ctx, workerId, queues, 5, (err, job) => report(err, { job: job.kind }), handlers).finally(() => busy--);
      lastBatchAt = Date.now();
      if (r.claimed === 0) await new Promise((res) => setTimeout(res, pollMs));
    } catch (err) {
      console.error(JSON.stringify({ level: 'error', message: scrubText(String((err as Error).message)) }));
      report(err);
      await new Promise((res) => setTimeout(res, pollMs * 5));
    }
  }
}

// Health endpoint for container orchestrators. A board tile can take a few minutes to read, so a batch still
// running counts as healthy for longer than an idle poll does.
const server = createServer((_req, res) => {
  const since = Date.now() - lastBatchAt;
  const healthy = since < 60_000 || (busy > 0 && since < 15 * 60_000);
  res.writeHead(healthy ? 200 : 503, { 'content-type': 'application/json' }).end(JSON.stringify({ healthy }));
}).listen(Number(process.env.PORT ?? 8080));

async function shutdown() {
  running = false;
  server.close();
  await new Promise((r) => setTimeout(r, 2000));
  await Promise.allSettled([...pendingReports]);
  board.close();
  await closeSql();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

console.log(JSON.stringify({ level: 'info', message: 'worker started', queues, concurrency }));
await Promise.all(Array.from({ length: concurrency }, (_, i) => loop(i)));
