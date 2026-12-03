-- Chat list actions: a DM is listed only once it has a message; archiving moves a chat to Archived and keeps it
-- there; deleting a DM (or clearing a group) hides everything so far for that runner only, wherever they
-- read it, until new messages arrive.
begin;
select plan(33);

insert into auth.users (id, email) values
  ('d1000000-0000-4000-8000-000000000001', 'ali@list.test'),
  ('d2000000-0000-4000-8000-000000000002', 'bea@list.test'),
  ('d3000000-0000-4000-8000-000000000003', 'cara@list.test');
update public.profiles set handle = 'ali_list', display_name = 'Ali' where id = 'd1000000-0000-4000-8000-000000000001';
update public.profiles set handle = 'bea_list', display_name = 'Bea' where id = 'd2000000-0000-4000-8000-000000000002';
update public.profiles set handle = 'cara_list', display_name = 'Cara' where id = 'd3000000-0000-4000-8000-000000000003';
-- Ali follows and is followed by both.
insert into public.follows (follower_id, followee_id, state, accepted_at) values
  ('d1000000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000000002', 'accepted', now()),
  ('d2000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001', 'accepted', now()),
  ('d1000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000003', 'accepted', now()),
  ('d3000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000001', 'accepted', now());

create function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
$$;
create function pg_temp.send(p_conv uuid, p_body text, p_thread uuid default null) returns uuid language sql as $$
  select (public.chat_send(p_conv, gen_random_uuid(), p_body, null, p_thread) ->> 'id')::uuid;
$$;
create function pg_temp.ids(p_page jsonb) returns text language sql as $$
  select coalesce(string_agg(m ->> 'body', ' | ' order by (m ->> 'seq')::bigint), '') from jsonb_array_elements(p_page -> 'messages') m;
$$;
create temp table t (dm uuid, quiet uuid, club uuid, grp uuid, m1 uuid);
grant select, update on t to authenticated;
insert into t default values;

-- A DM is listed once it has a message ------------------------------------------------------------------
set local role authenticated; select pg_temp.as_user('d1000000-0000-4000-8000-000000000001');
update t set dm = public.chat_open_dm('d2000000-0000-4000-8000-000000000002'), quiet = public.chat_open_dm('d3000000-0000-4000-8000-000000000003');
select is(jsonb_array_length(public.chat_inbox()), 0, 'DMs that were only opened are not listed, so nobody''s name shows for an empty chat');
update t set m1 = pg_temp.send((select dm from t), 'Morning loop at 6?');
select pg_temp.send((select dm from t), 'Bring water');
select is((select string_agg(x ->> 'id', ',') from jsonb_array_elements(public.chat_inbox()) x), (select dm::text from t), 'the DM is listed once it has a message; the empty one still is not');
select is((public.chat_inbox() -> 0 ->> 'archived')::boolean, false, 'a chat is not archived to begin with');
reset role;

-- Archive ----------------------------------------------------------------------------------------------
set local role authenticated; select pg_temp.as_user('d1000000-0000-4000-8000-000000000001');
select public.chat_set_archived((select dm from t), true);
select is((public.chat_inbox() -> 0 ->> 'archived')::boolean, true, 'archiving marks the chat archived');
select is((public.chat_conversation((select dm from t)) ->> 'archived')::boolean, true, 'and the chat''s header says so');
reset role;
select ok(exists (select 1 from realtime.messages where topic = 'inbox:d1000000-0000-4000-8000-000000000001' and event = 'inbox'), 'Ali''s other phones are told his list changed');
set local role authenticated; select pg_temp.as_user('d2000000-0000-4000-8000-000000000002');
select pg_temp.send((select dm from t), 'See you there');
select pg_temp.send((select dm from t), 'Thread reply before', (select m1 from t));
select is((public.chat_inbox() -> 0 ->> 'archived')::boolean, false, 'archiving is Ali''s alone');
reset role;
set local role authenticated; select pg_temp.as_user('d1000000-0000-4000-8000-000000000001');
select is((public.chat_inbox() -> 0 ->> 'archived')::boolean, true, 'an archived chat stays archived when a message arrives');
select is((public.chat_inbox() -> 0 ->> 'unread')::int, 1, 'and still counts it as unread');
select public.chat_set_archived((select dm from t), false);
select is((public.chat_inbox() -> 0 ->> 'archived')::boolean, false, 'it can be moved back');
reset role;

-- Clear a group: still listed, empty for Ali only --------------------------------------------------------
set local role authenticated; select pg_temp.as_user('d1000000-0000-4000-8000-000000000001');
update t set club = public.create_club('group', 'Dawn List Crew', 'private', 'invite_only');
update t set grp = public.chat_open_group((select club from t));
select public.invite_to_club((select club from t), 'd2000000-0000-4000-8000-000000000002');
reset role;
set local role authenticated; select pg_temp.as_user('d2000000-0000-4000-8000-000000000002');
select public.respond_club_invite((select club from t), true);
select pg_temp.send((select grp from t), 'Saturday long run?');
reset role;
set local role authenticated; select pg_temp.as_user('d1000000-0000-4000-8000-000000000001');
select pg_temp.send((select grp from t), 'Count me in');
select public.chat_set_archived((select grp from t), true);
select is(public.chat_clear((select grp from t)), (select last_seq from public.conversations where id = (select grp from t)), 'clearing returns the point it cleared to');
select is((select x ->> 'last' from jsonb_array_elements(public.chat_inbox()) x where x ->> 'id' = (select grp::text from t)), null, 'a cleared group stays in the list, with no preview');
select is((select (x ->> 'unread')::int from jsonb_array_elements(public.chat_inbox()) x where x ->> 'id' = (select grp::text from t)), 0, 'and nothing unread');
select is((select (x ->> 'archived')::boolean from jsonb_array_elements(public.chat_inbox()) x where x ->> 'id' = (select grp::text from t)), true, 'clearing a group keeps it archived');
select is(jsonb_array_length(public.chat_messages((select grp from t)) -> 'messages'), 0, 'Ali''s copy of the group chat is empty');
reset role;
set local role authenticated; select pg_temp.as_user('d2000000-0000-4000-8000-000000000002');
select ok(pg_temp.ids(public.chat_messages((select grp from t))) like '%Saturday long run? | Count me in%', 'Bea still has every message');
reset role;

-- Delete a DM: gone from the list and the chat for Ali only, back with the next message ---------------------
set local role authenticated; select pg_temp.as_user('d1000000-0000-4000-8000-000000000001');
select public.chat_set_archived((select dm from t), true);
select public.chat_clear((select dm from t));
select ok(not exists (select 1 from jsonb_array_elements(public.chat_inbox()) x where x ->> 'id' = (select dm::text from t)), 'a deleted DM leaves the list');
select is(jsonb_array_length(public.chat_messages((select dm from t)) -> 'messages'), 0, 'reopening it shows no messages');
select is(jsonb_array_length(public.chat_search((select dm from t), 'Morning') -> 'messages'), 0, 'search finds nothing from before');
select is(jsonb_array_length(public.chat_sync((select dm from t), 0) -> 'messages'), 0, 'syncing from the start returns nothing from before');
select is((public.badge_counts() ->> 'messages')::int, 0, 'nothing unread is left in the badge');
reset role;
select is((select count(*)::int from public.notifications where user_id = 'd1000000-0000-4000-8000-000000000001' and object_id = (select dm::text from t) and read_at is null), 0,
          'its notifications are marked read');
select is((select archived from public.conversation_prefs where user_id = 'd1000000-0000-4000-8000-000000000001' and conversation_id = (select dm from t)), false,
          'a deleted DM leaves Archived, so it comes back to the list');
set local role authenticated; select pg_temp.as_user('d2000000-0000-4000-8000-000000000002');
select is(pg_temp.ids(public.chat_messages((select dm from t))), 'Morning loop at 6? | Bring water | See you there', 'Bea keeps the whole chat');
select pg_temp.send((select dm from t), 'Are you coming?');
select pg_temp.send((select dm from t), 'Thread reply after', (select m1 from t));
reset role;
set local role authenticated; select pg_temp.as_user('d1000000-0000-4000-8000-000000000001');
select is((select x -> 'last' ->> 'body' from jsonb_array_elements(public.chat_inbox()) x where x ->> 'id' = (select dm::text from t)), 'Are you coming?', 'the next message brings it back');
select is((select (x ->> 'unread')::int from jsonb_array_elements(public.chat_inbox()) x where x ->> 'id' = (select dm::text from t)), 1, 'with only the new message unread');
select is(pg_temp.ids(public.chat_messages((select dm from t))), 'Are you coming?', 'and only the new message in the chat');
select is(pg_temp.ids(public.chat_thread((select m1 from t))), 'Morning loop at 6? | Thread reply after', 'a thread keeps its first message as the heading, with only the new replies');
select is((public.chat_conversation((select dm from t)) ->> 'cleared_seq')::bigint, 4::bigint, 'the header gives the cleared point, for his other phones');
reset role;

-- Only for people in the chat, and only through the functions ------------------------------------------------
set local role authenticated; select pg_temp.as_user('d3000000-0000-4000-8000-000000000003');
select throws_ok($$select public.chat_clear((select dm from t))$$, '42501', null, 'someone outside a chat cannot clear it');
select throws_ok($$select public.chat_set_archived((select dm from t), true)$$, '42501', null, 'or archive it');
select throws_ok($$update public.conversation_prefs set cleared_seq = 0$$, '42501', null, 'the cleared point changes only through chat_clear');
reset role;
select ok(not has_function_privilege('anon', 'public.chat_clear(uuid)', 'execute') and not has_function_privilege('anon', 'public.chat_set_archived(uuid, boolean)', 'execute')
          and has_function_privilege('authenticated', 'public.chat_clear(uuid)', 'execute') and has_function_privilege('authenticated', 'public.chat_set_archived(uuid, boolean)', 'execute'),
          'signed-in runners can call both; visitors cannot');

select * from finish();
rollback;
