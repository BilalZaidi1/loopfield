import { BUCKETS } from '../blobs.ts';
import { accountDeletedEmail, exportReadyEmail, sha256Hex } from '../email.ts';
import { NonRetryableError, type JobContext, type JobHandler } from './context.ts';

async function withdrawActivityResults(ctx: JobContext, activityId: string, reason: string) {
  const claims = await ctx.sql`select id from public.loop_claims where activity_id = ${activityId} and status in ('eligible', 'pending_review', 'processing')`;
  for (const c of claims) await ctx.sql`select internal.invalidate_claim(${c.id}::uuid, 'withdrawn', ${reason}, null)`;
  const attempts = await ctx.sql`select id from public.speed_attempts where activity_id = ${activityId} and status in ('eligible', 'pending_review', 'processing')`;
  for (const a of attempts) await ctx.sql`select internal.invalidate_attempt(${a.id}::uuid, 'withdrawn', ${reason}, null)`;
}

/**
 * Deleting a source activity removes its claims and attempts and recomputes each dependent ledger
 * separately (FR16), updates exploration (FR19) and deletes the raw evidence.
 */
export const deleteActivity: JobHandler = async (payload, ctx) => {
  const activityId = String(payload.activity_id ?? '');
  const userId = String(payload.user_id ?? '');
  const [a] = await ctx.sql`select id, user_id from public.activities where id = ${activityId} and user_id = ${userId}`;
  if (!a) return;
  await withdrawActivityResults(ctx, activityId, 'source_deleted');
  // A deleted run no longer earns points; spent points are not given back, so the balance may go below zero.
  await ctx.sql`select internal.revoke_movement_points(${activityId}::uuid, 'source_deleted')`;
  await ctx.sql`select internal.remove_exploration(${activityId}::uuid)`;
  await ctx.sql`update public.route_proposals set status = 'withdrawn', decided_at = coalesce(decided_at, now())
                 where source_activity_id = ${activityId} and status in ('processing', 'pending_review')`;
  const chunks = await ctx.sql`select storage_path from internal.activity_chunks where activity_id = ${activityId}`;
  await ctx.blobs.remove(BUCKETS.evidence, chunks.map((c) => c.storage_path as string));
  // Attempt rows that seeded titles are kept only as withdrawn records until the row is removed below.
  const titles = await ctx.sql`select distinct course_version_id, competition_id, season_id from public.speed_attempts where activity_id = ${activityId} and season_id is not null`;
  await ctx.sql`delete from public.activities where id = ${activityId}`;
  for (const t of titles) await ctx.sql`select internal.refresh_title(${t.course_version_id}::uuid, ${t.competition_id}::uuid, ${t.season_id}::uuid, 'correction')`;
};

/** Consent withdrawal removes the runner's contest results everywhere (PRD §6, §11). */
export const withdrawCompetition: JobHandler = async (payload, ctx) => {
  const userId = String(payload.user_id ?? '');
  const kind = String(payload.kind ?? '');
  if (kind === 'territory_competition') {
    const claims = await ctx.sql`select id from public.loop_claims where user_id = ${userId} and status in ('eligible', 'pending_review', 'processing')`;
    for (const c of claims) await ctx.sql`select internal.invalidate_claim(${c.id}::uuid, 'withdrawn', 'consent_withdrawn', null)`;
  } else if (kind === 'speed_competition') {
    const attempts = await ctx.sql`select id from public.speed_attempts where user_id = ${userId} and status in ('eligible', 'pending_review', 'processing')`;
    for (const a of attempts) await ctx.sql`select internal.invalidate_attempt(${a.id}::uuid, 'withdrawn', 'consent_withdrawn', null)`;
  } else throw new NonRetryableError(`unknown consent kind ${kind}`);
};

/** Owner-only export (FR09): the runner's own data, never another person's raw route. */
export const exportData: JobHandler = async (payload, ctx) => {
  const exportId = String(payload.export_id ?? '');
  const userId = String(payload.user_id ?? '');
  await ctx.sql`update public.data_exports set status = 'running' where id = ${exportId}`;
  const data = {
    format: 'loopfield-export-v1',
    generated_at: new Date().toISOString(),
    notes: [
      'Imported health data is stored only on your phone and is not part of this export.',
      'Chat: the messages you sent are included (text and times). Photos, videos and voice notes are listed, not attached. Messages from other people are not included.',
      'Stories: the stories still kept (up to 30 days after they end) are listed with their times and captions. Pictures are not attached, and heart rate is never stored.'
    ],
    profile: (await ctx.sql`select id, handle, display_name, bio, city_label, visibility, discoverable, created_at from public.profiles where id = ${userId}`)[0],
    settings: (await ctx.sql`select * from public.user_settings where user_id = ${userId}`)[0],
    notification_preferences: (await ctx.sql`select * from public.notification_prefs where user_id = ${userId}`)[0],
    consents: await ctx.sql`select kind, version, granted, created_at from public.consents where user_id = ${userId} order by created_at`,
    protected_areas: await ctx.sql`select label, radius_m, extensions.st_asgeojson(center)::jsonb as center, created_at from public.protected_areas where user_id = ${userId}`,
    activities: await ctx.sql`select id, started_at, ended_at, distance_m, elapsed_ms, moving_ms, avg_pace_s_per_km, elevation_gain_m, splits, gaps, personal_route, title, notes, perceived_effort, modes, gear_id from public.activities where user_id = ${userId} and deleted_at is null order by started_at`,
    // Shoes (their photos stay in the app; the export says whether a pair has one).
    gear: await ctx.sql`select g.id, g.kind, g.name, g.start_distance_m, g.reminder_m, g.is_default, g.retired_at, g.photo_path is not null as has_photo, g.created_at,
                               internal.gear_total_m(g.id) as distance_m
                          from public.gear g where g.user_id = ${userId} order by g.created_at`,
    territory_claims: await ctx.sql`select id, activity_id, status, reasons, eligible_area_m2, eligible_cell_count, completed_at, extensions.st_asgeojson(polygon)::jsonb as polygon from public.loop_claims where user_id = ${userId}`,
    speed_attempts: await ctx.sql`select id, activity_id, course_version_id, status, reasons, elapsed_ms, completed_at from public.speed_attempts where user_id = ${userId}`,
    exploration_cells: await ctx.sql`select cell::text, first_visited_at, last_visited_at, visits from public.exploration_cells where user_id = ${userId}`,
    route_proposals: await ctx.sql`select id, name, status, decision_reason, from_m, to_m, closed, created_at from public.route_proposals where creator_id = ${userId}`,
    planned_routes: await ctx.sql`select id, name, path as encoded_polyline, distance_m, is_loop, snapped, created_at, updated_at from public.planned_routes where user_id = ${userId} order by created_at`,
    // Live positions are deleted within a day of each run, so only the links themselves are listed.
    live_links: await ctx.sql`select kind, show_everywhere, views, created_at, ended_at, revoked_at from public.live_links where user_id = ${userId} order by created_at`,
    // The friends chosen to see live runs (the choice itself is in settings: friends_live_mode).
    live_share_people: await ctx.sql`select friend_id, created_at from public.live_share_people where user_id = ${userId} order by created_at`,
    posts: await ctx.sql`select id, audience, body, shared_summary, status, created_at from public.posts where author_id = ${userId} and status <> 'deleted'`,
    comments: await ctx.sql`select id, post_id, body, created_at from public.comments where author_id = ${userId} and status = 'visible'`,
    follows: await ctx.sql`select follower_id, followee_id, state, created_at from public.follows where follower_id = ${userId} or followee_id = ${userId}`,
    blocks: await ctx.sql`select blocked_id, created_at from public.blocks where blocker_id = ${userId}`,
    clubs: await ctx.sql`select club_id, role, state, created_at from public.club_memberships where user_id = ${userId}`,
    // Chat: the runner's own messages (not other people's). Media are listed by kind, not attached.
    chat_messages: await ctx.sql`
      select m.conversation_id, c.kind as chat, m.body, m.created_at, m.edited_at, m.reply_to_id is not null as is_reply,
             m.thread_root_id is not null as in_thread,
             coalesce((select jsonb_agg(jsonb_build_object('kind', a.kind, 'duration_ms', a.duration_ms) order by a.position)
                         from public.chat_attachments a where a.message_id = m.id and a.status <> 'deleted'), '[]'::jsonb) as media
        from public.chat_messages m join public.conversations c on c.id = m.conversation_id
       where m.sender_id = ${userId} and m.deleted_at is null and m.kind = 'user' order by m.created_at`,
    chat_reactions: await ctx.sql`select message_id, emoji, created_at from public.chat_reactions where user_id = ${userId} order by created_at`,
    // Stories: times, audience and caption; the picture only as a yes (pictures are deleted when stories end).
    stories: await ctx.sql`
      select id, audience, caption, status, activity_id is not null as with_run, coalesce(published_at, created_at) as posted_at, expires_at, view_count,
             status in ('processing', 'published') as has_picture
        from public.stories where author_id = ${userId} and uploaded_at is not null order by created_at`,
    story_list: await ctx.sql`select member_id, created_at from public.story_list_members where owner_id = ${userId} order by created_at`,
    story_mutes: await ctx.sql`select muted_id, created_at from public.story_mutes where muter_id = ${userId} order by created_at`,
    reports: await ctx.sql`select object_type, category, status, created_at from public.reports where reporter_id = ${userId}`,
    appeals: await ctx.sql`select object_type, status, response, created_at from public.appeals where user_id = ${userId}`,
    entitlements: await ctx.sql`select entitlement, status, product_id, store, expires_at from public.entitlements where user_id = ${userId}`
  };
  const path = `${userId}/${exportId}.json`;
  await ctx.blobs.put(BUCKETS.exports, path, JSON.stringify(data, null, 2), 'application/json');
  await ctx.sql`update public.data_exports set status = 'ready', storage_path = ${path}, completed_at = now(), expires_at = now() + interval '72 hours' where id = ${exportId}`;
  await ctx.sql`select internal.notify(${userId}::uuid, 'system', 'export_ready', null, 'data_export', ${exportId}, '{}'::jsonb, ${'export:' + exportId})`;
};

type Step = 'results' | 'courses' | 'social' | 'chat' | 'stories' | 'billing' | 'storage' | 'auth';
const STEPS: Step[] = ['results', 'courses', 'social', 'chat', 'stories', 'billing', 'storage', 'auth'];

/**
 * Account deletion (FR23): checkpointed, idempotent steps so a retried job continues where it stopped.
 * Auth, routes, ownership identity, social content and server-held data are removed; device health
 * caches are cleared by the app on sign-out; external health stores are not touched.
 */
export const deleteAccount: JobHandler = async (payload, ctx) => {
  const requestId = String(payload.request_id ?? '');
  const userId = String(payload.user_id ?? '');
  const [req] = await ctx.sql`select id, steps, status from public.deletion_requests where id = ${requestId} and user_id = ${userId}`;
  if (!req || req.status === 'completed') return;
  await ctx.sql`update public.deletion_requests set status = 'running' where id = ${requestId}`;
  const done = new Set<string>(Object.keys(req.steps ?? {}));
  const mark = (s: Step) => ctx.sql`update public.deletion_requests set steps = steps || ${ctx.sql.json({ [s]: new Date().toISOString() })}::jsonb where id = ${requestId}`;
  const email = await ctx.integrations.auth.getEmail(userId);

  for (const step of STEPS) {
    if (done.has(step)) continue;
    switch (step) {
      case 'results': {
        const claims = await ctx.sql`select id from public.loop_claims where user_id = ${userId} and status in ('eligible', 'pending_review', 'processing')`;
        for (const c of claims) await ctx.sql`select internal.invalidate_claim(${c.id}::uuid, 'withdrawn', 'source_deleted', null)`;
        const attempts = await ctx.sql`select id from public.speed_attempts where user_id = ${userId} and status in ('eligible', 'pending_review', 'processing')`;
        for (const a of attempts) await ctx.sql`select internal.invalidate_attempt(${a.id}::uuid, 'withdrawn', 'source_deleted', null)`;
        break;
      }
      case 'courses': {
        const courses = await ctx.sql`select id from public.courses where creator_id = ${userId} and status <> 'withdrawn'`;
        for (const c of courses) await ctx.sql`select internal.withdraw_course(${c.id}::uuid, 'account_deleted', null)`;
        break;
      }
      case 'social': {
        // Communities and groups the runner owned pass on when their memberships are deleted below: the
        // database hands each to the longest-serving admin, otherwise member, otherwise closes it (with clean-up).
        const posts = await ctx.sql`select id from public.posts where author_id = ${userId}`;
        for (const p of posts) {
          const media = await ctx.sql`select derivative_path, upload_path from public.post_media where post_id = ${p.id}`;
          await ctx.blobs.remove(BUCKETS.media, media.map((m) => m.derivative_path).filter(Boolean) as string[]);
          await ctx.blobs.remove(BUCKETS.uploads, media.map((m) => m.upload_path as string));
        }
        await ctx.sql`delete from public.posts where author_id = ${userId}`;
        await ctx.sql`delete from public.comments where author_id = ${userId}`;
        await ctx.sql`delete from public.reactions where user_id = ${userId}`;
        await ctx.sql`delete from public.follows where follower_id = ${userId} or followee_id = ${userId}`;
        await ctx.sql`delete from public.club_memberships where user_id = ${userId}`;
        break;
      }
      case 'chat': {
        // DMs go entirely (both sides); group messages are emptied; returns the media files to delete.
        const [row] = await ctx.sql`select internal.chat_erase_user(${userId}::uuid) as paths`;
        const paths = (row?.paths ?? []) as string[];
        if (paths.length) await ctx.blobs.remove(BUCKETS.chatMedia, paths);
        break;
      }
      case 'stories': {
        // Stories, their views, the runner's list and mutes go; pictures held for a moderation case stay.
        const [row] = await ctx.sql`select internal.story_erase_user(${userId}::uuid) as paths`;
        const paths = (row?.paths ?? []) as string[];
        if (paths.length) await ctx.blobs.remove(BUCKETS.storyMedia, paths);
        break;
      }
      case 'billing':
        if (ctx.integrations.revenuecat) await ctx.integrations.revenuecat.deleteSubscriber(userId);
        break;
      case 'storage': {
        for (const bucket of [BUCKETS.evidence, BUCKETS.avatars, BUCKETS.exports, BUCKETS.uploads, BUCKETS.gearPhotos]) {
          const files = await ctx.blobs.list(bucket, userId);
          if (files.length) await ctx.blobs.remove(bucket, files);
        }
        break;
      }
      case 'auth':
        // Cascades to the profile and every row keyed to it.
        await ctx.integrations.auth.deleteUser(userId);
        break;
    }
    await mark(step);
  }
  await ctx.sql`update public.deletion_requests set status = 'completed', completed_at = now() where id = ${requestId}`;
  if (email) {
    try {
      const mail = accountDeletedEmail(ctx.env.APP_NAME);
      await ctx.integrations.sendEmail({ to: email, ...mail, tag: 'account_deleted', idempotencyKey: `account-deleted-${requestId}` });
      await ctx.sql`insert into internal.email_log (to_hash, template, status) values (${await sha256Hex(email.toLowerCase())}, 'account_deleted', 'sent')`;
    } catch (e) {
      ctx.log('deletion confirmation email not sent', { error: String((e as Error).message) });
    }
  }
};

export const exportReadyEmailTemplate = exportReadyEmail;

/** Raw evidence retention: purge after the season plus 30 days unless an integrity case is open (PRD §11). */
export const purgeRawEvidence: JobHandler = async (_payload, ctx) => {
  const due = await ctx.sql`
    select a.id from public.activities a left join public.seasons s on s.id = a.season_id
     where a.raw_evidence_purged_at is null
       and ((s.id is not null and s.settled_at is not null and s.settled_at + interval '30 days' < now()) or (s.id is null and a.ended_at + interval '30 days' < now()))
       and not exists (select 1 from public.integrity_cases ic where ic.status <> 'resolved'
                        and ic.object_id in (select id from public.loop_claims where activity_id = a.id union select id from public.speed_attempts where activity_id = a.id))
     limit 200`;
  for (const a of due) {
    const chunks = await ctx.sql`select storage_path from internal.activity_chunks where activity_id = ${a.id}`;
    await ctx.blobs.remove(BUCKETS.evidence, chunks.map((c) => c.storage_path as string));
    await ctx.sql`delete from internal.activity_chunks where activity_id = ${a.id}`;
    await ctx.sql`update public.activities set raw_evidence_purged_at = now(), events = null where id = ${a.id}`;
  }
};
