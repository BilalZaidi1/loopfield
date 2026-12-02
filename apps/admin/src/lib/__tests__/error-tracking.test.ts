import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpsError } from '../errors';
import { reportAfterResponse, reportServerError, wasReported } from '../error-tracking';

type Received = { path: string; body: { api_key: string; event: string; properties: Record<string, unknown> } };

let received: Received[] = [];
let close = () => {};

beforeEach(async () => {
  received = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      received.push({ path: req.url ?? '', body: JSON.parse(raw) });
      res.end('{"status":"Ok"}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  close = () => server.close();
  vi.stubEnv('POSTHOG_KEY', 'phc_test');
  vi.stubEnv('POSTHOG_HOST', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv('VERCEL_GIT_COMMIT_SHA', '0123456789abcdef');
});

afterEach(() => {
  close();
  vi.unstubAllEnvs();
});

describe('console error reports', () => {
  it('sends a scrubbed, personless report with the route and release', async () => {
    await reportServerError(new OpsError('failed for staff@example.com', '21000'), { route: '/runners/[id]', route_type: 'render' }, { handled: false });
    expect(received).toHaveLength(1);
    const { path, body } = received[0]!;
    expect(path).toBe('/i/v0/e/');
    expect(body).toMatchObject({ api_key: 'phc_test', event: '$exception' });
    expect(body.properties).toMatchObject({ service: 'console', release: '0123456789ab', route: '/runners/[id]', route_type: 'render', error_code: '21000', $process_person_profile: false });
    expect(body.properties.$exception_list).toMatchObject([{ type: 'OpsError', value: 'failed for [email]', mechanism: { handled: false } }]);
  });

  it('marks what rpc() reported so the request hook skips it', async () => {
    const err = new OpsError('UPDATE requires a WHERE clause', '21000');
    expect(wasReported(err)).toBe(false);
    reportAfterResponse(err, { rpc: 'ops_metrics' });
    expect(wasReported(err)).toBe(true);
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0]!.body.properties).toMatchObject({ rpc: 'ops_metrics' });
  });

  it('sends nothing without a key', async () => {
    vi.stubEnv('POSTHOG_KEY', '');
    await reportServerError(new Error('x'));
    expect(received).toHaveLength(0);
  });
});
