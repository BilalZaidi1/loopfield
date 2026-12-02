-- In-house chat: who may open, read and send; idempotent sends, replies, threads, mentions, reactions,
-- edits, deletes, read state and receipts, sync by version, notifications, realtime topics and signals,
-- media reservations and storage access, switches, blocks, reports and moderation, account erasure and
-- closing a group.
begin;
select plan(93);

insert into auth.users (id, email) values
  ('c1000000-0000-4000-8000-000000000001', 'ali@example.test'),
  ('c2000000-0000-4000-8000-000000000002', 'bea@example.test'),
  ('c3000000-0000-4000-8000-000000000003', 'stranger@example.test'),
  ('c4000000-0000-4000-8000-000000000004', 'dina@example.test'),
  ('c5000000-0000-4000-8000-000000000005', 'mod@example.test');
update public.profiles set handle = 'ali_c', display_name = 'Ali' where id = 'c1000000-0000-4000-8000-000000000001';
update public.profiles set handle = 'bea_c', display_name = 'Bea' where id = 'c2000000-0000-4000-8000-000000000002';
update public.profiles set handle = 'stranger_c', display_name = 'Sam' where id = 'c3000000-0000-4000-8000-000000000003';
update public.profiles set handle = 'dina_c', display_name = 'Dina' where id = 'c4000000-0000-4000-8000-000000000004';
insert into public.staff_roles (user_id, role) values ('c5000000-0000-4000-8000-000000000005', 'moderator');

create function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
$$;
create temp table t (dm uuid, club uuid, grp uuid, m1 uuid, m2 uuid, m3 uuid, root uuid, att uuid, att_path text, voice uuid, voice_path text, v1 bigint, gm uuid);
grant select, insert, update on t to authenticated;
insert into t default values;

-- ---------------------------------------------------------------------------------------------
-- Tables are closed to clients; everything goes through RPCs.
-- ---------------------------------------------------------------------------------------------
set local role authenticated; select pg_temp.as_user('c1000000-0000-4000-8000-000000000001');
select throws_ok($$select count(*) from public.chat_messages$$, '42501', null, 'clients cannot read chat messages directly');
select throws_ok($$insert into public.chat_reactions (message_id, user_id, emoji) values (gen_random_uuid(), auth.uid(), '👍')$$, '42501', null, 'clients cannot write reactions directly');
select throws_ok($$update public.conversation_prefs set last_read_seq = 99$$, '42501', null, 'read state changes only through chat_mark_read');

-- No DM without the recipient's rule (default: mutual followers).
select throws_ok($$select public.chat_open_dm('c2000000-0000-4000-8000-000000000002')$$, '42501', 'not_allowed', 'no DM before following each other');
-- Ali and Bea follow each other.
select public.follow('c2000000-0000-4000-8000-000000000002');
reset role;
set local role authenticated; select pg_temp.as_user('c2000000-0000-4000-8000-000000000002');
select public.respond_follow_request('c1000000-0000-4000-8000-000000000001', true);
select public.follow('c1000000-0000-4000-8000-000000000001');
reset role;
set local role authenticated; select pg_temp.as_user('c1000000-0000-4000-8000-000000000001');
select public.respond_follow_request('c2000000-0000-4000-8000-000000000002', true);
update t set dm = public.chat_open_dm('c2000000-0000-4000-8000-000000000002');
select is(public.chat_open_dm('c2000000-0000-4000-8000-000000000002'), (select dm from t), 'opening the DM again returns the same conversation');
select ok((select dm from t) is not null, 'mutual followers can start a DM');

-- Send, idempotent per client id.
update t set m1 = (public.chat_send((select dm from t), 'aaaaaaaa-0000-4000-8000-000000000001', '  Morning loop at 6?  ') ->> 'id')::uuid;
select is((public.chat_send((select dm from t), 'aaaaaaaa-0000-4000-8000-000000000001', 'Morning loop at 6?') ->> 'id')::uuid, (select m1 from t), 'a retried send returns the same message');
reset role;
select is((select count(*)::int from public.chat_messages where conversation_id = (select dm from t)), 1, 'the retry did not create a second message');
select is((select body from public.chat_messages where id = (select m1 from t)), 'Morning loop at 6?', 'text is trimmed');
select is((select last_seq from public.conversations where id = (select dm from t)), 1::bigint, 'sequence moved on once');

-- Notification and push for Bea, with no delay and no message text.
select is((select kind from public.notifications where user_id = 'c2000000-0000-4000-8000-000000000002' and category = 'message'), 'message', 'Bea has a message notification');
select ok(exists (select 1 from internal.jobs where kind = 'push_pending' and payload ->> 'user_id' = 'c2000000-0000-4000-8000-000000000002' and run_at <= now()), 'her push is queued to go now');
select ok(not exists (select 1 from public.notifications where category = 'message' and data::text like '%Morning%'), 'notification data holds no message text');
-- Realtime: content-free signals to the chat and to both chat lists.
select ok(exists (select 1 from realtime.messages where topic = 'chat:' || (select dm from t)::text and event = 'change' and payload ? 'v' and not payload::text like '%Morning%'), 'the chat topic gets a change signal without content');
select ok(exists (select 1 from realtime.messages where topic = 'inbox:c2000000-0000-4000-8000-000000000002' and event = 'inbox'), 'Bea''s chat list is told');
-- Her follow notifications are read, so the bell would show only chat if it counted it.
update public.notifications set read_at = now() where user_id = 'c2000000-0000-4000-8000-000000000002' and category <> 'message';

-- Bea's view: chat list, unread, badge; a stranger sees nothing.
set local role authenticated; select pg_temp.as_user('c2000000-0000-4000-8000-000000000002');
select is((public.chat_inbox() -> 0 ->> 'unread')::int, 1, 'Bea has one unread message');
select is((public.chat_inbox() -> 0 -> 'other' ->> 'name'), 'Ali', 'the chat is titled with the other runner');
select is((public.badge_counts() ->> 'messages')::int, 1, 'the badge counts one chat with unread messages');
select is((public.badge_counts() ->> 'notifications')::int, 0, 'the bell leaves chat out');
select is(jsonb_array_length(public.chat_messages((select dm from t)) -> 'messages'), 1, 'Bea can read the DM');
select is((public.chat_messages((select dm from t)) -> 'people' -> 'c1000000-0000-4000-8000-000000000001' ->> 'name'), 'Ali', 'pages carry the people they mention');
select is(public.chat_mark_read((select dm from t), 1), 1::bigint, 'Bea reads up to the message');
select is((public.chat_inbox() -> 0 ->> 'unread')::int, 0, 'nothing unread after reading');
select is((public.badge_counts() ->> 'messages')::int, 0, 'badge cleared');
select is(public.chat_mark_read((select dm from t), 0), 1::bigint, 'the read position never moves back');
reset role;
select ok((select read_at from public.notifications where user_id = 'c2000000-0000-4000-8000-000000000002' and category = 'message') is not null, 'reading the chat marks its notification read');
select ok(exists (select 1 from realtime.messages where topic = 'chat:' || (select dm from t)::text and event = 'read' and payload ->> 's' = '1'), 'read receipts are signalled');

set local role authenticated; select pg_temp.as_user('c3000000-0000-4000-8000-000000000003');
select throws_ok($$select public.chat_messages((select dm from t))$$, '42501', null, 'a stranger cannot read the DM');
select throws_ok($$select public.chat_send((select dm from t), gen_random_uuid(), 'hi')$$, '42501', 'forbidden', 'a stranger cannot send to it');
select is(jsonb_array_length(public.chat_inbox()), 0, 'a stranger''s chat list is empty');
reset role;

-- Replies, burst notifications, reactions, edits.
set local role authenticated; select pg_temp.as_user('c2000000-0000-4000-8000-000000000002');
update t set m2 = (public.chat_send((select dm from t), gen_random_uuid(), 'Yes!', (select m1 from t)) ->> 'id')::uuid;
select is((public.chat_sync((select dm from t), 0) -> 'messages' -> 1 -> 'reply_to' ->> 'body'), 'Morning loop at 6?', 'a reply quotes the message it answers');
update t set m3 = (public.chat_send((select dm from t), gen_random_uuid(), 'Bring water') ->> 'id')::uuid;
reset role;
select is((select (data ->> 'count')::int from public.notifications where user_id = 'c1000000-0000-4000-8000-000000000001' and category = 'message'), 2, 'messages while unread fold into one notification');

set local role authenticated; select pg_temp.as_user('c1000000-0000-4000-8000-000000000001');
update t set v1 = (public.chat_conversation((select dm from t)) ->> 'version')::bigint;
select is((public.chat_react((select m2 from t), '👍') -> 'reactions' -> 0 ->> 'mine')::boolean, true, 'Ali reacts');
select throws_ok($$select public.chat_react((select m2 from t), 'ok')$$, '22023', 'invalid_reaction', 'text is not a reaction');
select is((public.chat_react((select m2 from t), '🔥') -> 'reactions' -> 0 ->> 'emoji'), '🔥', 'another emoji replaces the first');
select is(jsonb_array_length(public.chat_react((select m2 from t), null) -> 'reactions'), 0, 'a null clears the reaction');
select ok(jsonb_array_length(public.chat_sync((select dm from t), (select v1 from t)) -> 'messages') = 1, 'sync after a version returns only what changed');
select throws_ok($$select public.chat_edit((select m2 from t), 'Hacked')$$, '42501', 'forbidden', 'nobody edits someone else''s message');
select ok((public.chat_edit((select m1 from t), 'Morning loop at 6:30?') ->> 'edited_at') is not null, 'own message edited');
reset role;
update public.app_config set value = '0'::jsonb where key = 'chat_edit_window_minutes';
set local role authenticated; select pg_temp.as_user('c1000000-0000-4000-8000-000000000001');
select throws_ok($$select public.chat_edit((select m1 from t), 'again')$$, '22023', 'edit_window_closed', 'editing follows the window');
reset role;
update public.app_config set value = '15'::jsonb where key = 'chat_edit_window_minutes';
select is((select count(*)::int from internal.chat_message_edits where message_id = (select m1 from t)), 1, 'the earlier text is kept for moderators');

-- Read receipts are reciprocal and private by choice.
set local role authenticated; select pg_temp.as_user('c1000000-0000-4000-8000-000000000001');
select is((public.chat_conversation((select dm from t)) -> 'reads' -> 0 ->> 'user_id'), 'c2000000-0000-4000-8000-000000000002', 'Ali sees how far Bea has read');
update public.user_settings set chat_read_receipts = false where user_id = auth.uid();
select is(jsonb_array_length(public.chat_conversation((select dm from t)) -> 'reads'), 0, 'without sharing his own, Ali sees nobody''s');
update public.user_settings set chat_read_receipts = true where user_id = auth.uid();

-- Delete for everyone.
select is((public.chat_delete((select m1 from t)) ->> 'deleted')::boolean, true, 'Ali deletes his message');
reset role;
set local role authenticated; select pg_temp.as_user('c2000000-0000-4000-8000-000000000002');
select is((select m -> 'body' from jsonb_array_elements(public.chat_sync((select dm from t), 0) -> 'messages') m where m ->> 'id' = (select m1 from t)::text), 'null'::jsonb, 'Bea sees it emptied');
select is((public.chat_search((select dm from t), 'water') -> 'messages' -> 0 ->> 'id')::uuid, (select m3 from t), 'search finds text in the chat');
reset role;

-- ---------------------------------------------------------------------------------------------
-- Media
-- ---------------------------------------------------------------------------------------------
set local role authenticated; select pg_temp.as_user('c1000000-0000-4000-8000-000000000001');
update t set att = (x ->> 'id')::uuid, att_path = x ->> 'path' from (select public.chat_prepare_upload((select dm from t), 'image', 'image/jpeg', 120000, null, 1200, 900) as x) s;
select ok((select att_path from t) like (select dm from t)::text || '/%.jpg', 'a photo is reserved under the chat');
select lives_ok($$insert into storage.objects (bucket_id, name, owner, metadata) values ('chat-media', (select att_path from t), auth.uid(), '{"size": 120000}')$$, 'Ali uploads to his reservation');
select throws_ok($$insert into storage.objects (bucket_id, name, owner, metadata) values ('chat-media', (select dm from t)::text || '/elsewhere.jpg', auth.uid(), '{"size": 5}')$$, '42501', null, 'uploads anywhere else are refused');
select throws_ok($$select public.chat_send((select dm from t), gen_random_uuid(), null, null, null, array[gen_random_uuid()])$$, 'P0002', 'attachment_not_found', 'sending needs your own reservation');
select is((public.chat_send((select dm from t), gen_random_uuid(), 'Route', null, null, array[(select att from t)]) -> 'attachments' -> 0 ->> 'status'), 'processing', 'a sent photo is checked before others see it');
reset role;
select ok(exists (select 1 from internal.jobs where kind = 'process_chat_media'), 'the photo check is queued');
set local role authenticated; select pg_temp.as_user('c2000000-0000-4000-8000-000000000002');
select is((select count(*)::int from storage.objects where name = (select att_path from t)), 0, 'Bea cannot fetch the photo before the check');
reset role;
update public.chat_attachments set status = 'ready' where id = (select att from t);
set local role authenticated; select pg_temp.as_user('c2000000-0000-4000-8000-000000000002');
select is((select count(*)::int from storage.objects where name = (select att_path from t)), 1, 'Bea can fetch it once it is ready');
reset role;
set local role authenticated; select pg_temp.as_user('c3000000-0000-4000-8000-000000000003');
select is((select count(*)::int from storage.objects where name = (select att_path from t)), 0, 'a stranger cannot fetch it');
reset role;

set local role authenticated; select pg_temp.as_user('c1000000-0000-4000-8000-000000000001');
select throws_ok($$select public.chat_prepare_upload((select dm from t), 'video', 'video/mp4', 1000, 600000)$$, '22023', 'too_long', 'videos follow the length limit');
select throws_ok($$select public.chat_prepare_upload((select dm from t), 'image', 'image/gif', 1000)$$, '22023', 'unsupported_media', 'only the agreed formats');
update t set voice = (x ->> 'id')::uuid, voice_path = x ->> 'path' from (select public.chat_prepare_upload((select dm from t), 'voice', 'audio/mp4', 32000, 4200, null, null, array[10, 40, 80]::smallint[]) as x) s;
insert into storage.objects (bucket_id, name, owner, metadata) values ('chat-media', (select voice_path from t), auth.uid(), '{"size": 32000}');
select throws_ok($$select public.chat_send((select dm from t), gen_random_uuid(), 'with text', null, null, array[(select voice from t)])$$, '22023', 'voice_alone', 'a voice note goes on its own');
select is((public.chat_send((select dm from t), gen_random_uuid(), null, null, null, array[(select voice from t)]) -> 'attachments' -> 0 ->> 'status'), 'ready', 'a voice note is ready at once');
reset role;
update public.app_config set value = 'false'::jsonb where key = 'chat_voice_enabled';
set local role authenticated; select pg_temp.as_user('c1000000-0000-4000-8000-000000000001');
select throws_ok($$select public.chat_prepare_upload((select dm from t), 'voice', 'audio/mp4', 32000, 4200)$$, '55000', 'feature_paused', 'voice notes follow their switch');
reset role;
update public.app_config set value = 'true'::jsonb where key = 'chat_voice_enabled';

-- ---------------------------------------------------------------------------------------------
-- Realtime topic authorization
-- ---------------------------------------------------------------------------------------------
select set_config('realtime.topic', 'chat:' || (select dm from t)::text, true);
set local role authenticated; select pg_temp.as_user('c2000000-0000-4000-8000-000000000002');
select ok((select count(*) from realtime.messages where topic = realtime.topic()) > 0, 'a member can receive the chat''s signals');
select lives_ok($$insert into realtime.messages (topic, extension, event, payload, private) values (realtime.topic(), 'broadcast', 'typing', '{"t": true}', true)$$, 'a member can send typing');
reset role;
set local role authenticated; select pg_temp.as_user('c3000000-0000-4000-8000-000000000003');
select is((select count(*)::int from realtime.messages where topic = realtime.topic()), 0, 'a stranger receives nothing');
select throws_ok($$insert into realtime.messages (topic, extension, event, payload, private) values (realtime.topic(), 'broadcast', 'typing', '{}', true)$$, '42501', null, 'a stranger cannot broadcast');
select set_config('realtime.topic', 'inbox:c2000000-0000-4000-8000-000000000002', true);
select is((select count(*)::int from realtime.messages where topic = realtime.topic()), 0, 'nobody else reads Bea''s chat-list topic');
reset role;

-- ---------------------------------------------------------------------------------------------
-- Switch, block
-- ---------------------------------------------------------------------------------------------
update public.app_config set value = 'false'::jsonb where key = 'messaging_enabled';
set local role authenticated; select pg_temp.as_user('c2000000-0000-4000-8000-000000000002');
select throws_ok($$select public.chat_send((select dm from t), gen_random_uuid(), 'hello')$$, '55000', 'messaging_suspended', 'the chat switch pauses sending');
select lives_ok($$select public.chat_messages((select dm from t))$$, 'chats stay readable while paused');
reset role;
update public.app_config set value = 'true'::jsonb where key = 'messaging_enabled';

set local role authenticated; select pg_temp.as_user('c2000000-0000-4000-8000-000000000002');
select public.block_user('c1000000-0000-4000-8000-000000000001');
reset role;
select is((select frozen from public.conversations where id = (select dm from t)), true, 'blocking closes the DM at once');
set local role authenticated; select pg_temp.as_user('c1000000-0000-4000-8000-000000000001');
select throws_ok($$select public.chat_send((select dm from t), gen_random_uuid(), 'hello?')$$, '42501', 'blocked', 'no messages across a block');
select is(public.chat_conversation((select dm from t)) ->> 'send_block', 'blocked', 'the chat says why');
reset role;
set local role authenticated; select pg_temp.as_user('c2000000-0000-4000-8000-000000000002');
select public.unblock_user('c1000000-0000-4000-8000-000000000001');
reset role;
select is((select frozen from public.conversations where id = (select dm from t)), false, 'unblocking reopens it');

-- ---------------------------------------------------------------------------------------------
-- Groups: notes, mentions, threads, membership
-- ---------------------------------------------------------------------------------------------
set local role authenticated; select pg_temp.as_user('c1000000-0000-4000-8000-000000000001');
update t set club = public.create_club('group', 'Dawn Crew', 'private', 'invite_only');
update t set grp = public.chat_open_group((select club from t));
select is((public.chat_messages((select grp from t)) -> 'messages' -> 0 -> 'system' ->> 'event'), 'created', 'a new group''s chat starts with a note');
select public.invite_to_club((select club from t), 'c4000000-0000-4000-8000-000000000004');
reset role;
set local role authenticated; select pg_temp.as_user('c4000000-0000-4000-8000-000000000004');
select throws_ok($$select public.chat_messages((select grp from t))$$, '42501', null, 'an invitation is not membership');
select public.respond_club_invite((select club from t), true);
select ok(exists (select 1 from jsonb_array_elements(public.chat_messages((select grp from t)) -> 'messages') m where m -> 'system' ->> 'event' = 'joined'), 'joining posts a note');
update t set root = (public.chat_send((select grp from t), gen_random_uuid(), 'Who is in for Saturday?') ->> 'id')::uuid;
reset role;

set local role authenticated; select pg_temp.as_user('c1000000-0000-4000-8000-000000000001');
select is((public.chat_send((select grp from t), gen_random_uuid(), '@dina_c and @stranger_c', null, null, '{}',
           array['c4000000-0000-4000-8000-000000000004', 'c3000000-0000-4000-8000-000000000003']::uuid[]) -> 'mentions'), '["c4000000-0000-4000-8000-000000000004"]'::jsonb,
          'mentions keep group members only');
select lives_ok($$select public.chat_send((select grp from t), gen_random_uuid(), 'Me!', null, (select root from t))$$, 'Ali replies in the thread');
select is((public.chat_thread((select root from t)) -> 'messages' -> 0 ->> 'reply_count')::int, 1, 'the thread counts its replies');
select is(jsonb_array_length(public.chat_messages((select grp from t)) -> 'messages'), 4, 'thread replies stay out of the main timeline');
reset role;
select is((select kind from public.notifications where user_id = 'c4000000-0000-4000-8000-000000000004' and category = 'message'), 'chat_mention', 'a mention outranks the other messages in Dina''s notification');

set local role authenticated; select pg_temp.as_user('c4000000-0000-4000-8000-000000000004');
select is((public.chat_read_by((select root from t)) -> 0 ->> 'name'), 'Ali', 'Dina sees that Ali, who answered, has read her message');
reset role;
update public.user_settings set chat_read_receipts = false where user_id = 'c1000000-0000-4000-8000-000000000001';
set local role authenticated; select pg_temp.as_user('c4000000-0000-4000-8000-000000000004');
select is(jsonb_array_length(public.chat_read_by((select root from t))), 0, 'runners who keep read receipts off are left out');
reset role;
update public.user_settings set chat_read_receipts = true where user_id = 'c1000000-0000-4000-8000-000000000001';
set local role authenticated; select pg_temp.as_user('c4000000-0000-4000-8000-000000000004');
select public.leave_club((select club from t));
select throws_ok($$select public.chat_messages((select grp from t))$$, '42501', null, 'leaving the group ends access to its chat');
reset role;

-- ---------------------------------------------------------------------------------------------
-- Reports and moderation
-- ---------------------------------------------------------------------------------------------
update t set gm = (select id from public.chat_messages where conversation_id = (select dm from t) and sender_id = 'c2000000-0000-4000-8000-000000000002' order by seq limit 1);
set local role authenticated; select pg_temp.as_user('c1000000-0000-4000-8000-000000000001');
select throws_ok($$select public.chat_report((select m1 from t), 'spam')$$, '22023', null, 'own messages cannot be reported');
select ok(public.chat_report((select gm from t), 'harassment', 'not nice') is not null, 'Ali reports Bea''s message');
reset role;
select ok((select evidence -> 'reported' ->> 'body' from internal.moderation_evidence e join public.moderation_cases c on c.id = e.case_id
            where c.object_type = 'message' and c.object_id = (select gm from t)::text) = 'Yes!', 'the report keeps the reported text as evidence');
set local role authenticated; select pg_temp.as_user('c5000000-0000-4000-8000-000000000005');
select lives_ok($$select public.ops_moderate((select id from public.moderation_cases where object_type = 'message' and object_id = (select gm from t)::text), 'remove_content', 'harassment')$$,
                'a moderator removes the message');
reset role;
select is((select deleted_by from public.chat_messages where id = (select gm from t)), 'moderator', 'removed messages are emptied for everyone');

-- ---------------------------------------------------------------------------------------------
-- Lifecycle
-- ---------------------------------------------------------------------------------------------
select ok(cardinality(internal.chat_erase_user('c1000000-0000-4000-8000-000000000001')) >= 2, 'erasing an account returns its media files');
select is((select count(*)::int from public.conversations where id = (select dm from t)), 0, 'its DMs go entirely');
select is((select count(*)::int from public.chat_messages where conversation_id = (select grp from t) and sender_id = 'c1000000-0000-4000-8000-000000000001'), 0, 'its group messages lose their author');
select ok((select bool_and(body is null and deleted_at is not null) from public.chat_messages where conversation_id = (select grp from t) and kind = 'user' and sender_id is null), 'and their text');
select ok(internal.chat_close_group((select club from t)) is not null, 'closing a group returns its media files');
select is((select count(*)::int from public.conversations where club_id = (select club from t)), 0, 'and deletes its chat');

select * from finish();
rollback;
