/**
 * Error reports for PostHog error tracking, in the `$exception` shape its SDKs send. Pure: callers send them.
 *
 * - The servers (edge functions, the job worker, the console) build reports with `serverExceptionEvent`: no user,
 *   no person profile and a fresh id per report.
 * - The app's PostHog SDK builds its own; `scrubExceptionEvent` runs on them before they leave the phone.
 *
 * Error messages and step notes are scrubbed (`scrubText`); request bodies, user details and local variables are
 * never included.
 */
import { scrubText, scrubValue } from './scrub.ts';

export type StackPlatform = 'node:javascript' | 'web:javascript' | 'hermes';
export type ExceptionLevel = 'fatal' | 'error' | 'warning';

export interface ExceptionFrame {
  platform: StackPlatform;
  filename?: string;
  function: string;
  lineno?: number;
  colno?: number;
  in_app: boolean;
}

export interface ExceptionEntry {
  type: string;
  value: string;
  mechanism: { type: string; handled: boolean; synthetic: boolean };
  stacktrace?: { type: 'raw'; frames: ExceptionFrame[] };
}

/** The JSON body PostHog's capture endpoint (`/i/v0/e/`) takes for one event. */
export interface ExceptionCaptureBody {
  api_key: string;
  event: '$exception';
  distinct_id: string;
  timestamp: string;
  properties: Record<string, unknown>;
}

export interface ServerExceptionInput {
  /** The part that failed: `edge-functions`, `worker` or `console`. */
  service: string;
  environment: string;
  release: string;
  /** Short context such as `{ function: 'activity-upload' }` or `{ job: 'settle_loop' }`; scrubbed. */
  tags?: Record<string, string>;
  /** False when nothing in our code caught the error (the console's request hook). */
  handled?: boolean;
  level?: ExceptionLevel;
  distinctId?: string;
  timestamp?: Date;
}

const MAX_FRAMES = 50;
const MAX_CHAIN = 5;
const MAX_VALUE = 2000;
// V8 stack lines (Node, Deno, Chrome): "at fn (file:1:2)", "at file:1:2", "at async fn (file:1:2)", "at fn (native)".
const V8_LINE = /^\s*at (?:async )?(?:(.+?) \()?(?:(.+?):(\d+):(\d+)|([^)]*))\)?\s*$/;

function inApp(filename: string | undefined): boolean {
  if (!filename) return false;
  if (/node_modules\/|\/deno\/npm\/|\/npm\/registry\.|<anonymous>|^(node|ext|internal|npm|jsr):|^https?:\/\//.test(filename)) return false;
  return filename.startsWith('/') || filename.startsWith('file://') || filename.startsWith('.') || /^[A-Za-z]:[\\/]/.test(filename);
}

/** Frames from a V8 stack trace, outermost call first and the throwing frame last, as PostHog lists them. */
export function parseStack(stack: string | undefined, platform: StackPlatform = 'node:javascript'): ExceptionFrame[] {
  if (!stack) return [];
  const frames: ExceptionFrame[] = [];
  for (const line of stack.split('\n')) {
    if (frames.length >= MAX_FRAMES) break;
    if (line.length > 1024) continue;
    const m = V8_LINE.exec(line);
    if (!m) continue;
    const raw = m[2] ?? (m[5] && m[5] !== 'native' ? m[5] : undefined);
    const fn = m[1] && !m[1].includes('<anonymous>') ? m[1] : '?';
    frames.push({
      platform,
      filename: raw?.startsWith('file://') ? raw.slice(7) : raw,
      function: fn,
      lineno: m[3] ? Number(m[3]) : undefined,
      colno: m[4] ? Number(m[4]) : undefined,
      in_app: inApp(raw)
    });
  }
  return frames.reverse();
}

function truncate(value: string): string {
  return value.length > MAX_VALUE ? `${value.slice(0, MAX_VALUE)}…` : value;
}

function describe(e: unknown): { type: string; value: string; stack?: string } {
  if (e instanceof Error) return { type: e.name || 'Error', value: e.message ?? '', stack: e.stack };
  if (typeof e === 'string') return { type: 'Error', value: e };
  if (e && typeof e === 'object') {
    const o = e as { name?: unknown; message?: unknown; stack?: unknown };
    if (typeof o.message === 'string') {
      return { type: typeof o.name === 'string' && o.name ? o.name : 'Error', value: o.message, stack: typeof o.stack === 'string' ? o.stack : undefined };
    }
    return { type: 'Error', value: `Non-Error thrown with keys: ${Object.keys(e).slice(0, 10).join(', ')}` };
  }
  return { type: 'Error', value: String(e) };
}

/** `$exception_list`: the error, then its causes (up to five in all), each with its frames and a scrubbed message. */
export function exceptionList(error: unknown, opts: { handled?: boolean; platform?: StackPlatform } = {}): ExceptionEntry[] {
  const out: ExceptionEntry[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current !== undefined && current !== null && out.length < MAX_CHAIN && !seen.has(current)) {
    seen.add(current);
    const { type, value, stack } = describe(current);
    const frames = parseStack(stack, opts.platform);
    out.push({
      type,
      value: truncate(scrubText(value)),
      mechanism: { type: out.length === 0 ? 'generic' : 'chained', handled: opts.handled ?? true, synthetic: false },
      ...(frames.length ? { stacktrace: { type: 'raw' as const, frames } } : {})
    });
    current = current instanceof Error ? (current as { cause?: unknown }).cause : undefined;
  }
  return out;
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.length <= 32 ? code : undefined;
}

function randomId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** One server error as a `$exception` event for PostHog's capture endpoint. */
export function serverExceptionEvent(apiKey: string, error: unknown, input: ServerExceptionInput): ExceptionCaptureBody {
  const tags = scrubValue(input.tags ?? {}) as Record<string, unknown>;
  const code = errorCode(error);
  return {
    api_key: apiKey,
    event: '$exception',
    distinct_id: input.distinctId ?? randomId(),
    timestamp: (input.timestamp ?? new Date()).toISOString(),
    properties: {
      ...tags,
      $exception_list: exceptionList(error, { handled: input.handled }),
      $exception_level: input.level ?? 'error',
      $process_person_profile: false,
      $lib: 'loopfield-server',
      service: input.service,
      environment: input.environment,
      release: input.release,
      ...(code ? { error_code: code } : {})
    }
  };
}

export interface CapturedEvent {
  event: string;
  properties?: Record<string, unknown>;
  [key: string]: unknown;
}

function scrubEntry(entry: unknown): unknown {
  if (!entry || typeof entry !== 'object') return entry;
  const e = { ...(entry as Record<string, unknown>) };
  if (typeof e.value === 'string') e.value = truncate(scrubText(e.value));
  const stacktrace = e.stacktrace as { frames?: unknown[] } | undefined;
  if (stacktrace && Array.isArray(stacktrace.frames)) {
    e.stacktrace = {
      ...stacktrace,
      frames: stacktrace.frames.map((frame) => {
        if (!frame || typeof frame !== 'object') return frame;
        const f = { ...(frame as Record<string, unknown>) };
        delete f.vars;
        return f;
      })
    };
  }
  return e;
}

/**
 * For an SDK's `before_send`: on `$exception` events, scrubs the messages, the exception steps and our own
 * properties, and drops any local variables in frames. The SDK's own `$` metadata (app version, OS, model) stays.
 * Other events pass through unchanged.
 */
export function scrubExceptionEvent<T extends CapturedEvent>(event: T): T {
  if (event.event !== '$exception' || !event.properties) return event;
  const own: Record<string, unknown> = {};
  const properties: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(event.properties)) {
    if (key === '$exception_list') properties[key] = Array.isArray(value) ? value.map(scrubEntry) : [];
    else if (key.startsWith('$exception_')) properties[key] = scrubValue(value);
    else if (key.startsWith('$')) properties[key] = value;
    else own[key] = value;
  }
  return { ...event, properties: { ...(scrubValue(own) as Record<string, unknown>), ...properties } };
}
