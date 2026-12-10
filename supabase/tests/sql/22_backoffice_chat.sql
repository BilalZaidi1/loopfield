-- Back office for the in-house chat: a runner's chat as staff see it (the switches, the runner's own choices
-- and counts, never whom they write to or what) on the runner page and support conversations, the twelve Chat
-- metrics on fixed data with their range totals, and what the SQL editor cannot read.
begin;
select plan(40);

insert into auth.users (id, email) values
  ('9c100000-0000-4000-8000-000000000001', 'support@bo-chat.test'),
  ('9c200000-0000-4000-8000-000000000002', 'moderator@bo-chat.test'),
  ('9c300000-0000-4000-8000-000000000003', 'routes@bo-chat.test'),
  ('9c400000-0000-4000-8000-000000000004', 'analyst@bo-chat.test'),
  ('9d100000-0000-4000-8000-000000000001', 'ali@bo-chat.test'),
  ('9d200000-0000-4000-8000-000000000002', 'bea@bo-chat.test'),
  ('9d300000-0000-4000-8000-000000000003', 'cara@bo-chat.test');
update public.profiles set handle = 'bo_chat_ali', display_name = 'Ali' where id = '9d100000-0000-4000-8000-000000000001';
update public.profiles set handle = 'bo_chat_bea', display_name = 'Bea' where id = '9d200000-0000-4000-8000-000000000002';
update public.profiles set handle = 'bo_chat_cara', display_name = 'Cara' where id = '9d300000-0000-4000-8000-000000000003';
select internal.make_console_user('9c100000-0000-4000-8000-000000000001', 'Support', array['support']);
select internal.make_console_user('9c200000-0000-4000-8000-000000000002', 'Moderator', array['moderator']);
select internal.make_console_user('9c300000-0000-4000-8000-000000000003', 'Routes', array['route_reviewer']);
select internal.make_console_user('9c400000-0000-4000-8000-000000000004', 'Analyst', array['analyst']);

create function pg_temp.as_user(p uuid, aal text default 'aal2') returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated', 'aal', aal)::text, true);
$$;
create function pg_temp.msg(p_conv uuid, p_seq bigint, p_sender uuid, p_at timestamptz, p_body text default 'Secret plan for Sunday') returns uuid language sql as $$
  insert into public.chat_messages (conversation_id, seq, version, sender_id, kind, body, created_at)
  values (p_conv, p_seq, p_seq, p_sender, 'user', p_body, p_at) returning id;
$$;
create function pg_temp.media(p_conv uuid, p_message uuid, p_uploader uuid, p_kind text, p_bytes bigint, p_status text, p_at timestamptz) returns void language sql as $$
  insert into public.chat_attachments (conversation_id, message_id, uploader_id, kind, mime, bytes, path, status, created_at)
  values (p_conv, p_message, p_uploader, p_kind, case p_kind when 'image' then 'image/jpeg' when 'video' then 'video/mp4' else 'audio/mp4' end,
          p_bytes, p_conv || '/' || gen_random_uuid() || '.bin', p_status, p_at);
$$;

-- Five days ago at noon, so nothing made today falls on the same day.
create temp table d as
  select (now() at time zone internal.analytics_tz())::date - 5 as day,
         (((now() at time zone internal.analytics_tz())::date - 5) + time '12:00') at time zone internal.analytics_tz() as noon;
grant select on d to authenticated;
create temp table t (dm uuid, quiet uuid, other uuid, grp uuid, club uuid, removed uuid, ticket uuid, ov jsonb, tk jsonb);
insert into t default values;
grant select, update on t to authenticated;

-- Ali and Bea write on the day; Ali opened a DM with Cara and never wrote; Bea and Cara started theirs the day before.
with x as (insert into public.conversations (kind, member_a, member_b, created_by, last_seq, last_version)
           values ('dm', '9d100000-0000-4000-8000-000000000001', '9d200000-0000-4000-8000-000000000002', '9d100000-0000-4000-8000-000000000001', 5, 5) returning id)
update t set dm = (select id from x);
with x as (insert into public.conversations (kind, member_a, member_b, created_by)
           values ('dm', '9d100000-0000-4000-8000-000000000001', '9d300000-0000-4000-8000-000000000003', '9d100000-0000-4000-8000-000000000001') returning id)
update t set quiet = (select id from x);
with x as (insert into public.conversations (kind, member_a, member_b, created_by, last_seq, last_version)
           values ('dm', '9d200000-0000-4000-8000-000000000002', '9d300000-0000-4000-8000-000000000003', '9d300000-0000-4000-8000-000000000003', 3, 3) returning id)
update t set other = (select id from x);
-- A group of Ali and Bea (its chat is made with the group).
with c as (insert into public.clubs (kind, name, visibility, join_policy, created_by)
           values ('group', 'Dawn Crew Chat', 'private', 'invite_only', '9d100000-0000-4000-8000-000000000001') returning id)
update t set club = (select id from c);
update t set grp = (select id from public.conversations where club_id = (select club from t));
insert into public.club_memberships (club_id, user_id, role, state)
  select club, u, r, 'active' from t, (values ('9d100000-0000-4000-8000-000000000001'::uuid, 'owner'), ('9d200000-0000-4000-8000-000000000002'::uuid, 'member')) v(u, r)
  on conflict (club_id, user_id) do update set state = 'active';

-- The day: five messages in Ali and Bea's DM (Bea's with two photos; a video the checks refused; a voice note;
-- one a moderator removed), two in the group plus a note there, and one in Bea and Cara's DM.
select pg_temp.msg((select dm from t), 1, '9d100000-0000-4000-8000-000000000001', noon) from d;
select pg_temp.media((select dm from t), pg_temp.msg((select dm from t), 2, '9d200000-0000-4000-8000-000000000002', noon + interval '1 minute'),
                     '9d200000-0000-4000-8000-000000000002', 'image', 1048576, 'ready', noon) from d;
select pg_temp.media((select dm from t), (select id from public.chat_messages where conversation_id = (select dm from t) and seq = 2),
                     '9d200000-0000-4000-8000-000000000002', 'image', 1048576, 'ready', noon) from d;
select pg_temp.media((select dm from t), pg_temp.msg((select dm from t), 3, '9d100000-0000-4000-8000-000000000001', noon + interval '2 minutes'),
                     '9d100000-0000-4000-8000-000000000001', 'video', 5242880, 'rejected', noon) from d;
select pg_temp.media((select dm from t), pg_temp.msg((select dm from t), 4, '9d100000-0000-4000-8000-000000000001', noon + interval '3 minutes'),
                     '9d100000-0000-4000-8000-000000000001', 'voice', 524288, 'ready', noon) from d;
update t set removed = (select pg_temp.msg((select dm from t), 5, '9d100000-0000-4000-8000-000000000001', noon + interval '4 minutes') from d);
update public.chat_messages set body = null, deleted_at = d.noon + interval '2 hours', deleted_by = 'moderator' from d where id = (select removed from t);
insert into public.reports (reporter_id, object_type, object_id, category, case_id, created_at)
  select '9d200000-0000-4000-8000-000000000002', 'message', removed::text, 'spam',
         internal.open_moderation_case('message', removed::text, 'spam', '9d100000-0000-4000-8000-000000000001'), d.noon + interval '1 hour'
    from t, d;
select pg_temp.msg((select grp from t), 100, '9d100000-0000-4000-8000-000000000001', noon) from d;
select pg_temp.msg((select grp from t), 101, '9d200000-0000-4000-8000-000000000002', noon) from d;
insert into public.chat_messages (conversation_id, seq, version, kind, system_event, created_at)
  select grp, 99, 99, 'system', '{"type": "renamed"}', d.noon from t, d;
insert into public.chat_reactions (message_id, user_id, emoji, created_at)
  select m.id, u, '🔥', d.noon from d, t, public.chat_messages m, (values (1, '9d200000-0000-4000-8000-000000000002'::uuid), (2, '9d100000-0000-4000-8000-000000000001'::uuid)) v(s, u)
   where m.conversation_id = t.dm and m.seq = v.s;
-- Bea and Cara: both wrote the day before; Bea again on the day.
select pg_temp.msg((select other from t), 1, '9d300000-0000-4000-8000-000000000003', noon - interval '1 day') from d;
select pg_temp.msg((select other from t), 2, '9d200000-0000-4000-8000-000000000002', noon - interval '1 day') from d;
select pg_temp.msg((select other from t), 3, '9d200000-0000-4000-8000-000000000002', noon) from d;
-- Ali ran on both days (active runners keep their own distinct total).
insert into public.activities (id, user_id, started_at, ended_at, status, distance_m, elapsed_ms)
  select gen_random_uuid(), '9d100000-0000-4000-8000-000000000001', s, s + interval '30 minutes', 'processed', 5000, 1800000
    from d, (values (0), (1)) v(k), lateral (select d.noon - make_interval(days => k) as s) x;
-- Ali lately: two messages in the last hours, his choices, and Cara blocks him.
select pg_temp.msg((select grp from t), 102, '9d100000-0000-4000-8000-000000000001', now() - interval '1 hour');
select pg_temp.msg((select grp from t), 103, '9d100000-0000-4000-8000-000000000001', now() - interval '2 hours');
update public.user_settings set messages_from = 'followers', chat_read_receipts = false where user_id = '9d100000-0000-4000-8000-000000000001';
insert into public.blocks (blocker_id, blocked_id) values ('9d300000-0000-4000-8000-000000000003', '9d100000-0000-4000-8000-000000000001');

-- The runner page ---------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('9c200000-0000-4000-8000-000000000002');
update t set ov = public.ops_user_overview('9d100000-0000-4000-8000-000000000001');
select is((select string_agg(k, ',' order by k) from jsonb_object_keys((select ov from t) -> 'chat') k),
          'blocked_by,dms,enabled,groups,media_30d,media_enabled,messages_24h,messages_7d,messages_from,messages_removed,messages_reported,read_receipts,typing,voice_enabled',
          'the runner page gets the chat switches, the runner''s choices and counts, nothing else');
select is((select ov -> 'chat' ->> 'messages_from' from t), 'followers', 'who may start a DM with them');
select is((select (ov -> 'chat' ->> 'read_receipts') || ',' || (ov -> 'chat' ->> 'typing') from t), 'false,true', 'their read-receipt and typing choices');
select is((select (ov -> 'chat' ->> 'dms')::int from t), 1, 'a DM counts once it has a message, not when it was only opened');
select is((select (ov -> 'chat' ->> 'groups')::int from t), 1, 'group chats they are in');
select is((select (ov -> 'chat' ->> 'messages_24h') || ',' || (ov -> 'chat' ->> 'messages_7d') from t), '2,7', 'messages sent in the last day and the last week');
select is((select (ov -> 'chat' ->> 'media_30d')::int from t), 1, 'media sent in 30 days, without files the checks turned away');
select is((select (ov -> 'chat' ->> 'messages_reported') || ',' || (ov -> 'chat' ->> 'messages_removed') from t), '1,1', 'their messages reported and removed by moderators');
select is((select (ov -> 'chat' ->> 'blocked_by')::int from t), 1, 'how many runners block them');
select ok(not (select ov::text like '%Secret plan%' from t), 'no message text anywhere on the runner page');
select ok(not (select ov::text ~ '9d200000-0000-4000-8000-000000000002|9d300000-0000-4000-8000-000000000003|Bea|Cara|bo_chat_bea|bo_chat_cara' from t),
          'and nobody they write to or who blocks them');
select pg_temp.as_user('9c300000-0000-4000-8000-000000000003');
select throws_ok($$select public.ops_user_overview('9d100000-0000-4000-8000-000000000001')$$, '42501', null, 'staff without runner lookup do not see it');
reset role;

-- A support conversation --------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('9d100000-0000-4000-8000-000000000001');
update t set ticket = public.support_create('bug', 'Photos stay grey', 'I can''t send photos in the chat', '{}', '2.0.0', 'android', 'Pixel 9');
reset role;
update public.app_config set value = 'false'::jsonb where key = 'chat_media_enabled';
set local role authenticated;
select pg_temp.as_user('9c100000-0000-4000-8000-000000000001');
update t set tk = public.ops_support_ticket((select ticket from t));
select is((select string_agg(k, ',' order by k) from jsonb_object_keys((select tk from t) -> 'runner' -> 'chat') k),
          'enabled,media_enabled,messages_from,read_receipts,typing,voice_enabled', 'a support conversation shows whether chat works for them, without counts');
select is((select tk -> 'runner' -> 'chat' ->> 'media_enabled' from t), 'false', 'including that photos and videos are switched off for everyone');
select is((select tk -> 'runner' -> 'chat' ->> 'enabled' from t), 'true', 'while chat itself is on');
reset role;
update public.app_config set value = 'true'::jsonb where key = 'chat_media_enabled';

select ok(not has_function_privilege('authenticated', 'internal.chat_status(uuid)', 'execute')
          and not has_function_privilege('authenticated', 'internal.chat_activity(uuid)', 'execute')
          and not has_function_privilege('authenticated', 'internal.period_distinct(text, date, date)', 'execute'), 'runners cannot call the helpers');
select ok(has_function_privilege('authenticated', 'public.ops_user_overview(uuid)', 'execute') and has_function_privilege('authenticated', 'public.ops_support_ticket(uuid)', 'execute')
          and not has_function_privilege('anon', 'public.ops_user_overview(uuid)', 'execute') and not has_function_privilege('anon', 'public.ops_support_ticket(uuid)', 'execute'),
          'the recreated staff functions keep their grants');

-- Daily metrics on fixed data ---------------------------------------------------------------------------
select internal.refresh_metrics(day - 1, day) from d;
create function pg_temp.metric(p text, p_back integer default 0) returns double precision language sql as $$
  select coalesce((select value from internal.metrics_daily m join d on m.day = d.day - p_back where m.metric = p), 0);
$$;
select is(pg_temp.metric('chat_messages'), 8::float, 'messages sent that day, the removed one included and the group''s note left out');
select is(pg_temp.metric('chat_senders'), 2::float, 'runners who sent a message');
select is(pg_temp.metric('chat_group_messages'), 2::float, 'messages in group chats');
select is(pg_temp.metric('chat_dms_started'), 1::float, 'DMs started by their first message, not one only opened or started the day before');
select is(pg_temp.metric('chat_photos'), 2::float, 'photos sent');
select is(pg_temp.metric('chat_videos'), 0::float, 'no videos: the only one was turned away');
select is(pg_temp.metric('chat_voice_notes'), 1::float, 'voice notes sent');
select is(pg_temp.metric('chat_media_mb'), 2.5::float, 'megabytes of media sent, without the refused video');
select is(pg_temp.metric('chat_media_rejected'), 1::float, 'media the checks turned away');
select is(pg_temp.metric('chat_reactions'), 2::float, 'reactions');
select is(pg_temp.metric('chat_messages_reported'), 1::float, 'messages reported');
select is(pg_temp.metric('chat_messages_removed'), 1::float, 'messages removed by moderators');
select is(pg_temp.metric('chat_dms_started', 1) || ',' || pg_temp.metric('chat_senders', 1), '1,2', 'the day before: Bea and Cara''s DM started, and both wrote');

set local role authenticated;
select pg_temp.as_user('9c400000-0000-4000-8000-000000000004');
select is((public.ops_metrics((select day - 1 from d), (select day from d)) -> 'totals' ->> 'chat_senders')::int, 3,
          'over a range each runner who sent a message counts once (3, not 2 + 2)');
select is((public.ops_metrics((select day - 1 from d), (select day from d)) -> 'totals' ->> 'chat_messages')::float, 10::float, 'messages are added up');
select is((public.ops_metrics((select day - 1 from d), (select day from d)) -> 'totals' ->> 'active_runners')::int, 1,
          'active runners keep their own distinct total (Ali ran on both days)');
select is((select count(*)::int from jsonb_array_elements(public.ops_metrics((select day - 1 from d), (select day from d)) -> 'catalog') e
            where e ->> 'group' = 'Chat' and char_length(e ->> 'description') > 10), 12, 'the console gets the twelve Chat metrics, each described');
select is((select count(*)::int from jsonb_object_keys(public.ops_metrics((select day - 1 from d), (select day from d)) -> 'series') k where k like 'chat\_%'), 12,
          'with a daily series for each');
reset role;

-- What the SQL editor cannot read -----------------------------------------------------------------------
select is((select coalesce(string_agg(tbl, ', '), '') from unnest(array['public.conversations', 'public.conversation_prefs', 'public.chat_messages',
            'public.chat_attachments', 'public.chat_reactions', 'internal.chat_message_edits', 'internal.chat_held_media', 'public.blocks', 'public.user_mutes']) tbl
            where has_table_privilege('loopfield_sql_reader', tbl, 'select')), '', 'the SQL editor role cannot read chats, messages, media, reactions or blocks');
set local role authenticated;
select pg_temp.as_user('9c400000-0000-4000-8000-000000000004');
select is((select coalesce(string_agg(tbl, ', '), '') from unnest(array['public.conversations', 'public.conversation_prefs', 'public.chat_messages',
            'public.chat_attachments', 'public.chat_reactions', 'internal.chat_message_edits', 'internal.chat_held_media', 'public.blocks', 'public.user_mutes']) tbl
            where coalesce(public.ops_sql_run('select count(*) from ' || tbl) ->> 'error', '') !~ '^permission denied'), '',
          'and a query in the SQL editor is refused for each of them');
reset role;
select is((select count(*)::int from information_schema.view_table_usage where view_schema = 'ops_sql'
            and table_name in ('conversations', 'conversation_prefs', 'chat_messages', 'chat_attachments', 'chat_reactions', 'chat_message_edits', 'chat_held_media', 'blocks', 'user_mutes')), 0,
          'no curated view is built on them');
select is((select count(*)::int from information_schema.columns where table_schema = 'ops_sql' and table_name = 'notifications'
            and column_name in ('actor_id', 'object_id', 'data', 'dedupe_key')), 0, 'chat notifications in the SQL editor never say who wrote or in which chat');

select ok(to_regclass('internal.chat_held_media_case_idx') is not null and to_regclass('public.chat_messages_created_brin') is not null,
          'held media is indexed by its case, and messages by when they were sent');

select * from finish();
rollback;
