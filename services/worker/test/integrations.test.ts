import { afterAll, describe, expect, it } from 'vitest';
import { circlePath, loopEvents, ORIGIN, samplePath } from '../../../packages/core/test/fixtures.ts';
import { destination, signStandardWebhook } from '../../../packages/core/src/index.ts';
import { handleAuthEmailHook, handleResendWebhook, handleRevenueCatWebhook } from '../../../supabase/functions/_shared/api/webhooks.ts';
import { issueTicket } from '../../../supabase/functions/_shared/api/sessions.ts';
import { BUCKETS } from '../../../supabase/functions/_shared/blobs.ts';
import type { Sql } from '../../../supabase/functions/_shared/clients.ts';
import { COMP, createUser, drain, grantConsent, makeCtx, TEST_SECRETS, uploadRun } from './helpers.ts';

const ctx = makeCtx(4);
afterAll(async () => {
  await (ctx.sql as unknown as { end(): Promise<void> }).end();
});

const asUser = async <T>(userId: string, fn: (tx: Sql) => Promise<T>): Promise<T> =>
  (ctx.sql as unknown as { begin<R>(cb: (tx: Sql) => Promise<R>): Promise<R> }).begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: 'authenticated' })}, true)`;
    return fn(tx);
  });

describe('RevenueCat webhook (authenticated, idempotent, out-of-order safe)', () => {
  const day = 86_400_000;
  const now = Date.now();
  const event = (over: Record<string, unknown>) => JSON.stringify({ api_version: '1.0', event: { entitlement_ids: ['premium'], store: 'APP_STORE', environment: 'SANDBOX', ...over } });

  it('rejects a wrong authorization header', async () => {
    await expect(handleRevenueCatWebhook(ctx.sql, ctx.env, event({ id: 'x', type: 'TEST', app_user_id: 'x', event_timestamp_ms: now }), 'Bearer wrong')).rejects.toMatchObject({ status: 401 });
  });

  it('applies purchases once, ignores duplicates and older events', async () => {
    const u = await createUser(ctx.sql, 'buyer1');
    const purchase = event({ id: 'evt-1', type: 'INITIAL_PURCHASE', app_user_id: u, event_timestamp_ms: now - day, expiration_at_ms: now + 29 * day, product_id: 'monthly' });
    expect(await handleRevenueCatWebhook(ctx.sql, ctx.env, purchase, TEST_SECRETS.rcAuth)).toEqual({ applied: true, duplicate: false });
    expect(await handleRevenueCatWebhook(ctx.sql, ctx.env, purchase, TEST_SECRETS.rcAuth)).toEqual({ applied: false, duplicate: true });
    const stale = event({ id: 'evt-0', type: 'EXPIRATION', app_user_id: u, event_timestamp_ms: now - 2 * day, expiration_at_ms: now - 2 * day });
    await handleRevenueCatWebhook(ctx.sql, ctx.env, stale, TEST_SECRETS.rcAuth);
    const [e] = await ctx.sql`select is_active, status from public.entitlements where user_id = ${u}`;
    expect(e).toMatchObject({ is_active: true, status: 'active' });
    const refund = event({ id: 'evt-2', type: 'CANCELLATION', cancel_reason: 'CUSTOMER_SUPPORT', app_user_id: u, event_timestamp_ms: now, expiration_at_ms: now });
    await handleRevenueCatWebhook(ctx.sql, ctx.env, refund, TEST_SECRETS.rcAuth);
    const [r] = await ctx.sql`select is_active, status from public.entitlements where user_id = ${u}`;
    expect(r).toMatchObject({ is_active: false, status: 'refunded' });
  });

  it('never grants entitlements to anonymous RevenueCat ids', async () => {
    const r = await handleRevenueCatWebhook(ctx.sql, ctx.env, event({ id: 'evt-anon', type: 'INITIAL_PURCHASE', app_user_id: '$RCAnonymousID:abc', event_timestamp_ms: now, expiration_at_ms: now + day }), TEST_SECRETS.rcAuth);
    expect(r.applied).toBe(false);
  });
});

describe('chat: pushes without text, media checks, blocks and account deletion', () => {
  type Push = { to: string; title: string; body: string; data: Record<string, string> };
  const pushesTo = (token: string) => (ctx.integrations.calls.push as Push[]).filter((p) => p.to === token);
  const send = (from: string, conv: string, body: string | null, attachments: string[] = []) =>
    asUser(from, async (tx) => (await tx`select public.chat_send(${conv}::uuid, ${crypto.randomUUID()}::uuid, ${body}, null, null, ${attachments}::uuid[]) as m`)[0]!.m as { id: string });
  async function pair(prefix: string): Promise<{ a: string; b: string; conv: string }> {
    const a = await createUser(ctx.sql, `${prefix}_a`);
    const b = await createUser(ctx.sql, `${prefix}_b`);
    await ctx.sql`insert into public.follows (follower_id, followee_id, state) values (${a}, ${b}, 'accepted'), (${b}, ${a}, 'accepted')`;
    const conv = await asUser(a, async (tx) => (await tx`select public.chat_open_dm(${b}::uuid) as id`)[0]!.id as string);
    return { a, b, conv };
  }
  async function upload(user: string, conv: string, kind: 'image' | 'video', bytes: Uint8Array, mime: string, duration: number | null = null) {
    const slot = await asUser(user, async (tx) => (await tx`select public.chat_prepare_upload(${conv}::uuid, ${kind}, ${mime}, ${bytes.length}, ${duration}::int) as r`)[0]!.r as { id: string; path: string });
    await ctx.blobs.put(BUCKETS.chatMedia, slot.path, bytes, mime);
    await ctx.sql`insert into storage.objects (bucket_id, name, owner, metadata) values ('chat-media', ${slot.path}, ${user}, ${ctx.sql.json({ size: bytes.length })})`;
    return slot;
  }

  it('pushes once per unread burst and never the text; muted or already-read chats stay quiet', async () => {
    const { a, b, conv } = await pair('chat_push');
    await ctx.sql`insert into public.push_tokens (user_id, token, platform) values (${b}, 'ExponentPushToken[chat-b]', 'ios')`;
    await ctx.sql`update public.notification_prefs set quiet_start = null, quiet_end = null where user_id = ${b}`;
    await send(a, conv, 'hello there');
    await send(a, conv, 'are you around?');
    await drain(ctx, 'chat-worker', 50, ['notifications']);
    expect(pushesTo('ExponentPushToken[chat-b]')).toEqual([
      expect.objectContaining({ title: 'New messages', body: 'chat_push_a sent you 2 messages', data: expect.objectContaining({ conversation_id: conv }) })
    ]);
    expect(JSON.stringify(ctx.integrations.calls.push)).not.toContain('hello there');

    // Muted: the burst grows but nothing is pushed.
    await asUser(b, (tx) => tx`select public.chat_set_muted(${conv}::uuid, true)`);
    await send(a, conv, 'still there?');
    await drain(ctx, 'chat-worker', 50, ['notifications']);
    expect(pushesTo('ExponentPushToken[chat-b]')).toHaveLength(1);

    // Read before the job runs: no push for what was already seen.
    await asUser(b, (tx) => tx`select public.chat_set_muted(${conv}::uuid, false)`);
    const m = await send(a, conv, 'last one');
    await asUser(b, (tx) => tx`select public.chat_mark_read(${conv}::uuid, (select seq from public.chat_messages where id = ${m.id}::uuid))`);
    await drain(ctx, 'chat-worker', 50, ['notifications']);
    expect(pushesTo('ExponentPushToken[chat-b]')).toHaveLength(1);
  });

  it('strips photo metadata, blanks video locations and rejects what is not media, before others see it', async () => {
    const { a, b, conv } = await pair('chat_media');
    const seg = (marker: number, payload: number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
    const jpeg = Uint8Array.from([0xff, 0xd8, ...seg(0xe1, [0x45, 0x78, 0x69, 0x66, 0, 0, 0x47, 0x50, 0x53]), ...seg(0xdb, new Array(65).fill(1)), ...seg(0xc0, [8, 0, 8, 0, 8, 1, 1, 0x11, 0]), ...seg(0xda, [1, 1, 0, 0, 63, 0]), 1, 2, 3, 0xff, 0xd9]);
    const enc = new TextEncoder();
    const box = (type: string, body: Uint8Array) => {
      const out = new Uint8Array(8 + body.length);
      new DataView(out.buffer).setUint32(0, out.length);
      out.set(enc.encode(type).subarray(0, 4), 4);
      out.set(body, 8);
      return out;
    };
    const moov = box('moov', box('udta', box('xyz!', enc.encode('+37.3318-122.0312+010.000/'))));
    const video = Uint8Array.from([...box('ftyp', enc.encode('isom')), ...moov, ...box('mdat', enc.encode('frames'))]);
    const photo = await upload(a, conv, 'image', jpeg, 'image/jpeg');
    const clip = await upload(a, conv, 'video', video, 'video/mp4', 4000);
    const fake = await upload(a, conv, 'image', enc.encode('GIF89a not a jpeg'), 'image/jpeg');
    const msg = await send(a, conv, 'from the hill', [photo.id, clip.id, fake.id]);

    // Before the check, Bea gets no paths.
    const before = await asUser(b, async (tx) => (await tx`select public.chat_sync(${conv}::uuid, 0) as r`)[0]!.r as { messages: Array<{ id: string; attachments: Array<{ path: string | null }> }> });
    expect(before.messages.find((x) => x.id === msg.id)!.attachments.every((x) => x.path === null)).toBe(true);

    await drain(ctx, 'chat-worker', 50, ['media']);
    const rows = await ctx.sql`select id, status from public.chat_attachments where message_id = ${msg.id} order by position`;
    expect(rows.map((r) => r.status)).toEqual(['ready', 'ready', 'rejected']);
    expect(new TextDecoder('latin1').decode((await ctx.blobs.get(BUCKETS.chatMedia, photo.path))!)).not.toContain('Exif');
    expect(new TextDecoder('latin1').decode((await ctx.blobs.get(BUCKETS.chatMedia, clip.path))!)).not.toContain('37.3318');
    await drain(ctx, 'chat-worker', 50, ['media']);
    expect(await ctx.blobs.get(BUCKETS.chatMedia, fake.path)).toBeNull();
    const after = await asUser(b, async (tx) => (await tx`select public.chat_sync(${conv}::uuid, 0) as r`)[0]!.r as { messages: Array<{ id: string; attachments: Array<{ path: string | null; status: string }> }> });
    expect(after.messages.find((x) => x.id === msg.id)!.attachments.map((x) => x.status)).toEqual(['ready', 'ready', 'rejected']);
    expect(after.messages.find((x) => x.id === msg.id)!.attachments[0]!.path).toBe(photo.path);
  });

  it('closes the DM in the database when someone blocks, and account deletion removes DMs with their media', async () => {
    const { a, b, conv } = await pair('chat_life');
    await asUser(b, (tx) => tx`select public.block_user(${a}::uuid)`);
    const [frozen] = await ctx.sql`select frozen from public.conversations where id = ${conv}`;
    expect(frozen!.frozen).toBe(true);
    await expect(send(a, conv, 'hi?')).rejects.toMatchObject({ code: '42501' });
    await asUser(b, (tx) => tx`select public.unblock_user(${a}::uuid)`);
    const note = await upload(a, conv, 'image', Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]), 'image/jpeg');
    await send(a, conv, null, [note.id]);
    await asUser(a, (tx) => tx`select public.request_account_deletion('DELETE')`);
    await drain(ctx, 'chat-worker', 50, ['account', 'media']);
    const [gone] = await ctx.sql`select count(*)::int as n from public.conversations where id = ${conv}`;
    expect(gone!.n).toBe(0);
    expect(await ctx.blobs.get(BUCKETS.chatMedia, note.path)).toBeNull();
  });
});

describe('Resend and Supabase auth email hook (separate signature schemes)', () => {
  it('suppresses bounced addresses from a signed Svix webhook', async () => {
    const raw = JSON.stringify({ type: 'email.bounced', data: { email_id: 'em_1', to: ['Bounce@Example.test'] } });
    const ts = Math.floor(Date.now() / 1000);
    const headers = new Headers({ 'svix-id': 'msg_1', 'svix-timestamp': String(ts), 'svix-signature': await signStandardWebhook(raw, 'msg_1', ts, TEST_SECRETS.resendWebhook) });
    expect(await handleResendWebhook(ctx.sql, ctx.env, raw, headers)).toEqual({ handled: true });
    const [s] = await ctx.sql`select count(*)::int as n from internal.email_suppressions where reason = 'bounced'`;
    expect(s!.n).toBe(1);
  });

  it('sends exactly one recovery email with a verification link', async () => {
    const raw = JSON.stringify({
      user: { id: crypto.randomUUID(), email: 'reset@example.test' },
      email_data: { token: '123456', token_hash: 'hash-abc', redirect_to: 'loopfield://reset-password', email_action_type: 'recovery', site_url: 'loopfield://' }
    });
    const ts = Math.floor(Date.now() / 1000);
    const headers = new Headers({ 'webhook-id': 'wh_1', 'webhook-timestamp': String(ts), 'webhook-signature': await signStandardWebhook(raw, 'wh_1', ts, TEST_SECRETS.authHook) });
    const sent: Array<{ to: string; text: string }> = [];
    await handleAuthEmailHook(ctx.env, raw, headers, async (m) => {
      sent.push(m);
      return { id: 'x' };
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('/auth/v1/verify?token=hash-abc&type=recovery');
    await expect(handleAuthEmailHook(ctx.env, raw, new Headers({ 'webhook-id': 'wh_1', 'webhook-timestamp': String(ts), 'webhook-signature': 'v1,bad' }), async () => ({ id: 'x' }))).rejects.toMatchObject({ status: 401 });
  });
});

describe('media pipeline strips location metadata (FR39)', () => {
  it('publishes processed derivatives only', async () => {
    const u = await createUser(ctx.sql, 'photo_runner');
    const created = await asUser(u, async (tx) => (await tx`select public.create_post('public', 'Sunrise loop', null, null, '{}', null, true, 1) as r`)[0]!.r as { post_id: string; upload_slots: Array<{ path: string }> });
    const seg = (marker: number, payload: number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
    const jpeg = Uint8Array.from([0xff, 0xd8, ...seg(0xe1, [0x45, 0x78, 0x69, 0x66, 0, 0, 0x47, 0x50, 0x53]), ...seg(0xdb, new Array(65).fill(1)), ...seg(0xc0, [8, 0, 8, 0, 8, 1, 1, 0x11, 0]), ...seg(0xda, [1, 1, 0, 0, 63, 0]), 1, 2, 3, 0xff, 0xd9]);
    await ctx.blobs.put(BUCKETS.uploads, created.upload_slots[0]!.path, jpeg, 'image/jpeg');
    const [before] = await ctx.sql`select status from public.posts where id = ${created.post_id}`;
    expect(before!.status).toBe('processing');
    await asUser(u, (tx) => tx`select public.finalize_post_media(${created.post_id}::uuid, array['Runner at sunrise'])`);
    await drain(ctx);
    const [post] = await ctx.sql`select status from public.posts where id = ${created.post_id}`;
    expect(post!.status).toBe('published');
    const [m] = await ctx.sql`select derivative_path, status, alt_text from public.post_media where post_id = ${created.post_id}`;
    expect(m).toMatchObject({ status: 'ready', alt_text: 'Runner at sunrise' });
    const out = await ctx.blobs.get(BUCKETS.media, m!.derivative_path);
    expect(new TextDecoder('latin1').decode(out!)).not.toContain('Exif');
    expect(await ctx.blobs.get(BUCKETS.uploads, created.upload_slots[0]!.path)).toBeNull();
  });
});

describe('data export (FR09)', () => {
  it('exports only the requester’s own records and never another runner’s route', async () => {
    const owner = await createUser(ctx.sql, 'export_owner');
    const other = await createUser(ctx.sql, 'export_other');
    const start = Date.now() - 4 * 3600_000;
    const own = samplePath(circlePath(destination(ORIGIN, 7000, 90), 240), { startT: start });
    const theirs = samplePath(circlePath(destination(ORIGIN, 7000, 270), 240), { startT: start });
    await uploadRun(ctx, owner, own, loopEvents(own), null);
    await uploadRun(ctx, other, theirs, loopEvents(theirs), null);
    await drain(ctx);
    const [{ id: exportId }] = (await asUser(owner, (tx) => tx`select public.request_data_export() as id`)) as unknown as [{ id: string }];
    await drain(ctx);
    const [row] = await ctx.sql`select status, storage_path, expires_at from public.data_exports where id = ${exportId}`;
    expect(row!.status).toBe('ready');
    expect(new Date(row!.expires_at).getTime()).toBeGreaterThan(Date.now());
    const body = await ctx.blobs.get(BUCKETS.exports, row!.storage_path);
    const data = JSON.parse(new TextDecoder().decode(body!));
    expect(data.profile.id).toBe(owner);
    expect(data.activities).toHaveLength(1);
    expect(data.activities[0].personal_route).toBeTruthy();
    const [theirActivity] = await ctx.sql`select id, personal_route from public.activities where user_id = ${other}`;
    const text = JSON.stringify(data);
    expect(text).not.toContain(theirActivity!.id);
    expect(text).not.toContain(theirActivity!.personal_route);
    expect(data.notes.join(' ')).toMatch(/health data is stored only on your phone/i);
    // Under RLS as the `authenticated` role, only the owner can see the export row.
    const visibleTo = (userId: string) => asUser(userId, async (tx) => {
      await tx`set local role authenticated`;
      return tx`select id from public.data_exports where id = ${exportId}`;
    });
    expect(await visibleTo(other)).toHaveLength(0);
    expect(await visibleTo(owner)).toHaveLength(1);
  });
});

describe('account deletion (FR23) and consent withdrawal', () => {
  it('withdraws land, removes identity and deletes the auth user', async () => {
    const u = await createUser(ctx.sql, 'leaving_runner');
    await grantConsent(ctx.sql, u, ['territory_competition']);
    const start = Date.now() - 2 * 3600_000;
    const ticket = await issueTicket(ctx.sql, ctx.env, u, { mode: 'territory', competitionId: COMP }, start - 60_000);
    const s = samplePath(circlePath(destination(ORIGIN, 6000, 0), 260), { startT: start });
    await uploadRun(ctx, u, s, loopEvents(s), ticket);
    await drain(ctx);
    const [owned] = await ctx.sql`select count(*)::int as n from internal.cell_control where controller_id = ${u}`;
    expect(owned!.n).toBeGreaterThan(0);
    await asUser(u, (tx) => tx`select public.request_account_deletion('DELETE')`);
    await drain(ctx);
    const [after] = await ctx.sql`select count(*)::int as n from internal.cell_control where controller_id = ${u}`;
    expect(after!.n).toBe(0);
    const [auth] = await ctx.sql`select count(*)::int as n from auth.users where id = ${u}`;
    expect(auth!.n).toBe(0);
    expect(ctx.integrations.calls.email.some((e) => e.tag === 'account_deleted')).toBe(true);
    expect(await ctx.blobs.list(BUCKETS.evidence, u)).toEqual([]);
  });
});
