import { afterAll, describe, expect, it } from 'vitest';
import { BUCKETS } from '../../../supabase/functions/_shared/blobs.ts';
import type { Sql } from '../../../supabase/functions/_shared/clients.ts';
import { createUser, drain, makeCtx } from './helpers.ts';

const ctx = makeCtx(4);
afterAll(async () => {
  await (ctx.sql as unknown as { end(): Promise<void> }).end();
});

const asUser = async <T>(userId: string, fn: (tx: Sql) => Promise<T>): Promise<T> =>
  (ctx.sql as unknown as { begin<R>(cb: (tx: Sql) => Promise<R>): Promise<R> }).begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: 'authenticated' })}, true)`;
    return fn(tx);
  });

// An 8×8 JPEG carrying an Exif block (with "GPS" in it), as a phone might write one.
const seg = (marker: number, payload: number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
const JPEG = Uint8Array.from([0xff, 0xd8, ...seg(0xe1, [0x45, 0x78, 0x69, 0x66, 0, 0, 0x47, 0x50, 0x53]), ...seg(0xdb, new Array(65).fill(1)),
  ...seg(0xc0, [8, 0, 8, 0, 8, 1, 1, 0x11, 0]), ...seg(0xda, [1, 1, 0, 0, 63, 0]), 1, 2, 3, 0xff, 0xd9]);

const follow = (follower: string, followee: string) => ctx.sql`insert into public.follows (follower_id, followee_id, state) values (${follower}, ${followee}, 'accepted')`;

/** Reserve, upload (as the phone does) and post a story; the picture check runs when the media queue drains. */
async function postStory(author: string, bytes: Uint8Array, audience: 'followers' | 'list' = 'followers') {
  const slot = await asUser(author, async (tx) =>
    (await tx`select public.story_prepare_upload(${audience}, null, ${'Hill reps'}, false, 8, 8) as r`)[0]!.r as { story_id: string; path: string });
  await ctx.blobs.put(BUCKETS.storyMedia, slot.path, bytes, 'image/jpeg');
  await ctx.sql`insert into storage.objects (bucket_id, name, owner, metadata) values ('story-media', ${slot.path}, ${author}, ${ctx.sql.json({ size: bytes.length })})`;
  await asUser(author, (tx) => tx`select public.story_publish(${slot.story_id}::uuid)`);
  return slot;
}

describe('stories: the picture check, ending, replies, deletion and export', () => {
  it('strips metadata before followers see a story, and turns away what is not a JPEG', async () => {
    const a = await createUser(ctx.sql, 'story_a');
    const b = await createUser(ctx.sql, 'story_b');
    await follow(b, a);
    const good = await postStory(a, JPEG);
    const bad = await postStory(a, new TextEncoder().encode('GIF89a not a jpeg'));
    const before = await asUser(b, async (tx) => (await tx`select count(*)::int as n from public.stories_row() where author_id = ${a}`)[0]!.n);
    expect(before).toBe(0);

    await drain(ctx, 'stories-worker', 50, ['media']);
    const [ok] = await ctx.sql`select status, width, height, published_at from public.stories where id = ${good.story_id}`;
    expect(ok).toMatchObject({ status: 'published', width: 8, height: 8 });
    expect(ok!.published_at).not.toBeNull();
    const [no] = await ctx.sql`select status from public.stories where id = ${bad.story_id}`;
    expect(no!.status).toBe('deleted');
    expect(new TextDecoder('latin1').decode((await ctx.blobs.get(BUCKETS.storyMedia, good.path))!)).not.toContain('Exif');
    await drain(ctx, 'stories-worker', 50, ['media']);
    expect(await ctx.blobs.get(BUCKETS.storyMedia, bad.path)).toBeNull();
    const row = await asUser(b, async (tx) => (await tx`select unseen_count from public.stories_row() where author_id = ${a}`)[0]);
    expect(row).toMatchObject({ unseen_count: 1 });
  });

  it('deletes the picture when a story ends, but keeps one a report holds', async () => {
    const a = await createUser(ctx.sql, 'story_end_a');
    const b = await createUser(ctx.sql, 'story_end_b');
    await follow(b, a);
    const plain = await postStory(a, JPEG);
    const reported = await postStory(a, JPEG);
    await drain(ctx, 'stories-worker', 50, ['media']);
    await asUser(b, (tx) => tx`select public.story_report(${reported.story_id}::uuid, 'spam', null)`);
    await ctx.sql`update public.stories set expires_at = now() - interval '1 second' where author_id = ${a}`;
    await ctx.sql`select internal.expire_stories()`;
    await drain(ctx, 'stories-worker', 50, ['media']);
    expect(await ctx.blobs.get(BUCKETS.storyMedia, plain.path)).toBeNull();
    expect(await ctx.blobs.get(BUCKETS.storyMedia, reported.path)).not.toBeNull();
    const [s] = await ctx.sql`select status, view_count from public.stories where id = ${plain.story_id}`;
    expect(s).toMatchObject({ status: 'expired' });
  });

  it('pushes a story reply without its text', async () => {
    const author = await createUser(ctx.sql, 'story_reply_a');
    const fan = await createUser(ctx.sql, 'story_reply_b');
    await follow(fan, author);
    await ctx.sql`insert into public.push_tokens (user_id, token, platform) values (${author}, 'ExponentPushToken[story-a]', 'ios')`;
    await ctx.sql`update public.notification_prefs set quiet_start = null, quiet_end = null where user_id = ${author}`;
    const story = await postStory(author, JPEG);
    await drain(ctx, 'stories-worker', 50, ['media']);
    const reply = await asUser(fan, async (tx) =>
      (await tx`select public.story_reply(${story.story_id}::uuid, ${crypto.randomUUID()}::uuid, 'Looking strong!') as r`)[0]!.r as { request: boolean });
    expect(reply.request).toBe(true);
    await drain(ctx, 'stories-worker', 50, ['notifications']);
    const pushes = (ctx.integrations.calls.push as Array<{ to: string; title: string; body: string }>).filter((p) => p.to === 'ExponentPushToken[story-a]');
    expect(pushes).toEqual([expect.objectContaining({ title: 'Story reply', body: 'story_reply_b replied to your story' })]);
    expect(JSON.stringify(ctx.integrations.calls.push)).not.toContain('Looking strong');
  });

  it('exports stories without pictures, and account deletion removes them with their pictures', async () => {
    const a = await createUser(ctx.sql, 'story_gone');
    const story = await postStory(a, JPEG);
    await drain(ctx, 'stories-worker', 50, ['media']);
    const [{ id: exportId }] = (await asUser(a, (tx) => tx`select public.request_data_export() as id`)) as unknown as [{ id: string }];
    await drain(ctx, 'stories-worker', 50, ['account']);
    const [exp] = await ctx.sql`select storage_path from public.data_exports where id = ${exportId}`;
    const data = JSON.parse(new TextDecoder().decode((await ctx.blobs.get(BUCKETS.exports, exp!.storage_path))!));
    expect(data.stories).toHaveLength(1);
    expect(data.stories[0]).toMatchObject({ caption: 'Hill reps', has_picture: true, with_run: false });
    expect(JSON.stringify(data.stories)).not.toContain(story.path);
    expect(data.notes.join(' ')).toMatch(/heart rate is never stored/i);

    await asUser(a, (tx) => tx`select public.request_account_deletion('DELETE')`);
    await drain(ctx, 'stories-worker', 50, ['account', 'media']);
    const [left] = await ctx.sql`select count(*)::int as n from public.stories where author_id = ${a}`;
    expect(left!.n).toBe(0);
    expect(await ctx.blobs.get(BUCKETS.storyMedia, story.path)).toBeNull();
  });
});

describe('groups: approval with photos, and big groups', () => {
  it('holds a photo post for approval once its photo is ready, and tells the admins', async () => {
    const owner = await createUser(ctx.sql, 'appr_owner');
    const member = await createUser(ctx.sql, 'appr_member');
    const club = await asUser(owner, async (tx) =>
      (await tx`select public.create_club('group', 'Approval Crew', 'public', 'open', null, null, 'approval') as id`)[0]!.id as string);
    await asUser(member, (tx) => tx`select public.join_club(${club}::uuid)`);
    const created = await asUser(member, async (tx) =>
      (await tx`select public.create_post('club', 'Sunday long run', ${club}::uuid, null, '{}', null, true, 1) as r`)[0]!.r as { post_id: string; upload_slots: Array<{ path: string }> });
    await ctx.blobs.put(BUCKETS.uploads, created.upload_slots[0]!.path, JPEG, 'image/jpeg');
    await asUser(member, (tx) => tx`select public.finalize_post_media(${created.post_id}::uuid, array['Runners at dawn'])`);
    await drain(ctx, 'groups-worker', 50, ['media']);
    const [post] = await ctx.sql`select status, published_at from public.posts where id = ${created.post_id}`;
    expect(post).toMatchObject({ status: 'pending', published_at: null });
    const [m] = await ctx.sql`select status from public.post_media where post_id = ${created.post_id}`;
    expect(m!.status).toBe('ready');
    const [n] = await ctx.sql`select count(*)::int as n from public.notifications where user_id = ${owner} and kind = 'club_post_pending'`;
    expect(n!.n).toBe(1);
    // The admin sees the photo while deciding, then approves.
    const queue = await asUser(owner, async (tx) => (await tx`select public.club_pending_posts(${club}::uuid) as p`).map((r) => r.p as { media: Array<{ status: string }> }));
    expect(queue[0]!.media[0]!.status).toBe('ready');
    await asUser(owner, (tx) => tx`select public.decide_club_post(${created.post_id}::uuid, true)`);
    const [after] = await ctx.sql`select status from public.posts where id = ${created.post_id}`;
    expect(after!.status).toBe('published');
  });

  it('notifies the members of a big group from a job, in batches', async () => {
    const owner = await createUser(ctx.sql, 'big_owner');
    const club = await asUser(owner, async (tx) => (await tx`select public.create_club('group', 'Big Crew', 'public', 'open') as id`)[0]!.id as string);
    const members: string[] = [];
    for (let i = 0; i < 205; i++) members.push(crypto.randomUUID());
    await ctx.sql`insert into auth.users (id, email) select x, x::text || '@example.test' from unnest(${members}::uuid[]) x`;
    await ctx.sql`insert into public.club_memberships (club_id, user_id, role, state) select ${club}::uuid, x, 'member', 'active' from unnest(${members}::uuid[]) x`;
    const conv = await asUser(owner, async (tx) => (await tx`select public.chat_open_group(${club}::uuid) as id`)[0]!.id as string);
    const sent = await asUser(owner, async (tx) => (await tx`select public.chat_send(${conv}::uuid, ${crypto.randomUUID()}::uuid, 'Race day!') as m`)[0]!.m as { id: string });
    const [inline] = await ctx.sql`select count(*)::int as n from public.notifications where kind = 'group_message' and data ->> 'message_id' = ${sent.id}`;
    expect(inline!.n).toBe(0);
    await drain(ctx, 'groups-worker', 50, ['notifications']);
    const [done] = await ctx.sql`select count(*)::int as n from public.notifications where kind = 'group_message' and object_id = ${conv}`;
    expect(done!.n).toBe(205);
  });
});
