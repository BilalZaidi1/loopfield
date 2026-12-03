-- Stories: reserving and uploading, who sees what (followers, My list, pending follows, mutes, blocks,
-- suspension, expiry, deletion), views and viewers, replies as DMs or message requests, reports, holds and
-- moderation, switches and limits, the clean-ups, account erasure and the daily metrics.
begin;
select plan(103);

insert into auth.users (id, email) values
  ('f1000000-0000-4000-8000-000000000001', 'asha@example.test'),
  ('f2000000-0000-4000-8000-000000000002', 'ben@example.test'),
  ('f3000000-0000-4000-8000-000000000003', 'cal@example.test'),
  ('f4000000-0000-4000-8000-000000000004', 'dev@example.test'),
  ('f5000000-0000-4000-8000-000000000005', 'eve@example.test'),
  ('f6000000-0000-4000-8000-000000000006', 'lin@example.test'),
  ('f7000000-0000-4000-8000-000000000007', 'mod@example.test'),
  ('f8000000-0000-4000-8000-000000000008', 'fay@example.test'),
  ('f9000000-0000-4000-8000-000000000009', 'gil@example.test');
-- Asha's account is private, so follows need her approval.
update public.profiles set handle = 'asha_s', display_name = 'Asha', visibility = 'private' where id = 'f1000000-0000-4000-8000-000000000001';
update public.profiles set handle = 'ben_s', display_name = 'Ben' where id = 'f2000000-0000-4000-8000-000000000002';
update public.profiles set handle = 'cal_s', display_name = 'Cal' where id = 'f3000000-0000-4000-8000-000000000003';
update public.profiles set handle = 'dev_s', display_name = 'Dev' where id = 'f4000000-0000-4000-8000-000000000004';
update public.profiles set handle = 'eve_s', display_name = 'Eve' where id = 'f5000000-0000-4000-8000-000000000005';
update public.profiles set handle = 'lin_s', display_name = 'Lin' where id = 'f6000000-0000-4000-8000-000000000006';
update public.profiles set handle = 'fay_s', display_name = 'Fay', visibility = 'public' where id = 'f8000000-0000-4000-8000-000000000008';
update public.profiles set handle = 'gil_s', display_name = 'Gil' where id = 'f9000000-0000-4000-8000-000000000009';
insert into public.staff_roles (user_id, role) values ('f7000000-0000-4000-8000-000000000007', 'moderator');

create function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
$$;
-- A story posted, uploaded and checked (storage written directly: the upload policy is tested on its own).
create function pg_temp.post_story(p_user uuid, p_audience text) returns uuid language plpgsql as $$
declare
  r jsonb;
begin
  perform pg_temp.as_user(p_user);
  r := public.story_prepare_upload(p_audience, null, null, false, 1080, 1920);
  insert into storage.objects (bucket_id, name, owner, metadata) values ('story-media', r ->> 'path', p_user, '{"size": 200000}');
  perform public.story_publish((r ->> 'story_id')::uuid);
  perform internal.story_media_result((r ->> 'story_id')::uuid, true, 1080, 1920);
  return (r ->> 'story_id')::uuid;
end $$;
create temp table s (r1 jsonb, s1 uuid, path1 text, s2 uuid, s3 uuid, s4 uuid, r2 jsonb, conv uuid, conv2 uuid, rep uuid, kase uuid, r3 jsonb);
grant select, insert, update on s to authenticated;
insert into s default values;

-- Follows: Ben, Eve, Lin, Fay and Gil accepted; Cal still pending; Dev none. Asha and Fay follow each other.
set local role authenticated;
select pg_temp.as_user('f2000000-0000-4000-8000-000000000002'); select public.follow('f1000000-0000-4000-8000-000000000001');
select pg_temp.as_user('f3000000-0000-4000-8000-000000000003'); select public.follow('f1000000-0000-4000-8000-000000000001');
select pg_temp.as_user('f5000000-0000-4000-8000-000000000005'); select public.follow('f1000000-0000-4000-8000-000000000001');
select pg_temp.as_user('f6000000-0000-4000-8000-000000000006'); select public.follow('f1000000-0000-4000-8000-000000000001');
select pg_temp.as_user('f8000000-0000-4000-8000-000000000008'); select public.follow('f1000000-0000-4000-8000-000000000001');
select pg_temp.as_user('f9000000-0000-4000-8000-000000000009'); select public.follow('f1000000-0000-4000-8000-000000000001');
select pg_temp.as_user('f1000000-0000-4000-8000-000000000001');
select public.respond_follow_request(x, true) from unnest(array['f2000000-0000-4000-8000-000000000002', 'f5000000-0000-4000-8000-000000000005', 'f6000000-0000-4000-8000-000000000006',
                                                               'f8000000-0000-4000-8000-000000000008', 'f9000000-0000-4000-8000-000000000009']::uuid[]) x;
select public.follow('f8000000-0000-4000-8000-000000000008');
reset role;
select is((select string_agg(state, ',' order by follower_id) from public.follows where followee_id = 'f1000000-0000-4000-8000-000000000001'),
          'accepted,pending,accepted,accepted,accepted,accepted', 'the followers are set up');

-- ---------------------------------------------------------------------------------------------
-- Tables closed to clients
-- ---------------------------------------------------------------------------------------------
set local role authenticated; select pg_temp.as_user('f1000000-0000-4000-8000-000000000001');
select throws_ok($$select count(*) from public.stories$$, '42501', null, 'clients cannot read stories directly');
select throws_ok($$select count(*) from public.story_views$$, '42501', null, 'or who viewed them');
reset role;
set local role anon;
select throws_ok($$select * from public.stories_row()$$, '42501', null, 'signed-out callers cannot ask for stories');
reset role;

-- ---------------------------------------------------------------------------------------------
-- Reserve, upload, post
-- ---------------------------------------------------------------------------------------------
set local role authenticated; select pg_temp.as_user('f1000000-0000-4000-8000-000000000001');
select throws_ok($$select public.story_prepare_upload('everyone', p_width => 1080, p_height => 1920)$$, '22023', null, 'the audience is all followers or My list');
select throws_ok($$select public.story_prepare_upload('followers', p_caption => repeat('x', 201), p_width => 1080, p_height => 1920)$$, '22023', 'caption_too_long',
                 'captions are limited (200 characters by default)');
select throws_ok($$select public.story_prepare_upload('followers', p_activity_id => gen_random_uuid(), p_width => 1080, p_height => 1920)$$, 'P0002', null,
                 'a run sticker must be from one of your own runs');
update s set r1 = public.story_prepare_upload('followers', null, '  Sunrise loop  ', true, 1080, 1920);
update s set s1 = (r1 ->> 'story_id')::uuid, path1 = r1 ->> 'path';
select is((select path1 from s), 'f1000000-0000-4000-8000-000000000001/' || (select s1 from s)::text || '.jpg', 'the picture goes to <author>/<story>.jpg');
select is((select r1 ->> 'bucket' from s), 'story-media', 'in the private story bucket');
select throws_ok($$select public.story_publish((select s1 from s))$$, '22023', 'upload_missing', 'nothing is posted before the upload');
select lives_ok($$insert into storage.objects (bucket_id, name, owner, metadata) values ('story-media', (select path1 from s), auth.uid(), '{"size": 250000}')$$,
                'the author uploads to her reservation');
select pg_temp.as_user('f4000000-0000-4000-8000-000000000004');
select throws_ok($$insert into storage.objects (bucket_id, name, owner, metadata) values ('story-media', 'f4000000-0000-4000-8000-000000000004/' || gen_random_uuid() || '.jpg', auth.uid(), '{"size": 5}')$$,
                 '42501', null, 'uploads without a reservation are refused');
select pg_temp.as_user('f1000000-0000-4000-8000-000000000001');
select is(public.story_publish((select s1 from s)) ->> 'status', 'processing', 'posting hands the picture to the server''s check');
reset role;
select ok(exists (select 1 from internal.jobs where kind = 'process_story_media' and payload ->> 'story_id' = (select s1 from s)::text and run_at <= now()), 'which is queued at once');
select is((select caption || ' ' || has_heart_rate from public.stories where id = (select s1 from s)), 'Sunrise loop true',
          'the caption is trimmed, and only whether the picture shows a heart rate is kept');
set local role authenticated; select pg_temp.as_user('f2000000-0000-4000-8000-000000000002');
select is((select count(*)::int from public.stories_row()), 0, 'followers see nothing until the picture is checked');
select pg_temp.as_user('f1000000-0000-4000-8000-000000000001');
select is(public.stories_of('f1000000-0000-4000-8000-000000000001') -> 'stories' -> 0 ->> 'status', 'processing', 'the author sees it being posted');
reset role;
select internal.story_media_result((select s1 from s), true, 1080, 1920);
select is((select status from public.stories where id = (select s1 from s)), 'published', 'once checked it is up');

-- ---------------------------------------------------------------------------------------------
-- Who sees what
-- ---------------------------------------------------------------------------------------------
set local role authenticated; select pg_temp.as_user('f2000000-0000-4000-8000-000000000002');
select is((select unseen_count from public.stories_row() where author_id = 'f1000000-0000-4000-8000-000000000001'), 1, 'an accepted follower sees it, unseen');
select is(jsonb_array_length(public.stories_of('f1000000-0000-4000-8000-000000000001') -> 'stories'), 1, 'and can open it');
select is((select count(*)::int from storage.objects where name = (select path1 from s)), 1, 'and fetch its picture');
select ok(public.stories_of('f1000000-0000-4000-8000-000000000001') -> 'stories' -> 0 -> 'view_count' = 'null'::jsonb, 'only the author sees the view count');
select pg_temp.as_user('f3000000-0000-4000-8000-000000000003');
select is((select count(*)::int from public.stories_row()), 0, 'a pending follow request sees nothing');
select is(jsonb_array_length(public.stories_of('f1000000-0000-4000-8000-000000000001') -> 'stories'), 0, 'even when asking directly');
select pg_temp.as_user('f4000000-0000-4000-8000-000000000004');
select is((select count(*)::int from storage.objects where name = (select path1 from s)), 0, 'someone who doesn''t follow cannot fetch the picture');
select throws_ok($$select public.story_view((select s1 from s))$$, '42501', 'story_unavailable', 'or mark it seen');

-- Views
select pg_temp.as_user('f2000000-0000-4000-8000-000000000002');
select public.story_view((select s1 from s));
select public.story_view((select s1 from s));
select is((select unseen_count from public.stories_row() where author_id = 'f1000000-0000-4000-8000-000000000001'), 0, 'seen once opened');
select throws_ok($$select * from public.story_viewers((select s1 from s))$$, '42501', null, 'only the author sees who viewed');
select pg_temp.as_user('f1000000-0000-4000-8000-000000000001');
select public.story_view((select s1 from s));
select is((select string_agg(handle, ',') from public.story_viewers((select s1 from s))), 'ben_s', 'the author sees who viewed it, each once, never herself');
select is((public.stories_of('f1000000-0000-4000-8000-000000000001') -> 'stories' -> 0 ->> 'view_count')::int, 1, 'and how many');
reset role;

-- The row: your own first, then people with stories you haven't seen, then the newest.
update s set s2 = pg_temp.post_story('f8000000-0000-4000-8000-000000000008', 'followers');
update public.stories set published_at = now() + interval '1 minute' where id = (select s1 from s);
set local role authenticated; select pg_temp.as_user('f2000000-0000-4000-8000-000000000002');
select public.follow('f8000000-0000-4000-8000-000000000008');
select is((select string_agg(handle, ',' order by n) from public.stories_row() with ordinality x(author_id, handle, display_name, avatar_path, story_count, unseen_count, newest_at, is_me, n)),
          'fay_s,asha_s', 'unseen stories come before newer ones you have seen');
select pg_temp.as_user('f1000000-0000-4000-8000-000000000001');
select is((select string_agg(handle, ',' order by n) from public.stories_row() with ordinality x(author_id, handle, display_name, avatar_path, story_count, unseen_count, newest_at, is_me, n)),
          'asha_s,fay_s', 'your own stories come first');
select public.story_view((select s2 from s));

-- My list
select throws_ok($$select public.story_list_set('f4000000-0000-4000-8000-000000000004', true)$$, '22023', 'not_a_follower', 'only followers can be on your list');
select public.story_list_set('f6000000-0000-4000-8000-000000000006', true);
select is((select string_agg(handle, ',') from public.story_list() where follows_me), 'lin_s', 'Lin is on Asha''s list');
reset role;
update s set s3 = pg_temp.post_story('f1000000-0000-4000-8000-000000000001', 'list');
set local role authenticated; select pg_temp.as_user('f6000000-0000-4000-8000-000000000006');
select is((select story_count from public.stories_row() where author_id = 'f1000000-0000-4000-8000-000000000001'), 2, 'someone on the list sees the list story too');
select pg_temp.as_user('f2000000-0000-4000-8000-000000000002');
select is((select story_count from public.stories_row() where author_id = 'f1000000-0000-4000-8000-000000000001'), 1, 'other followers see only the all-followers story');
select ok(not exists (select 1 from jsonb_array_elements(public.stories_of('f1000000-0000-4000-8000-000000000001') -> 'stories') e where e ->> 'id' = (select s3 from s)::text),
          'and cannot open the list one');

-- Mutes
select public.story_mute_set('f1000000-0000-4000-8000-000000000001', true);
select is((select count(*)::int from public.stories_row() where author_id = 'f1000000-0000-4000-8000-000000000001'), 0, 'muting someone''s stories takes them out of your row');
select is(public.stories_of('f1000000-0000-4000-8000-000000000001') ->> 'muted', 'true', 'and their stories say so');
select public.story_mute_set('f1000000-0000-4000-8000-000000000001', false);
select public.mute_user('f1000000-0000-4000-8000-000000000001', true);
select is((select count(*)::int from public.stories_row() where author_id = 'f1000000-0000-4000-8000-000000000001'), 0, 'muting the person hides their stories too');
select public.mute_user('f1000000-0000-4000-8000-000000000001', false);
select is((select count(*)::int from public.stories_row() where author_id = 'f1000000-0000-4000-8000-000000000001'), 1, 'unmuted, they are back');

-- Blocks and suspension
select pg_temp.as_user('f1000000-0000-4000-8000-000000000001');
select public.block_user('f5000000-0000-4000-8000-000000000005');
select pg_temp.as_user('f5000000-0000-4000-8000-000000000005');
select is((select count(*)::int from public.stories_row() where author_id = 'f1000000-0000-4000-8000-000000000001'), 0, 'a block hides stories');
select throws_ok($$select public.story_view((select s1 from s))$$, '42501', 'story_unavailable', 'and they cannot be opened');
reset role;
update public.profiles set status = 'suspended' where id = 'f1000000-0000-4000-8000-000000000001';
set local role authenticated; select pg_temp.as_user('f2000000-0000-4000-8000-000000000002');
select is((select count(*)::int from public.stories_row() where author_id = 'f1000000-0000-4000-8000-000000000001'), 0, 'a suspended author''s stories are hidden');
select pg_temp.as_user('f1000000-0000-4000-8000-000000000001');
select throws_ok($$select public.story_prepare_upload('followers', p_width => 1080, p_height => 1920)$$, '42501', null, 'and a suspended account cannot post one');
reset role;
update public.profiles set status = 'active' where id = 'f1000000-0000-4000-8000-000000000001';

-- ---------------------------------------------------------------------------------------------
-- Replies: a DM, or a message request when the DM rule would not allow one
-- ---------------------------------------------------------------------------------------------
set local role authenticated; select pg_temp.as_user('f2000000-0000-4000-8000-000000000002');
select is(public.stories_of('f1000000-0000-4000-8000-000000000001') ->> 'reply_block', null, 'followers can reply');
update s set r2 = public.story_reply((select s1 from s), 'dddddddd-0000-4000-8000-000000000001', 'Gorgeous light!');
update s set conv = (r2 ->> 'conversation_id')::uuid;
select is((select r2 ->> 'request' from s), 'true', 'a reply the DM rule would not allow arrives as a message request');
select is((select r2 -> 'story' ->> 'available' from s), 'true', 'the reply carries the story while it lasts');
select is(public.story_reply((select s1 from s), 'dddddddd-0000-4000-8000-000000000001', 'Gorgeous light!') ->> 'id', (select r2 ->> 'id' from s), 'a retried reply returns the same message');
select throws_ok($$select public.story_reply((select s1 from s), 'dddddddd-0000-4000-8000-000000000002', 'Where was this?')$$, '42501', 'request_pending',
                 'no more replies until the author answers');
select throws_ok($$select public.chat_send((select conv from s), 'dddddddd-0000-4000-8000-000000000003', 'Hello?')$$, '42501', 'request_pending', 'or other messages');
select is(public.chat_conversation((select conv from s)) ->> 'request', 'outgoing', 'the replier sees the request is waiting');
select is(public.stories_of('f1000000-0000-4000-8000-000000000001') ->> 'reply_block', 'request_pending', 'and the story says so');
reset role;
select is((select kind from public.notifications where user_id = 'f1000000-0000-4000-8000-000000000001' and category = 'message' and object_id = (select conv from s)::text),
          'story_reply', 'the author is told about a story reply');
select ok(not exists (select 1 from public.notifications where category = 'message' and data::text like '%Gorgeous%'), 'without its text');
select is((select story_id from public.chat_messages where id = (select (r2 ->> 'id')::uuid from s)), (select s1 from s), 'the message notes the story it answers');
set local role authenticated; select pg_temp.as_user('f1000000-0000-4000-8000-000000000001');
select is((select e ->> 'request' from jsonb_array_elements(public.chat_inbox()) e where e ->> 'id' = (select conv from s)::text), 'incoming', 'the author finds it under Requests');
select is((select e -> 'last' ->> 'story_reply' from jsonb_array_elements(public.chat_inbox()) e where e ->> 'id' = (select conv from s)::text), 'true', 'marked as a story reply');
select is(public.chat_messages((select conv from s)) -> 'messages' -> 0 -> 'story' ->> 'path', (select path1 from s), 'with the story''s picture');
select public.chat_mark_read((select conv from s), 1);
select pg_temp.as_user('f2000000-0000-4000-8000-000000000002');
select is(jsonb_array_length(public.chat_conversation((select conv from s)) -> 'reads'), 0, 'the replier isn''t told the request was read');
select pg_temp.as_user('f1000000-0000-4000-8000-000000000001');
select lives_ok($$select public.chat_accept_request((select conv from s))$$, 'the author accepts');
select pg_temp.as_user('f2000000-0000-4000-8000-000000000002');
select lives_ok($$select public.chat_send((select conv from s), 'dddddddd-0000-4000-8000-000000000004', 'Thanks!')$$, 'then the replier can write again');

-- Mutual followers: a normal message. Replying to a waiting request accepts it.
select pg_temp.as_user('f8000000-0000-4000-8000-000000000008');
select is(public.story_reply((select s1 from s), 'dddddddd-0000-4000-8000-000000000005', '🔥') ->> 'request', 'false', 'between mutual followers a reply (an emoji too) is a normal message');
select pg_temp.as_user('f6000000-0000-4000-8000-000000000006');
update s set conv2 = (public.story_reply((select s1 from s), 'dddddddd-0000-4000-8000-000000000006', 'Nice!') ->> 'conversation_id')::uuid;
select pg_temp.as_user('f1000000-0000-4000-8000-000000000001');
select public.chat_send((select conv2 from s), 'dddddddd-0000-4000-8000-000000000007', 'Thank you!');
select is(public.chat_conversation((select conv2 from s)) ->> 'request', null, 'replying to a request accepts it');
select throws_ok($$select public.story_reply((select s1 from s), 'dddddddd-0000-4000-8000-000000000008', 'me')$$, '42501', 'story_unavailable', 'you cannot reply to your own story');
reset role;

-- An author who takes no messages takes no replies from people without a chat.
update public.user_settings set messages_from = 'nobody' where user_id = 'f1000000-0000-4000-8000-000000000001';
set local role authenticated; select pg_temp.as_user('f9000000-0000-4000-8000-000000000009');
select is(public.stories_of('f1000000-0000-4000-8000-000000000001') ->> 'reply_block', 'replies_off', 'the story says replies are off');
select throws_ok($$select public.story_reply((select s1 from s), 'dddddddd-0000-4000-8000-000000000009', 'Hi')$$, '42501', 'replies_off', 'and a reply is refused');
select pg_temp.as_user('f2000000-0000-4000-8000-000000000002');
select is(public.stories_of('f1000000-0000-4000-8000-000000000001') ->> 'reply_block', null, 'someone she already chats with can still reply');
reset role;
update public.user_settings set messages_from = 'mutual' where user_id = 'f1000000-0000-4000-8000-000000000001';

-- ---------------------------------------------------------------------------------------------
-- Reports, holds and moderation
-- ---------------------------------------------------------------------------------------------
set local role authenticated; select pg_temp.as_user('f2000000-0000-4000-8000-000000000002');
update s set rep = public.story_report((select s1 from s), 'privacy', 'Shows my street');
select throws_ok($$select public.submit_report('story', (select s1 from s)::text, 'spam')$$, 'P0001', null, 'stories are reported only through story_report');
reset role;
update s set kase = (select case_id from public.reports where id = (select rep from s));
select is((select object_type || ' ' || priority from public.moderation_cases where id = (select kase from s)), 'story urgent', 'a report opens a story case (privacy is urgent)');
select ok(exists (select 1 from internal.story_held_media where path = (select path1 from s) and case_id = (select kase from s)), 'and holds the picture for it');
select is((select held_case_id from public.stories where id = (select s1 from s)), (select kase from s), 'the story notes the case');
select ok(exists (select 1 from internal.moderation_evidence where case_id = (select kase from s) and evidence -> 'story' ->> 'caption' = 'Sunrise loop'),
          'what it showed is kept as evidence');
set local role authenticated; select pg_temp.as_user('f7000000-0000-4000-8000-000000000007');
select is(public.ops_moderation_case((select kase from s)) -> 'object' ->> 'path', (select path1 from s), 'moderators see the story''s picture path');
select lives_ok($$select public.ops_moderate((select kase from s), 'remove_content', 'Shows a home')$$, 'a moderator removes it');
select is((select count(*)::int from storage.objects where name = (select path1 from s)), 1, 'moderators can still fetch the held picture');
select pg_temp.as_user('f2000000-0000-4000-8000-000000000002');
select is((select count(*)::int from jsonb_array_elements(public.stories_of('f1000000-0000-4000-8000-000000000001') -> 'stories') e where e ->> 'id' = (select s1 from s)::text), 0,
          'removed, it ends for everyone');
select is(public.chat_messages((select conv from s)) -> 'messages' -> -1 -> 'story' ->> 'available', 'false', 'replies say the story is no longer available');
reset role;

-- ---------------------------------------------------------------------------------------------
-- Ending: expiry and deletion
-- ---------------------------------------------------------------------------------------------
update public.stories set expires_at = now() - interval '1 second' where id = (select s2 from s);
set local role authenticated; select pg_temp.as_user('f1000000-0000-4000-8000-000000000001');
select is((select count(*)::int from public.stories_row() where author_id = 'f8000000-0000-4000-8000-000000000008'), 0, 'an ended story is not shown, even before the clean-up');
reset role;
select ok(internal.expire_stories() >= 1, 'the clean-up ends stories past their time');
select is((select status || ' ' || view_count from public.stories where id = (select s2 from s)), 'expired 1', 'an ended story keeps its view count');
select is((select count(*)::int from public.story_views where story_id = (select s2 from s)), 0, 'but not who viewed it');
select ok(exists (select 1 from internal.jobs where kind = 'delete_story_media' and payload -> 'paths' ? (select media_path from public.stories where id = (select s2 from s))),
          'and its picture is deleted');
set local role authenticated; select pg_temp.as_user('f1000000-0000-4000-8000-000000000001');
select public.story_delete((select s3 from s));
reset role;
select is((select status from public.stories where id = (select s3 from s)), 'deleted', 'the author can take a story down');
select ok(exists (select 1 from internal.jobs where kind = 'delete_story_media' and payload -> 'paths' ? (select media_path from public.stories where id = (select s3 from s))),
          'its picture goes with it');

-- ---------------------------------------------------------------------------------------------
-- Switches and limits
-- ---------------------------------------------------------------------------------------------
update s set s4 = pg_temp.post_story('f1000000-0000-4000-8000-000000000001', 'followers');
update public.app_config set value = 'false'::jsonb where key = 'stories_enabled';
set local role authenticated; select pg_temp.as_user('f1000000-0000-4000-8000-000000000001');
select throws_ok($$select public.story_prepare_upload('followers', p_width => 1080, p_height => 1920)$$, '55000', 'feature_paused', 'the switch stops new stories');
select pg_temp.as_user('f8000000-0000-4000-8000-000000000008');
select throws_ok($$select public.story_reply((select s4 from s), 'dddddddd-0000-4000-8000-000000000010', 'Hi')$$, '55000', 'messaging_suspended', 'and replies');
select pg_temp.as_user('f2000000-0000-4000-8000-000000000002');
select is((select story_count from public.stories_row() where author_id = 'f1000000-0000-4000-8000-000000000001'), 1, 'stories already up stay until they end');
reset role;
update public.app_config set value = 'true'::jsonb where key = 'stories_enabled';
update public.app_config set value = 'false'::jsonb where key = 'photo_uploads_enabled';
set local role authenticated; select pg_temp.as_user('f1000000-0000-4000-8000-000000000001');
select throws_ok($$select public.story_prepare_upload('followers', p_width => 1080, p_height => 1920)$$, '55000', 'feature_paused', 'stories follow the photo uploads switch');
reset role;
update public.app_config set value = 'true'::jsonb where key = 'photo_uploads_enabled';
update public.app_config set value = '1'::jsonb where key = 'stories_per_day';
set local role authenticated; select pg_temp.as_user('f1000000-0000-4000-8000-000000000001');
select throws_ok($$select public.story_prepare_upload('followers', p_width => 1080, p_height => 1920)$$, 'P0429', 'story_limit', 'stories per day are limited');
reset role;
update public.app_config set value = '20'::jsonb where key = 'stories_per_day';
update public.app_config set value = '2'::jsonb where key = 'story_hours';
set local role authenticated; select pg_temp.as_user('f6000000-0000-4000-8000-000000000006');
update s set r3 = public.story_prepare_upload('followers', p_width => 1080, p_height => 1920);
reset role;
select is((select round(extract(epoch from expires_at - created_at) / 3600) from public.stories where id = (select (r3 ->> 'story_id')::uuid from s)), 2::numeric,
          'a story stays up for story_hours');
update public.app_config set value = '24'::jsonb where key = 'story_hours';

-- ---------------------------------------------------------------------------------------------
-- Daily metrics (counts only)
-- ---------------------------------------------------------------------------------------------
select internal.refresh_metrics((now() at time zone internal.analytics_tz())::date - 1, (now() at time zone internal.analytics_tz())::date);
select ok((select value from internal.metrics_daily where metric = 'stories_posted' and day = (now() at time zone internal.analytics_tz())::date) >= 4,
          'stories posted are counted');
select ok((select value from internal.metrics_daily where metric = 'story_replies' and day = (now() at time zone internal.analytics_tz())::date) >= 3,
          'and replies');
select ok((select value from internal.metrics_daily where metric = 'stories_reported' and day = (now() at time zone internal.analytics_tz())::date) >= 1,
          'and reports');

-- ---------------------------------------------------------------------------------------------
-- Clean-up: holds released 90 days after the case closes, old rows gone after 30 days; account erasure
-- ---------------------------------------------------------------------------------------------
update public.moderation_cases set resolved_at = now() - interval '91 days' where id = (select kase from s);
update public.stories set expires_at = now() - interval '31 days' where id = (select s2 from s);
select ok(internal.story_purge() >= 1, 'the daily clean-up runs');
select ok(not exists (select 1 from internal.story_held_media where path = (select path1 from s)), 'holds are released 90 days after the case closes');
select ok(exists (select 1 from internal.jobs where kind = 'delete_story_media' and payload -> 'paths' ? (select path1 from s)), 'and the picture goes then');
select ok(not exists (select 1 from public.stories where id = (select s2 from s)), 'a story''s row and caption go 30 days after it ends');
insert into internal.story_held_media (path, case_id)
select media_path, (select kase from s) from public.stories where id = (select s4 from s);
update public.moderation_cases set resolved_at = null where id = (select kase from s);
select ok(not ((select media_path from public.stories where id = (select s4 from s)) = any (internal.story_erase_user('f1000000-0000-4000-8000-000000000001'))),
          'deleting an account deletes its pictures, except those held for a case');
select is((select count(*)::int from public.stories where author_id = 'f1000000-0000-4000-8000-000000000001'), 0, 'and its stories');
select is((select count(*)::int from public.story_list_members where owner_id = 'f1000000-0000-4000-8000-000000000001'), 0, 'and its list');

-- What the SQL editor cannot read ---------------------------------------------------------------------------
select is((select coalesce(string_agg(tbl, ', '), '') from unnest(array['public.stories', 'public.story_views', 'public.story_list_members',
            'public.story_mutes', 'internal.story_held_media']) tbl
            where has_table_privilege('loopfield_sql_reader', tbl, 'select')), '', 'the SQL editor role cannot read stories, views, lists, mutes or held pictures');
select is((select count(*)::int from information_schema.view_table_usage where view_schema = 'ops_sql'
            and table_name in ('stories', 'story_views', 'story_list_members', 'story_mutes', 'story_held_media')), 0,
          'and no curated view is built on them');

select * from finish();
rollback;
