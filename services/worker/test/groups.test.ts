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

async function makeGroup(owner: string, name: string): Promise<string> {
  const [g] = await ctx.sql`insert into public.clubs (kind, name, visibility, join_policy, created_by) values ('group', ${name}, 'private', 'invite_only', ${owner}) returning id`;
  await ctx.sql`insert into public.club_memberships (club_id, user_id, role, state) values (${g!.id}, ${owner}, 'owner', 'active')`;
  return g!.id as string;
}

describe('groups: chat follows membership, closing cleans up', () => {
  it('opens the chat only for members; leaving ends access with a note in the chat', async () => {
    const owner = await createUser(ctx.sql, 'grp_owner');
    const friend = await createUser(ctx.sql, 'grp_friend');
    const outsider = await createUser(ctx.sql, 'grp_out');
    const id = await makeGroup(owner, 'Tuesday Crew');
    await ctx.sql`insert into public.club_memberships (club_id, user_id, role, state) values (${id}, ${friend}, 'member', 'active')`;
    const conv = await asUser(friend, async (tx) => (await tx`select public.chat_open_group(${id}::uuid) as id`)[0]!.id as string);
    await expect(asUser(outsider, (tx) => tx`select public.chat_open_group(${id}::uuid)`)).rejects.toMatchObject({ code: '42501' });
    const events = await ctx.sql`select system_event ->> 'event' as e from public.chat_messages where conversation_id = ${conv} order by seq`;
    expect(events.map((r) => r.e)).toEqual(['created', 'joined']);

    await ctx.sql`update public.club_memberships set state = 'removed' where club_id = ${id} and user_id = ${friend}`;
    await expect(asUser(friend, (tx) => tx`select public.chat_messages(${conv}::uuid)`)).rejects.toMatchObject({ code: '42501' });
    const [last] = await ctx.sql`select system_event ->> 'event' as e from public.chat_messages where conversation_id = ${conv} order by seq desc limit 1`;
    expect(last!.e).toBe('removed');
    // No sync job exists any more: membership is read directly.
    const [jobs] = await ctx.sql`select count(*)::int as n from internal.jobs where kind = 'sync_group_chat'`;
    expect(jobs!.n).toBe(0);
  });

  it("deletes a closed group's chat, its media and images", async () => {
    const owner = await createUser(ctx.sql, 'grp_closer');
    const id = await makeGroup(owner, 'Short Lived');
    const conv = await asUser(owner, async (tx) => (await tx`select public.chat_open_group(${id}::uuid) as id`)[0]!.id as string);
    await ctx.blobs.put(BUCKETS.clubMedia, `${id}/logo-1.jpg`, 'x', 'image/jpeg');
    const slot = await asUser(owner, async (tx) => (await tx`select public.chat_prepare_upload(${conv}::uuid, 'voice', 'audio/mp4', 2000, 3000) as r`)[0]!.r as { id: string; path: string });
    await ctx.blobs.put(BUCKETS.chatMedia, slot.path, 'm4a', 'audio/mp4');
    await ctx.sql`insert into storage.objects (bucket_id, name, owner, metadata) values ('chat-media', ${slot.path}, ${owner}, '{"size": 2000}')`;
    await asUser(owner, (tx) => tx`select public.chat_send(${conv}::uuid, ${crypto.randomUUID()}::uuid, null, null, null, array[${slot.id}]::uuid[])`);

    await ctx.sql`select internal.archive_club(${id}::uuid, ${owner}::uuid, 'test')`;
    await ctx.sql`update internal.jobs set run_at = now() where kind = 'close_club'`;
    await drain(ctx, 'groups-worker', 50, ['chat', 'account']);
    const [left] = await ctx.sql`select count(*)::int as n from public.conversations where club_id = ${id}`;
    expect(left!.n).toBe(0);
    expect(await ctx.blobs.get(BUCKETS.chatMedia, slot.path)).toBeNull();
    expect(await ctx.blobs.list(BUCKETS.clubMedia, `${id}/`)).toEqual([]);
  });
});
