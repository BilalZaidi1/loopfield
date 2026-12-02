// Deno-only bootstrap shared by edge function entrypoints.
import { SupabaseBlobStore } from './blobs.ts';
import { getSql, serviceClient, type Sql } from './clients.ts';
import { readEnv, type ServerEnv } from './env.ts';
import { toResponse, withCors } from './http.ts';
import { reportError } from './posthog.ts';
import type { BlobStore } from './blobs.ts';

declare const Deno: { env: { get(k: string): string | undefined }; serve(h: (req: Request) => Response | Promise<Response>): void };
/** Supabase's edge runtime keeps a function alive for promises passed to waitUntil; plain Deno has no EdgeRuntime. */
const edgeRuntime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;

export interface Runtime {
  env: ServerEnv;
  sql: Sql;
  blobs: BlobStore;
  report: (err: unknown, context: Record<string, string>) => void;
}

function runtime(name: string): Runtime {
  const env = readEnv((k) => Deno.env.get(k));
  return {
    env,
    sql: getSql(env),
    blobs: new SupabaseBlobStore(serviceClient(env)),
    report: (err, context) => {
      // Errors go to PostHog error tracking; the response never waits for the report.
      const sent = reportError(env, err, 'edge-functions', { function: name, ...context });
      edgeRuntime?.waitUntil(sent);
    }
  };
}

/**
 * `browser: true` marks a user-facing function the web version calls: it answers CORS preflight requests and
 * adds CORS headers for allowed origins (see withCors). Webhooks and the job runner never set it.
 */
export function serve(name: string, handler: (req: Request, rt: Runtime) => Promise<Response>, opts: { browser?: boolean } = {}): void {
  Deno.serve(async (req) => {
    let rt: Runtime | null = null;
    const run = async () => {
      try {
        rt = runtime(name);
        return await handler(req, rt);
      } catch (err) {
        return toResponse(err, rt?.report, { function: name });
      }
    };
    if (!opts.browser) return run();
    const extra = (Deno.env.get('WEB_ALLOWED_ORIGINS') ?? '').split(',').map((o) => o.trim()).filter(Boolean);
    return withCors(req, extra, run);
  });
}
