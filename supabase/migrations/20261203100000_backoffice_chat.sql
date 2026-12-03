-- Back office for the in-house chat (after 20261202120000_in_house_chat).
--
-- Staff see chat as switches and counts, never as content: message text and media reach the console only as
-- reported evidence on the moderation case page (that migration). This adds:
--   1. internal.chat_status (whether chat works for everyone, and a runner's own chat choices) on the runner
--      page and support conversations; the runner page also gets internal.chat_activity, counts that help
--      judge a report (messages lately, chats, media, reported and removed messages, how many runners
--      blocked them). Never whom a runner writes to, their chats, or anything they wrote.
--   2. Twelve daily metrics in a Chat group; ops_metrics counts each runner who sent a message once across
--      a range (internal.period_distinct) instead of adding up the days.
--   3. Indexes for the daily counts, and for held media by case (Supabase advisor: unindexed foreign key).
--   4. The metrics counted from the first day of the in-house chat.

-- ---------------------------------------------------------------------------------------------
-- 1. A runner's chat, as staff may see it
-- ---------------------------------------------------------------------------------------------
/**
 * Whether chat works for everyone (the three switches) and a runner's own chat choices: who may start a DM
 * with them and whether they share read receipts and typing (both reciprocal). Yes or no only.
 */
create or replace function internal.chat_status(p_user uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, public, internal as $$
  select jsonb_build_object(
    'enabled', internal.config_bool('messaging_enabled', true),
    'media_enabled', internal.config_bool('chat_media_enabled', true),
    'voice_enabled', internal.config_bool('chat_voice_enabled', true),
    'messages_from', coalesce((select s.messages_from from public.user_settings s where s.user_id = p_user), 'mutual'),
    'read_receipts', coalesce((select s.chat_read_receipts from public.user_settings s where s.user_id = p_user), true),
    'typing', coalesce((select s.chat_typing from public.user_settings s where s.user_id = p_user), true));
$$;

/**
 * Counts that help judge a report or a spam complaint: messages sent in the last day and week, DMs with any
 * message and group chats the runner is in, media sent in 30 days, their messages reported (moderation
 * cases) and removed by moderators, and how many runners block them. Never whom they write to, or what.
 */
create or replace function internal.chat_activity(p_user uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, public, internal as $$
  select jsonb_build_object(
    'dms', (select count(*) from public.conversations c where c.kind = 'dm' and p_user in (c.member_a, c.member_b) and c.last_seq > 0),
    'groups', (select count(*) from public.conversations c join public.club_memberships m on m.club_id = c.club_id
                where c.kind = 'group' and m.user_id = p_user and m.state = 'active'),
    'messages_24h', (select count(*) from public.chat_messages m where m.sender_id = p_user and m.kind = 'user' and m.created_at > now() - interval '24 hours'),
    'messages_7d', (select count(*) from public.chat_messages m where m.sender_id = p_user and m.kind = 'user' and m.created_at > now() - interval '7 days'),
    'media_30d', (select count(*) from public.chat_attachments a
                   where a.uploader_id = p_user and a.message_id is not null and a.status <> 'rejected' and a.created_at > now() - interval '30 days'),
    'messages_reported', (select count(*) from public.moderation_cases mc where mc.subject_user_id = p_user and mc.object_type = 'message'),
    'messages_removed', (select count(*) from public.chat_messages m where m.sender_id = p_user and m.deleted_by = 'moderator'),
    'blocked_by', (select count(*) from public.blocks b where b.blocked_id = p_user));
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Runner page and support conversation (as in 20261126120000, plus chat)
-- ---------------------------------------------------------------------------------------------
create or replace function public.ops_user_overview(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v uuid := internal.require_role('users.view');
  p public.profiles;
  v_auth jsonb;
begin
  select * into p from public.profiles where id = p_user;
  if not found then raise exception 'runner not found' using errcode = 'P0002'; end if;
  -- Sign-in facts without the address itself (columns vary between Auth versions, so read them dynamically).
  execute format('select jsonb_build_object(%s) from auth.users u where u.id = $1',
    concat_ws(', ',
      $f$'email_confirmed', u.email_confirmed_at is not null$f$,
      case when exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'last_sign_in_at')
           then $f$'last_sign_in_at', u.last_sign_in_at$f$ end,
      case when exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'banned_until')
           then $f$'banned_until', u.banned_until$f$ end,
      case when exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'is_anonymous')
           then $f$'is_anonymous', u.is_anonymous$f$ end))
    into v_auth using p_user;

  return jsonb_build_object(
    'profile', jsonb_build_object('id', p.id, 'handle', p.handle, 'display_name', p.display_name, 'bio', p.bio, 'status', p.status,
                 'visibility', p.visibility, 'discoverable', p.discoverable, 'city_label', p.city_label, 'avatar_kind', p.avatar_kind,
                 'district', (select d.name from public.districts d where d.id = p.district_id),
                 'created_at', p.created_at, 'updated_at', p.updated_at, 'onboarding_completed_at', p.onboarding_completed_at),
    'account', coalesce(v_auth, '{}'::jsonb),
    'stats', (select jsonb_build_object(
                 'runs', count(*), 'runs_30d', count(*) filter (where a.started_at > now() - interval '30 days'),
                 'distance_m', coalesce(sum(a.distance_m), 0), 'distance_30d_m', coalesce(sum(a.distance_m) filter (where a.started_at > now() - interval '30 days'), 0),
                 'moving_ms', coalesce(sum(a.moving_ms), 0), 'first_run_at', min(a.started_at), 'last_run_at', max(a.started_at),
                 'flagged_runs', count(*) filter (where coalesce(cardinality(a.integrity_flags), 0) > 0))
                from public.activities a where a.user_id = p.id and a.deleted_at is null)
             || (select jsonb_build_object(
                 'loops_eligible', count(*) filter (where lc.status = 'eligible'),
                 'loops_rejected', count(*) filter (where lc.status in ('unranked', 'invalid')),
                 'land_cells', coalesce(sum(lc.eligible_cell_count) filter (where lc.status = 'eligible'), 0))
                from public.loop_claims lc where lc.user_id = p.id and lc.parent_claim_id is null)
             || jsonb_build_object(
                 'movement_points', (select coalesce(sum(m.amount), 0) from internal.movement_ledger m where m.user_id = p.id),
                 'followers', (select count(*) from public.follows f where f.followee_id = p.id and f.state = 'accepted'),
                 'following', (select count(*) from public.follows f where f.follower_id = p.id and f.state = 'accepted'),
                 'clubs', (select count(*) from public.club_memberships cm where cm.user_id = p.id and cm.state = 'active'),
                 'posts', (select count(*) from public.posts po where po.author_id = p.id and po.status = 'published'),
                 'reports_against', (select count(*) from public.moderation_cases mc where mc.subject_user_id = p.id),
                 'reports_filed', (select count(*) from public.reports r where r.reporter_id = p.id)),
    'recent_activities', coalesce((select jsonb_agg(to_jsonb(x) order by x.started_at desc) from (
        select a.id, a.started_at, a.distance_m, a.moving_ms, a.status, a.integrity_flags, a.title,
               (select lc.status from public.loop_claims lc where lc.activity_id = a.id and lc.parent_claim_id is null limit 1) as claim_status,
               (select lc.eligible_cell_count from public.loop_claims lc where lc.activity_id = a.id and lc.parent_claim_id is null limit 1) as claim_cells
          from public.activities a where a.user_id = p.id and a.deleted_at is null order by a.started_at desc limit 12) x), '[]'::jsonb),
    'moderation_cases', coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (
        select mc.id, mc.object_type, mc.status, mc.priority, mc.outcome, mc.report_count, mc.created_at, mc.resolved_at
          from public.moderation_cases mc where mc.subject_user_id = p.id order by mc.created_at desc limit 10) x), '[]'::jsonb),
    'integrity_cases', coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (
        select ic.id, ic.kind, ic.status, ic.resolution, ic.hold_from_competition, ic.created_at, ic.resolved_at
          from public.integrity_cases ic where ic.subject_user_id = p.id order by ic.created_at desc limit 10) x), '[]'::jsonb),
    'support_tickets', coalesce((select jsonb_agg(to_jsonb(x) order by x.last_message_at desc) from (
        select t.id, t.subject, t.category, t.status, t.priority, t.created_at, t.last_message_at
          from public.support_tickets t where t.user_id = p.id order by t.last_message_at desc limit 10) x), '[]'::jsonb),
    'entitlements', coalesce((select jsonb_agg(jsonb_build_object('entitlement', e.entitlement, 'status', e.status, 'is_active', e.is_active,
                      'store', e.store, 'expires_at', e.expires_at, 'source', e.source)) from public.entitlements e where e.user_id = p.id), '[]'::jsonb),
    'devices', coalesce((select jsonb_agg(jsonb_build_object('platform', pt.platform, 'last_seen_at', pt.last_seen_at, 'disabled', pt.disabled_at is not null)
                      order by pt.last_seen_at desc nulls last) from public.push_tokens pt where pt.user_id = p.id), '[]'::jsonb),
    'consents', coalesce((select jsonb_agg(to_jsonb(x) order by x.kind) from (
        select distinct on (c.kind) c.kind, c.granted, c.version, c.created_at
          from public.consents c where c.user_id = p.id order by c.kind, c.created_at desc) x), '[]'::jsonb),
    'lifecycle', jsonb_build_object(
        'exports', coalesce((select jsonb_agg(jsonb_build_object('status', de.status, 'created_at', de.created_at, 'completed_at', de.completed_at) order by de.created_at desc)
                      from (select * from public.data_exports de where de.user_id = p.id order by de.created_at desc limit 5) de), '[]'::jsonb),
        'deletion', (select jsonb_build_object('status', dr.status, 'requested_at', dr.requested_at, 'completed_at', dr.completed_at)
                      from public.deletion_requests dr where dr.user_id = p.id order by dr.requested_at desc limit 1)),
    'roles', coalesce((select jsonb_agg(jsonb_build_object('role', sr.role, 'label', d.label, 'granted_at', sr.granted_at))
                      from public.staff_roles sr join internal.staff_role_defs d on d.key = sr.role
                     where sr.user_id = p.id and sr.revoked_at is null), '[]'::jsonb),
    'staff_actions', coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (
        select al.id, al.action, al.object_type, al.created_at, al.details ->> 'reason' as reason, ap.handle as actor
          from internal.audit_log al left join public.profiles ap on ap.id = al.actor_id
         where al.object_id = p.id::text and al.actor_kind = 'staff' order by al.created_at desc limit 20) x), '[]'::jsonb),
    'sharing', internal.live_sharing_status(p.id),
    -- Chat: whether it works and the runner's own choices, then counts only (never whom they write to, or what).
    'chat', internal.chat_status(p.id) || internal.chat_activity(p.id),
    'can_manage', authz.has_role(v, 'users.manage'),
    'is_self', v = p.id);
end $$;

create or replace function public.ops_support_ticket(p_ticket uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v uuid := internal.require_role('support');
  t public.support_tickets;
begin
  select * into t from public.support_tickets where id = p_ticket;
  if not found then raise exception 'conversation not found' using errcode = 'P0002'; end if;
  if t.staff_unread then update public.support_tickets set staff_unread = false where id = p_ticket; end if;
  return jsonb_build_object(
    'ticket', to_jsonb(t),
    'runner', (select jsonb_build_object('id', p.id, 'handle', p.handle, 'display_name', p.display_name, 'status', p.status,
                 'joined_at', p.created_at, 'avatar_kind', p.avatar_kind,
                 'runs', (select count(*) from public.activities a where a.user_id = p.id and a.deleted_at is null),
                 'last_run_at', (select max(a.started_at) from public.activities a where a.user_id = p.id and a.deleted_at is null),
                 'tickets', (select count(*) from public.support_tickets o where o.user_id = p.id),
                 'sharing', internal.live_sharing_status(p.id),
                 'chat', internal.chat_status(p.id))
               from public.profiles p where p.id = t.user_id),
    'assignee', (select jsonb_build_object('id', a.id, 'handle', a.handle, 'display_name', a.display_name) from public.profiles a where a.id = t.assigned_to),
    'messages', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'from', m.author_kind, 'body', m.body, 'internal', m.internal,
                   'at', m.created_at, 'author', case when m.author_kind = 'staff' then (select handle from public.profiles s where s.id = m.author_id) end)
                   order by m.created_at) from public.support_messages m where m.ticket_id = t.id), '[]'::jsonb),
    'other_tickets', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'subject', o.subject, 'status', o.status, 'created_at', o.created_at)
                   order by o.created_at desc) from (select * from public.support_tickets o where o.user_id = t.user_id and o.id <> t.id
                   order by o.created_at desc limit 10) o), '[]'::jsonb),
    'agents', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'handle', p.handle, 'display_name', p.display_name) order by p.handle)
                   from (select distinct sr.user_id from public.staff_roles sr where sr.revoked_at is null) s
                   join public.profiles p on p.id = s.user_id where authz.has_role(s.user_id, 'support')), '[]'::jsonb),
    'me', v);
end $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Daily metrics: the Chat group
-- ---------------------------------------------------------------------------------------------
-- No source of these is purged on a schedule (edit history and unsent uploads are, and neither is counted),
-- so internal.metric_kept needs no chat margins: deleting an account or closing a group removes its chats,
-- and a recount after that counts what is left, like runs.
create or replace function internal.metric_catalog() returns jsonb
language sql immutable set search_path = pg_catalog as $$
  select '[
    {"key":"active_runners","label":"Active runners","unit":"runners","agg":"distinct","group":"Running"},
    {"key":"runs","label":"Runs","unit":"runs","agg":"sum","group":"Running"},
    {"key":"distance_km","label":"Distance","unit":"km","agg":"sum","group":"Running"},
    {"key":"moving_hours","label":"Time moving","unit":"h","agg":"sum","group":"Running"},
    {"key":"loops_claimed","label":"Loops that claimed land","unit":"loops","agg":"sum","group":"Territory"},
    {"key":"loops_rejected","label":"Loops not counted","unit":"loops","agg":"sum","group":"Territory"},
    {"key":"land_cells","label":"Land cells captured","unit":"cells","agg":"sum","group":"Territory"},
    {"key":"land_km2","label":"Land captured","unit":"km²","agg":"sum","group":"Territory"},
    {"key":"signups","label":"Sign-ups","unit":"runners","agg":"sum","group":"Growth"},
    {"key":"onboarded","label":"Finished onboarding","unit":"runners","agg":"sum","group":"Growth"},
    {"key":"posts","label":"Posts","unit":"posts","agg":"sum","group":"Community"},
    {"key":"comments","label":"Comments","unit":"comments","agg":"sum","group":"Community"},
    {"key":"follows","label":"New follows","unit":"follows","agg":"sum","group":"Community"},
    {"key":"club_joins","label":"Club joins","unit":"joins","agg":"sum","group":"Community"},
    {"key":"reports","label":"Reports","unit":"reports","agg":"sum","group":"Trust & safety"},
    {"key":"moderation_resolved","label":"Moderation cases resolved","unit":"cases","agg":"sum","group":"Trust & safety"},
    {"key":"integrity_opened","label":"Integrity cases opened","unit":"cases","agg":"sum","group":"Trust & safety"},
    {"key":"route_proposals","label":"Route proposals","unit":"proposals","agg":"sum","group":"Trust & safety"},
    {"key":"support_opened","label":"Support conversations","unit":"conversations","agg":"sum","group":"Support"},
    {"key":"support_solved","label":"Support solved","unit":"conversations","agg":"sum","group":"Support"},
    {"key":"support_first_response_min","label":"First response (median)","unit":"min","agg":"median","group":"Support"},
    {"key":"pushes_sent","label":"Push notifications sent","unit":"pushes","agg":"sum","group":"Platform"},
    {"key":"emails_sent","label":"Emails sent","unit":"emails","agg":"sum","group":"Platform"},
    {"key":"jobs_dead","label":"Jobs that failed","unit":"jobs","agg":"sum","group":"Platform"},
    {"key":"planned_routes_created","label":"Planned routes saved","unit":"routes","agg":"sum","group":"Running tools","description":"Routes runners planned and saved in the route builder."},
    {"key":"route_snap_requests","label":"Path-following requests","unit":"requests","agg":"sum","group":"Running tools","description":"Legs drawn along paths with Mapbox, from the daily count per runner. Counted per UTC day."},
    {"key":"live_links_started","label":"Live links started","unit":"links","agg":"sum","group":"Running tools","description":"Live links made for one run or as a standing link. Runs shared with friends are counted separately."},
    {"key":"live_links_opened","label":"Live links opened","unit":"links","agg":"sum","group":"Running tools","description":"Of the links started that day, those opened at least once."},
    {"key":"running_now_peak","label":"Most runners out at once","unit":"runners","agg":"max","group":"Running tools","description":"The highest runners-out-right-now count that day, everywhere. Counted per UTC day."},
    {"key":"friends_live_runs","label":"Runs shared live with friends","unit":"runs","agg":"sum","group":"Running tools","description":"Runs shared live with the friends a runner chose, or with all their friends."},
    {"key":"route_proposals_stretch","label":"Proposals from part of a run","unit":"proposals","agg":"sum","group":"Running tools","description":"Speed-route proposals made from a stretch of a run rather than the whole run."},
    {"key":"route_proposals_a_to_b","label":"Start-to-finish proposals","unit":"proposals","agg":"sum","group":"Running tools","description":"Proposals built as start-to-finish routes rather than loops."},
    {"key":"route_review_hours_median","label":"Route review time (median)","unit":"h","agg":"median","group":"Running tools","description":"Hours from proposal to a decision by a reviewer, for proposals decided that day."},
    {"key":"gear_added","label":"Pairs of shoes added","unit":"pairs","agg":"sum","group":"Running tools","description":"Pairs of shoes runners added."},
    {"key":"runs_with_gear","label":"Runs with shoes","unit":"runs","agg":"sum","group":"Running tools","description":"Runs counted towards a pair of shoes, counted like Runs."},
    {"key":"gear_reminders_sent","label":"Shoe reminders sent","unit":"reminders","agg":"sum","group":"Running tools","description":"Reminders sent when a pair reaches 90% or 100% of its distance."},
    {"key":"chat_messages","label":"Messages sent","unit":"messages","agg":"sum","group":"Chat","description":"Messages runners sent in DMs and group chats, replies in threads included and messages deleted later too. Notes such as someone joining a group are not counted."},
    {"key":"chat_senders","label":"Runners who sent a message","unit":"runners","agg":"distinct","group":"Chat","description":"Runners who sent at least one message. The total for a range counts each runner once."},
    {"key":"chat_group_messages","label":"Messages in group chats","unit":"messages","agg":"sum","group":"Chat","description":"Of the messages sent, those in a club’s group chat."},
    {"key":"chat_dms_started","label":"DMs started","unit":"chats","agg":"sum","group":"Chat","description":"Direct-message chats whose first message was sent that day (opening a chat without writing does not count)."},
    {"key":"chat_photos","label":"Photos sent","unit":"photos","agg":"sum","group":"Chat","description":"Photos sent in messages, not counting any the checks turned away."},
    {"key":"chat_videos","label":"Videos sent","unit":"videos","agg":"sum","group":"Chat","description":"Videos sent in messages, not counting any the checks turned away."},
    {"key":"chat_voice_notes","label":"Voice notes sent","unit":"notes","agg":"sum","group":"Chat","description":"Voice notes sent in messages, not counting any the checks turned away."},
    {"key":"chat_media_mb","label":"Media sent","unit":"MB","agg":"sum","group":"Chat","description":"Size of the photos, videos and voice notes sent, as stored after the checks (thumbnails not included)."},
    {"key":"chat_media_rejected","label":"Media turned away","unit":"files","agg":"sum","group":"Chat","description":"Photos, videos and voice notes sent that day that the checks refused, so nobody received them."},
    {"key":"chat_reactions","label":"Reactions","unit":"reactions","agg":"sum","group":"Chat","description":"Emoji reactions added to messages and still there."},
    {"key":"chat_messages_reported","label":"Messages reported","unit":"reports","agg":"sum","group":"Chat","description":"Reports of messages, each opening or joining a moderation case."},
    {"key":"chat_messages_removed","label":"Messages removed by moderators","unit":"messages","agg":"sum","group":"Chat","description":"Messages a moderator emptied for everyone, counted on the day of the removal."}
  ]'::jsonb;
$$;

create or replace function internal.refresh_metrics(p_from date, p_to date) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  tz text := internal.analytics_tz();
  t0 timestamptz := (p_from::timestamp at time zone tz);
  t1 timestamptz := ((p_to + 1)::timestamp at time zone tz);
begin
  perform pg_advisory_xact_lock(hashtext('internal.refresh_metrics'));
  -- Days whose source rows may already be purged keep the values counted while the rows were there.
  delete from internal.metrics_daily where day between p_from and p_to and not internal.metric_kept(metric, day);
  insert into internal.metrics_daily (day, metric, value)
  select d, m, v from (
    select (created_at at time zone tz)::date d, 'signups' m, count(*)::float v from public.profiles where created_at >= t0 and created_at < t1 group by 1
    union all
    select (onboarding_completed_at at time zone tz)::date, 'onboarded', count(*) from public.profiles
     where onboarding_completed_at >= t0 and onboarding_completed_at < t1 group by 1
    union all
    select (started_at at time zone tz)::date, 'runs', count(*) from public.activities
     where started_at >= t0 and started_at < t1 and deleted_at is null and status not in ('failed', 'deleted') group by 1
    union all
    select (started_at at time zone tz)::date, 'active_runners', count(distinct user_id) from public.activities
     where started_at >= t0 and started_at < t1 and deleted_at is null and status not in ('failed', 'deleted') group by 1
    union all
    select (started_at at time zone tz)::date, 'distance_km', coalesce(sum(distance_m), 0) / 1000.0 from public.activities
     where started_at >= t0 and started_at < t1 and deleted_at is null and status not in ('failed', 'deleted') group by 1
    union all
    select (started_at at time zone tz)::date, 'moving_hours', coalesce(sum(moving_ms), 0) / 3600000.0 from public.activities
     where started_at >= t0 and started_at < t1 and deleted_at is null and status not in ('failed', 'deleted') group by 1
    union all
    select (created_at at time zone tz)::date, 'loops_claimed', count(*) from public.loop_claims
     where created_at >= t0 and created_at < t1 and parent_claim_id is null and status = 'eligible' group by 1
    union all
    select (created_at at time zone tz)::date, 'loops_rejected', count(*) from public.loop_claims
     where created_at >= t0 and created_at < t1 and parent_claim_id is null and status in ('unranked', 'invalid') group by 1
    union all
    select (created_at at time zone tz)::date, 'land_cells', coalesce(sum(eligible_cell_count), 0) from public.loop_claims
     where created_at >= t0 and created_at < t1 and parent_claim_id is null and status = 'eligible' group by 1
    union all
    select (created_at at time zone tz)::date, 'land_km2', coalesce(sum(eligible_area_m2), 0) / 1e6 from public.loop_claims
     where created_at >= t0 and created_at < t1 and parent_claim_id is null and status = 'eligible' group by 1
    union all
    select (created_at at time zone tz)::date, 'posts', count(*) from public.posts where created_at >= t0 and created_at < t1 and status = 'published' group by 1
    union all
    select (created_at at time zone tz)::date, 'comments', count(*) from public.comments where created_at >= t0 and created_at < t1 and status = 'visible' group by 1
    union all
    select (accepted_at at time zone tz)::date, 'follows', count(*) from public.follows where accepted_at >= t0 and accepted_at < t1 and state = 'accepted' group by 1
    union all
    select (created_at at time zone tz)::date, 'club_joins', count(*) from public.club_memberships where created_at >= t0 and created_at < t1 and state = 'active' group by 1
    union all
    select (created_at at time zone tz)::date, 'reports', count(*) from public.reports where created_at >= t0 and created_at < t1 group by 1
    union all
    select (resolved_at at time zone tz)::date, 'moderation_resolved', count(*) from public.moderation_cases where resolved_at >= t0 and resolved_at < t1 group by 1
    union all
    select (created_at at time zone tz)::date, 'integrity_opened', count(*) from public.integrity_cases where created_at >= t0 and created_at < t1 group by 1
    union all
    select (created_at at time zone tz)::date, 'route_proposals', count(*) from public.route_proposals where created_at >= t0 and created_at < t1 group by 1
    union all
    select (created_at at time zone tz)::date, 'support_opened', count(*) from public.support_tickets where created_at >= t0 and created_at < t1 group by 1
    union all
    select (solved_at at time zone tz)::date, 'support_solved', count(*) from public.support_tickets where solved_at >= t0 and solved_at < t1 group by 1
    union all
    select (created_at at time zone tz)::date, 'support_first_response_min',
           percentile_cont(0.5) within group (order by extract(epoch from first_response_at - created_at) / 60.0)
      from public.support_tickets where created_at >= t0 and created_at < t1 and first_response_at is not null group by 1
    union all
    select (created_at at time zone tz)::date, 'pushes_sent', count(*) from public.notifications where created_at >= t0 and created_at < t1 and push_state = 'sent' group by 1
    union all
    select (sent_at at time zone tz)::date, 'emails_sent', count(*) from internal.email_outbox where sent_at >= t0 and sent_at < t1 and status = 'sent' group by 1
    union all
    select (coalesce(finished_at, updated_at) at time zone tz)::date, 'jobs_dead', count(*) from internal.jobs
     where status = 'dead' and coalesce(finished_at, updated_at) >= t0 and coalesce(finished_at, updated_at) < t1 group by 1
    -- Running tools (counts only; nothing about any one runner).
    union all
    select (created_at at time zone tz)::date, 'planned_routes_created', count(*) from public.planned_routes
     where created_at >= t0 and created_at < t1 group by 1
    union all
    -- The per-runner counts are kept per UTC day, so this metric's days are UTC days.
    select day, 'route_snap_requests', coalesce(sum(requests), 0) from internal.route_snap_usage where day between p_from and p_to group by 1
    union all
    select (created_at at time zone tz)::date, 'live_links_started', count(*) from public.live_links
     where created_at >= t0 and created_at < t1 and kind in ('run', 'standing') group by 1
    union all
    select (created_at at time zone tz)::date, 'live_links_opened', count(*) from public.live_links
     where created_at >= t0 and created_at < t1 and kind in ('run', 'standing') and views > 0 group by 1
    union all
    -- Kept per UTC day by the every-minute count.
    select day, 'running_now_peak', max(peak) from internal.running_now_peaks where day between p_from and p_to group by 1
    union all
    select (created_at at time zone tz)::date, 'friends_live_runs', count(*) from public.live_links
     where created_at >= t0 and created_at < t1 and kind = 'friends' group by 1
    union all
    select (created_at at time zone tz)::date, 'route_proposals_stretch', count(*) from public.route_proposals
     where created_at >= t0 and created_at < t1 and from_m is not null group by 1
    union all
    select (created_at at time zone tz)::date, 'route_proposals_a_to_b', count(*) from public.route_proposals
     where created_at >= t0 and created_at < t1 and closed = false group by 1
    union all
    select (decided_at at time zone tz)::date, 'route_review_hours_median',
           percentile_cont(0.5) within group (order by extract(epoch from decided_at - created_at) / 3600.0)
      from public.route_proposals where decided_at >= t0 and decided_at < t1 and reviewed_by is not null and status in ('approved', 'declined') group by 1
    union all
    select (created_at at time zone tz)::date, 'gear_added', count(*) from public.gear where created_at >= t0 and created_at < t1 group by 1
    union all
    select (started_at at time zone tz)::date, 'runs_with_gear', count(*) from public.activities
     where started_at >= t0 and started_at < t1 and deleted_at is null and status not in ('failed', 'deleted') and gear_id is not null group by 1
    union all
    select (created_at at time zone tz)::date, 'gear_reminders_sent', count(*) from public.notifications
     where created_at >= t0 and created_at < t1 and kind = 'gear_reminder' group by 1
    -- Chat (counts only; never who wrote to whom, or what).
    union all
    select (created_at at time zone tz)::date, 'chat_messages', count(*) from public.chat_messages
     where created_at >= t0 and created_at < t1 and kind = 'user' group by 1
    union all
    select (created_at at time zone tz)::date, 'chat_senders', count(distinct sender_id) from public.chat_messages
     where created_at >= t0 and created_at < t1 and kind = 'user' and sender_id is not null group by 1
    union all
    select (m.created_at at time zone tz)::date, 'chat_group_messages', count(*) from public.chat_messages m
      join public.conversations c on c.id = m.conversation_id
     where m.created_at >= t0 and m.created_at < t1 and m.kind = 'user' and c.kind = 'group' group by 1
    union all
    -- A DM starts with its first message, not when one side opens it.
    select (m.created_at at time zone tz)::date, 'chat_dms_started', count(*) from public.chat_messages m
      join public.conversations c on c.id = m.conversation_id
     where m.created_at >= t0 and m.created_at < t1 and m.kind = 'user' and c.kind = 'dm'
       and not exists (select 1 from public.chat_messages e where e.conversation_id = m.conversation_id and e.kind = 'user' and e.seq < m.seq) group by 1
    union all
    -- Media counts on the day its message was sent; files the checks refused are counted apart.
    select (m.created_at at time zone tz)::date, case a.kind when 'image' then 'chat_photos' when 'video' then 'chat_videos' else 'chat_voice_notes' end, count(*)
      from public.chat_attachments a join public.chat_messages m on m.id = a.message_id
     where m.created_at >= t0 and m.created_at < t1 and a.status <> 'rejected' group by 1, 2
    union all
    select (m.created_at at time zone tz)::date, 'chat_media_mb', coalesce(sum(a.bytes), 0) / 1048576.0
      from public.chat_attachments a join public.chat_messages m on m.id = a.message_id
     where m.created_at >= t0 and m.created_at < t1 and a.status <> 'rejected' group by 1
    union all
    select (m.created_at at time zone tz)::date, 'chat_media_rejected', count(*)
      from public.chat_attachments a join public.chat_messages m on m.id = a.message_id
     where m.created_at >= t0 and m.created_at < t1 and a.status = 'rejected' group by 1
    union all
    select (created_at at time zone tz)::date, 'chat_reactions', count(*) from public.chat_reactions where created_at >= t0 and created_at < t1 group by 1
    union all
    select (created_at at time zone tz)::date, 'chat_messages_reported', count(*) from public.reports
     where created_at >= t0 and created_at < t1 and object_type = 'message' group by 1
    union all
    select (deleted_at at time zone tz)::date, 'chat_messages_removed', count(*) from public.chat_messages
     where deleted_at >= t0 and deleted_at < t1 and deleted_by = 'moderator' group by 1
  ) x where d between p_from and p_to and not internal.metric_kept(x.m, x.d);
  update internal.metrics_meta set refreshed_at = now() where id;
end $$;


/**
 * A "distinct" metric's total for a range: each runner once across the whole range, not the sum of the days.
 * Null for a metric without such a total.
 */
create or replace function internal.period_distinct(p_metric text, p_from date, p_to date) returns integer
language plpgsql stable security definer set search_path = pg_catalog, public, internal as $$
declare
  tz text := internal.analytics_tz();
  t0 timestamptz := (p_from::timestamp at time zone tz);
  t1 timestamptz := ((p_to + 1)::timestamp at time zone tz);
begin
  return case p_metric
    when 'active_runners' then internal.period_active_runners(p_from, p_to)
    when 'chat_senders' then (select count(distinct sender_id)::integer from public.chat_messages
                               where created_at >= t0 and created_at < t1 and kind = 'user' and sender_id is not null)
  end;
end $$;

-- Totals for a range: "max" metrics take the highest day, "distinct" ones count each runner once.
create or replace function public.ops_metrics(p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v uuid := internal.require_role('analytics');
  tz text := internal.analytics_tz();
  v_today date := (now() at time zone tz)::date;
  v_to date := least(coalesce(p_to, v_today), v_today);
  v_from date := greatest(coalesce(p_from, v_to - 29), v_to - 365);
  v_len integer;
  v_pfrom date;
  v_pto date;
begin
  if v_from > v_to then raise exception 'the start must be before the end' using errcode = '22023'; end if;
  if (select refreshed_at from internal.metrics_meta where id) < now() - interval '10 minutes' then
    -- Skip when another request or the hourly job is refreshing right now; it will have today's numbers.
    if pg_try_advisory_xact_lock(hashtext('internal.refresh_metrics')) then
      begin
        perform internal.refresh_metrics(v_today - 1, v_today);
      exception when others then
        raise warning 'ops_metrics: refresh skipped: % (%)', sqlerrm, sqlstate;
      end;
    end if;
  end if;
  v_len := v_to - v_from + 1;
  v_pto := v_from - 1;
  v_pfrom := v_from - v_len;
  return (
    with cat as (select e ->> 'key' k, e ->> 'agg' agg from jsonb_array_elements(internal.metric_catalog()) e),
    days as (select d::date d from generate_series(v_from, v_to, interval '1 day') d),
    series as (
      select c.k, jsonb_agg(coalesce(m.value, 0) order by days.d) vals
        from cat c cross join days left join internal.metrics_daily m on m.day = days.d and m.metric = c.k
       group by c.k
    ),
    tot as (
      select c.k,
             case c.agg when 'median' then (select avg(value) from internal.metrics_daily where metric = c.k and day between v_from and v_to)
                        when 'max' then coalesce((select max(value) from internal.metrics_daily where metric = c.k and day between v_from and v_to), 0)
                        when 'distinct' then coalesce(internal.period_distinct(c.k, v_from, v_to), 0)
                        else coalesce((select sum(value) from internal.metrics_daily where metric = c.k and day between v_from and v_to), 0) end cur,
             case c.agg when 'median' then (select avg(value) from internal.metrics_daily where metric = c.k and day between v_pfrom and v_pto)
                        when 'max' then coalesce((select max(value) from internal.metrics_daily where metric = c.k and day between v_pfrom and v_pto), 0)
                        when 'distinct' then coalesce(internal.period_distinct(c.k, v_pfrom, v_pto), 0)
                        else coalesce((select sum(value) from internal.metrics_daily where metric = c.k and day between v_pfrom and v_pto), 0) end prev
        from cat c
    )
    select jsonb_build_object(
      'time_zone', tz, 'from', v_from, 'to', v_to, 'previous_from', v_pfrom, 'previous_to', v_pto,
      'refreshed_at', (select refreshed_at from internal.metrics_meta where id),
      'catalog', internal.metric_catalog(),
      'days', (select jsonb_agg(d order by d) from days),
      'series', (select jsonb_object_agg(k, vals) from series),
      'totals', (select jsonb_object_agg(k, cur) from tot),
      'previous', (select jsonb_object_agg(k, prev) from tot))
  );
end $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Indexes
-- ---------------------------------------------------------------------------------------------
-- The daily counts read messages and reactions by when they were made. Block-range indexes suit rows
-- written in time order and cost next to nothing on each send.
create index if not exists chat_messages_created_brin on public.chat_messages using brin (created_at);
create index if not exists chat_reactions_created_brin on public.chat_reactions using brin (created_at);
create index if not exists chat_messages_removed_idx on public.chat_messages (deleted_at) where deleted_by = 'moderator';
-- Supabase advisor (unindexed foreign key): held media is found and released by its case.
create index if not exists chat_held_media_case_idx on internal.chat_held_media (case_id);

-- ---------------------------------------------------------------------------------------------
-- 5. Grants: the helpers are for the staff functions above, never called directly
-- ---------------------------------------------------------------------------------------------
revoke execute on function internal.chat_status(uuid), internal.chat_activity(uuid), internal.period_distinct(text, date, date) from public, anon, authenticated;
grant execute on function internal.chat_status(uuid), internal.chat_activity(uuid), internal.period_distinct(text, date, date) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 6. Count the chat metrics from the first day of the in-house chat
-- ---------------------------------------------------------------------------------------------
do $$
begin
  perform internal.refresh_metrics(date '2026-12-02', (now() at time zone internal.analytics_tz())::date);
end $$;
