import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { pgArray, serverSecret, type Sql } from '../../../supabase/functions/_shared/clients.ts';
import { ConfigError, requireKeys, readEnv } from '../../../supabase/functions/_shared/env.ts';
import { allowedWebOrigin, HttpError, toResponse, withCors } from '../../../supabase/functions/_shared/http.ts';
import { runBatch } from '../../../supabase/functions/_shared/jobs/registry.ts';
import { reportError } from '../../../supabase/functions/_shared/posthog.ts';
import { DB_URL, makeCtx } from './helpers.ts';

/** Behaviour that only shows up on a fresh runtime — the situation of every edge-function cold start. */
describe('edge runtime cold start', () => {
  it('claims jobs on the very first query of a fresh connection', async () => {
    // Regression: sql.array() sent "a,b" (not {a,b}) before postgres.js had fetched array types.
    const fresh = postgres(DB_URL, { max: 1, prepare: false, onnotice: () => {} }) as unknown as Sql;
    try {
      const ctx = { ...makeCtx(1), sql: fresh };
      await expect(runBatch(ctx, 'cold-start-test', undefined, 1)).resolves.toMatchObject({ failed: 0 });
    } finally {
      await (fresh as unknown as { end(): Promise<void> }).end();
    }
  });

  it('round-trips arrays with quotes, backslashes and commas as one bind parameter', async () => {
    const fresh = postgres(DB_URL, { max: 1, prepare: false, onnotice: () => {} }) as unknown as Sql;
    try {
      const values = ['plain', 'with,comma', 'quote"inside', 'back\\slash', '{braces}', ''];
      const [row] = await fresh`select ${pgArray(values)}::text[] as v, ${pgArray([])}::uuid[] as empty, ${pgArray([1n, 2n])}::bigint[] as n`;
      expect(row!.v).toEqual(values);
      expect(row!.empty).toEqual([]);
      expect(row!.n.map(String)).toEqual(['1', '2']);
    } finally {
      await (fresh as unknown as { end(): Promise<void> }).end();
    }
  });
});

describe('edge function error mapping', () => {
  it('reports a missing integration as 503 not_configured, never as a generic failure', async () => {
    const env = readEnv((k) => ({ SUPABASE_URL: 'http://x', SUPABASE_SECRET_KEY: 'k', SUPABASE_DB_URL: 'postgres://x' })[k]);
    let thrown: unknown;
    try {
      requireKeys(env, ['RESEND_API_KEY']);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ConfigError);
    const reported: unknown[] = [];
    const res = toResponse(thrown, (e) => reported.push(e));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'not_configured' });
    expect(reported).toHaveLength(1);
  });

  it('maps HTTP errors and database rejections without leaking internals', async () => {
    expect(toResponse(new HttpError(401, 'unauthenticated')).status).toBe(401);
    expect(toResponse({ code: 'P0429', message: 'slow down' }).status).toBe(429);
    const internal = toResponse(new Error('connection to 10.0.0.1 failed for user x@example.com'), () => {});
    expect(internal.status).toBe(500);
    expect(await internal.json()).toEqual({ error: 'internal_error' });
  });
});

describe('error reports to PostHog error tracking', () => {
  /** A stand-in for PostHog's capture endpoint that records what it receives. */
  async function capture(): Promise<{ host: string; received: Array<{ path: string; body: Record<string, any> }>; close: () => void }> {
    const received: Array<{ path: string; body: Record<string, any> }> = [];
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', () => {
        received.push({ path: req.url ?? '', body: JSON.parse(raw) });
        res.end('{"status":"Ok"}');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return { host: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received, close: () => server.close() };
  }

  it('sends one scrubbed, personless $exception event with the job, environment and release', async () => {
    const ph = await capture();
    try {
      const env = { POSTHOG_KEY: 'phc_test', POSTHOG_HOST: ph.host, ENVIRONMENT: 'staging', RELEASE: 'abc123' };
      await reportError(env, new Error('settle failed for runner@example.com at 24.860712, 67.001123'), 'worker', { job: 'settle_loop' });
      expect(ph.received).toHaveLength(1);
      const { path, body } = ph.received[0]!;
      expect(path).toBe('/i/v0/e/');
      expect(body).toMatchObject({ api_key: 'phc_test', event: '$exception' });
      expect(body.properties).toMatchObject({ service: 'worker', environment: 'staging', release: 'abc123', job: 'settle_loop', $process_person_profile: false });
      expect(body.properties.$exception_list[0]).toMatchObject({ type: 'Error', value: 'settle failed for [email] at [coords]' });
      expect(body.properties.$exception_list[0].stacktrace.frames.at(-1)).toMatchObject({ platform: 'node:javascript', in_app: true });
    } finally {
      ph.close();
    }
  });

  it('sends nothing without a key and never throws when PostHog is unreachable', async () => {
    const ph = await capture();
    try {
      await reportError({ POSTHOG_KEY: undefined, POSTHOG_HOST: ph.host, ENVIRONMENT: 'production', RELEASE: 'r' }, new Error('x'), 'worker');
      expect(ph.received).toHaveLength(0);
    } finally {
      ph.close();
    }
    await expect(reportError({ POSTHOG_KEY: 'phc_test', POSTHOG_HOST: 'http://127.0.0.1:9', ENVIRONMENT: 'test', RELEASE: 'r' }, new Error('x'), 'worker')).resolves.toBeUndefined();
  });

  it('reads the PostHog settings with the EU host and the development environment as defaults', () => {
    const base = { SUPABASE_URL: 'https://ref.supabase.co', SUPABASE_DB_URL: 'postgres://x', SUPABASE_SECRET_KEY: 'k' };
    const env = readEnv((k) => (base as Record<string, string>)[k]);
    expect(env).toMatchObject({ POSTHOG_KEY: undefined, POSTHOG_HOST: 'https://eu.i.posthog.com', ENVIRONMENT: 'development' });
    const set = readEnv((k) => ({ ...base, POSTHOG_KEY: 'phc_x', POSTHOG_HOST: 'https://eu.i.posthog.com/', ENVIRONMENT: 'production' } as Record<string, string>)[k]);
    expect(set).toMatchObject({ POSTHOG_KEY: 'phc_x', POSTHOG_HOST: 'https://eu.i.posthog.com', ENVIRONMENT: 'production' });
  });
});

describe('hosted configuration', () => {
  it('reads the new JSON API key sets that hosted Edge Functions receive', () => {
    const env = readEnv((k) => ({
      SUPABASE_URL: 'https://ref.supabase.co',
      SUPABASE_DB_URL: 'postgres://x',
      SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_example' }),
      SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: 'sb_publishable_example' })
    })[k]);
    expect(env.SUPABASE_SERVICE_KEY).toBe('sb_secret_example');
    expect(env.SUPABASE_ANON_KEY).toBe('sb_publishable_example');
    const legacy = readEnv((k) => ({ SUPABASE_URL: 'https://ref.supabase.co', SUPABASE_DB_URL: 'postgres://x', SUPABASE_SERVICE_ROLE_KEY: 'legacy-service' })[k]);
    expect(legacy.SUPABASE_SERVICE_KEY).toBe('legacy-service');
    expect(() => readEnv((k) => ({ SUPABASE_URL: 'https://ref.supabase.co', SUPABASE_DB_URL: 'postgres://x' })[k])).toThrow(ConfigError);
  });

  it('takes server secrets from the environment first, then from Vault, else reports not configured', async () => {
    const sql = postgres(DB_URL, { max: 1, prepare: false, onnotice: () => {} }) as unknown as Sql;
    try {
      // Stand-in for Supabase Vault's decrypted view (plain PostgreSQL has no Vault).
      await sql`create schema if not exists vault`;
      await sql`create table if not exists vault.decrypted_secrets (name text primary key, decrypted_secret text)`;
      await sql`insert into vault.decrypted_secrets values ('test_runtime_secret', 'from-vault') on conflict (name) do update set decrypted_secret = excluded.decrypted_secret`;
      expect(await serverSecret(sql, 'from-env', 'test_runtime_secret')).toBe('from-env');
      expect(await serverSecret(sql, undefined, 'test_runtime_secret')).toBe('from-vault');
      await expect(serverSecret(sql, undefined, 'test_missing_secret')).rejects.toBeInstanceOf(ConfigError);
    } finally {
      await sql`drop schema if exists vault cascade`;
      await (sql as unknown as { end(): Promise<void> }).end();
    }
  });
});

describe('browser access to user-facing functions', () => {
  it('allows only the web app, its preview deployments, local development and configured extra origins', () => {
    expect(allowedWebOrigin('https://loopfield.expo.app')).toBe('https://loopfield.expo.app');
    expect(allowedWebOrigin('https://loopfield--ab12cd.expo.app')).toBe('https://loopfield--ab12cd.expo.app');
    expect(allowedWebOrigin('https://bilalzaidi95-loopfield.expo.app')).toBe('https://bilalzaidi95-loopfield.expo.app');
    expect(allowedWebOrigin('https://bilalzaidi95-loopfield--ab12cd.expo.app')).toBe('https://bilalzaidi95-loopfield--ab12cd.expo.app');
    expect(allowedWebOrigin('http://localhost:8081')).toBe('http://localhost:8081');
    expect(allowedWebOrigin('https://staging.example', ['https://staging.example'])).toBe('https://staging.example');
    for (const lookalike of ['https://loopfield.expo.app.evil.example', 'http://loopfield.expo.app', 'https://evil-loopfield--x.expo.app', 'https://loopfield--x.expo.app.evil.example', 'https://other.expo.app', 'https://someone-loopfield.expo.app', 'null']) {
      expect(allowedWebOrigin(lookalike)).toBeNull();
    }
    expect(allowedWebOrigin(null)).toBeNull();
  });

  it('answers preflight requests and adds CORS headers only for allowed origins', async () => {
    const handler = async () => new Response('{"ok":true}', { status: 401, headers: { 'content-type': 'application/json' } });
    const pre = await withCors(new Request('http://fn/x', { method: 'OPTIONS', headers: { origin: 'https://loopfield.expo.app' } }), [], handler);
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('https://loopfield.expo.app');
    expect(pre.headers.get('access-control-allow-headers')).toContain('authorization');
    const allowed = await withCors(new Request('http://fn/x', { method: 'POST', headers: { origin: 'https://loopfield.expo.app' } }), [], handler);
    expect(allowed.status).toBe(401);
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://loopfield.expo.app');
    expect(await allowed.json()).toEqual({ ok: true });
    const other = await withCors(new Request('http://fn/x', { method: 'POST', headers: { origin: 'https://other.example' } }), [], handler);
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
    const native = await withCors(new Request('http://fn/x', { method: 'POST' }), [], handler);
    expect(native.headers.get('access-control-allow-origin')).toBeNull();
  });
});
