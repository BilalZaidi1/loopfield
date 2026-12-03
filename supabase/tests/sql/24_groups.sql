-- Groups (communities folded in): rules a group is made with, admins-only chat, posting approval, posts seen
-- outside public groups and in Discover, Discover groups, the console's view of a group, and notifications
-- for big groups sent in batches.
begin;
select plan(58);

insert into auth.users (id, email) values
  ('d1000000-0000-4000-8000-000000000001', 'owen@example.test'),
  ('d2000000-0000-4000-8000-000000000002', 'ada@example.test'),
  ('d3000000-0000-4000-8000-000000000003', 'mia@example.test'),
  ('d4000000-0000-4000-8000-000000000004', 'max@example.test'),
  ('d5000000-0000-4000-8000-000000000005', 'oli@example.test'),
  ('d6000000-0000-4000-8000-000000000006', 'mod@example.test');
update public.profiles set handle = 'owen_g', display_name = 'Owen', country_code = 'PK', city_label = 'Karachi', discoverable = true where id = 'd1000000-0000-4000-8000-000000000001';
update public.profiles set handle = 'ada_g', display_name = 'Ada', country_code = 'PK', city_label = 'Karachi', discoverable = true where id = 'd2000000-0000-4000-8000-000000000002';
update public.profiles set handle = 'mia_g', display_name = 'Mia', country_code = 'PK', city_label = 'Karachi', discoverable = true where id = 'd3000000-0000-4000-8000-000000000003';
update public.profiles set handle = 'max_g', display_name = 'Max' where id = 'd4000000-0000-4000-8000-000000000004';
update public.profiles set handle = 'oli_g', display_name = 'Oli', country_code = 'PK', city_label = 'Karachi' where id = 'd5000000-0000-4000-8000-000000000005';
insert into public.staff_roles (user_id, role) values ('d6000000-0000-4000-8000-000000000006', 'moderator');

create function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
$$;
create temp table g (pub uuid, priv uuid, big uuid, conv uuid, msg uuid, p1 uuid, p2 uuid, p3 uuid, p4 uuid, old uuid, pp uuid, kase uuid, gm uuid, batches integer);
grant select, insert, update on g to authenticated;
insert into g default values;

-- ---------------------------------------------------------------------------------------------
-- One kind, made with the rules asked for
-- ---------------------------------------------------------------------------------------------
set local role authenticated; select pg_temp.as_user('d1000000-0000-4000-8000-000000000001');
update g set pub = public.create_club('community', 'Harbour Runners', 'public', 'open', null, null, 'approval', null, null, 'Karachi');
update g set priv = public.create_club('group', 'Tuesday Crew', 'private', 'invite_only');
select throws_ok($$select public.create_club('group', 'Open Secret', 'private', 'open')$$, '22023', 'visibility', 'a private group cannot be open to everyone');
select throws_ok($$select public.create_club('group', 'Odd Rules', 'public', 'open', p_posting_policy => 'anyone')$$, '22023', null, 'unknown posting rules are refused');
select throws_ok($$select public.create_club('team', 'Odd Kind', 'public', 'open')$$, '22023', null, 'unknown kinds are refused');
reset role;
select is((select kind || ' ' || visibility || ' ' || join_policy || ' ' || posting_policy || ' ' || chat_policy from public.clubs where id = (select pub from g)),
          'group public open approval everyone', 'asking for a community makes a group with the rules asked for');
select ok(exists (select 1 from public.conversations where club_id = (select pub from g)) and exists (select 1 from public.conversations where club_id = (select priv from g)),
          'every group has a chat');
select is((select country_code from public.clubs where id = (select pub from g)), 'PK', 'a group takes its creator''s country');
select ok((select count(*) from public.clubs where kind = 'community') = 0, 'no communities are left');

set local role authenticated;
select pg_temp.as_user('d2000000-0000-4000-8000-000000000002'); select public.join_club((select pub from g));
select pg_temp.as_user('d3000000-0000-4000-8000-000000000003');
select is(public.join_club((select pub from g)), 'active', 'anyone can join an open public group');
select pg_temp.as_user('d4000000-0000-4000-8000-000000000004'); select public.join_club((select pub from g));
select pg_temp.as_user('d1000000-0000-4000-8000-000000000001'); select public.set_club_role((select pub from g), 'd2000000-0000-4000-8000-000000000002', 'organizer');
select is(public.club_detail((select pub from g)) ->> 'chat_policy', 'everyone', 'the group page says who writes in the chat');

-- ---------------------------------------------------------------------------------------------
-- Chat: everyone, or admins only
-- ---------------------------------------------------------------------------------------------
select pg_temp.as_user('d3000000-0000-4000-8000-000000000003');
select throws_ok($$select public.set_club_chat_policy((select pub from g), 'organizers')$$, '42501', null, 'members cannot change who writes in the chat');
select pg_temp.as_user('d2000000-0000-4000-8000-000000000002');
select lives_ok($$select public.set_club_chat_policy((select pub from g), 'organizers')$$, 'an admin makes the chat admins-only');
select throws_ok($$select public.set_club_chat_policy((select pub from g), 'nobody')$$, '22023', null, 'the choice is everyone or admins');
update g set conv = public.chat_open_group((select pub from g));
update g set msg = (public.chat_send((select conv from g), 'bbbbbbbb-0000-4000-8000-000000000001', 'Route for Sunday is up') ->> 'id')::uuid;
select ok((select msg from g) is not null, 'admins still write');
select throws_ok($$select public.chat_send((select conv from g), 'bbbbbbbb-0000-4000-8000-000000000009', null,
                   p_attachments => array[(public.chat_prepare_upload((select conv from g), 'image', 'image/jpeg', 120000, null, 1080, 1080) ->> 'id')::uuid])$$,
                 '22023', 'upload_missing', 'a photo that was never uploaded stops the send');
select pg_temp.as_user('d3000000-0000-4000-8000-000000000003');
select is(public.chat_conversation((select conv from g)) ->> 'send_block', 'admins_only', 'members are shown that only admins can write');
select throws_ok($$select public.chat_send((select conv from g), 'bbbbbbbb-0000-4000-8000-000000000002', 'Count me in')$$, '42501', 'admins_only', 'members cannot write');
select throws_ok($$select public.chat_send((select conv from g), 'bbbbbbbb-0000-4000-8000-000000000003', 'Me too', p_thread_root => (select msg from g))$$,
                 '42501', 'admins_only', 'or reply in a thread');
select lives_ok($$select public.chat_react((select msg from g), '👍')$$, 'members still react');
select ok(jsonb_array_length(public.chat_messages((select conv from g)) -> 'messages') >= 1, 'and read the chat');
select pg_temp.as_user('d2000000-0000-4000-8000-000000000002');
select public.set_club_chat_policy((select pub from g), 'everyone');
select pg_temp.as_user('d3000000-0000-4000-8000-000000000003');
select ok(public.chat_conversation((select conv from g)) ->> 'send_block' is null, 'back to everyone: members write again');
reset role;

-- ---------------------------------------------------------------------------------------------
-- Posting: right away, admin approval or admins only
-- ---------------------------------------------------------------------------------------------
set local role authenticated; select pg_temp.as_user('d3000000-0000-4000-8000-000000000003');
update g set p1 = (public.create_post('club', 'First long run with you all', (select pub from g)) ->> 'post_id')::uuid;
update g set p2 = (public.create_post('club', 'Anyone for intervals?', (select pub from g)) ->> 'post_id')::uuid;
select is((select count(*)::int from public.club_pending_posts((select pub from g))), 2, 'the author sees her waiting posts');
select is((public.club_detail((select pub from g)) ->> 'my_pending_posts')::int, 2, 'the group page tells her they are waiting');
select is((select count(*)::int from public.club_feed((select pub from g)) f where f ->> 'id' in ((select p1 from g)::text, (select p2 from g)::text)), 0,
          'waiting posts are not in the group''s feed');
select ok(public.post_detail((select p1 from g)) ->> 'status' = 'pending', 'she can open a waiting post');
select pg_temp.as_user('d4000000-0000-4000-8000-000000000004');
select is((select count(*)::int from public.club_pending_posts((select pub from g))), 0, 'other members see none of them');
select ok(public.post_detail((select p1 from g)) is null, 'nor open them');
select throws_ok($$select public.decide_club_post((select p1 from g), true)$$, '42501', null, 'members cannot decide');
select pg_temp.as_user('d2000000-0000-4000-8000-000000000002');
select is((select count(*)::int from public.club_pending_posts((select pub from g))), 2, 'admins see the queue');
select is((public.club_detail((select pub from g)) ->> 'pending_posts')::int, 2, 'with its size on the group page');
update g set p3 = (public.create_post('club', 'Kit swap on Saturday', (select pub from g)) ->> 'post_id')::uuid;
reset role;
select is((select status from public.posts where id = (select p1 from g)), 'pending', 'a member''s post waits for approval');
select is((select status from public.posts where id = (select p3 from g)), 'published', 'admins post right away');
select is((select count(*)::int from public.notifications where kind = 'club_post_pending' and object_id = (select pub from g)::text), 2,
          'each admin is told once about the two waiting posts');

set local role authenticated; select pg_temp.as_user('d2000000-0000-4000-8000-000000000002');
select lives_ok($$select public.decide_club_post((select p1 from g), true)$$, 'an admin approves a post');
select lives_ok($$select public.decide_club_post((select p2 from g), false, 'Please use the events page')$$, 'and declines another, with a reason');
select throws_ok($$select public.decide_club_post((select p1 from g), false)$$, 'P0409', 'not_pending', 'a post is decided once');
select pg_temp.as_user('d4000000-0000-4000-8000-000000000004');
select ok(exists (select 1 from public.club_feed((select pub from g)) f where f ->> 'id' = (select p1 from g)::text), 'the approved post reaches the group''s feed');
reset role;
select is((select status from public.posts where id = (select p2 from g)), 'deleted', 'the declined post is removed');
select is((select data ->> 'reason' from public.notifications where kind = 'club_post_declined' and user_id = 'd3000000-0000-4000-8000-000000000003'),
          'Please use the events page', 'its author is told why');

set local role authenticated; select pg_temp.as_user('d3000000-0000-4000-8000-000000000003');
update g set p4 = (public.create_post('club', 'Photos from the beach run', (select pub from g), p_media_count => 1) ->> 'post_id')::uuid;
select pg_temp.as_user('d1000000-0000-4000-8000-000000000001');
select public.update_club((select pub from g), p_posting_policy => 'organizers');
select throws_ok($$select public.update_club((select pub from g), p_posting_policy => 'sometimes')$$, '22023', null, 'unknown posting rules are refused when changing them');
select pg_temp.as_user('d3000000-0000-4000-8000-000000000003');
select throws_ok($$select public.create_post('club', 'Hello', (select pub from g))$$, '42501', null, 'in an admins-only group members cannot post');
select pg_temp.as_user('d1000000-0000-4000-8000-000000000001');
select public.update_club((select pub from g), p_posting_policy => 'members');
reset role;
select is((select status || ' ' || needs_approval from public.posts where id = (select p4 from g)), 'processing true', 'a post with photos is checked first, then waits');

-- ---------------------------------------------------------------------------------------------
-- Public groups: posts seen outside the group, and in Discover
-- ---------------------------------------------------------------------------------------------
with x as (insert into public.posts (author_id, audience, club_id, body, status, published_at)
           values ('d1000000-0000-4000-8000-000000000001', 'club', (select pub from g), 'From before the change', 'published', now() - interval '1 day') returning id)
update g set old = (select id from x);
select is((select visible_outside from public.posts where id = (select p3 from g)), true, 'a post made in a public group can be seen outside it');
set local role authenticated; select pg_temp.as_user('d5000000-0000-4000-8000-000000000005');
select ok(public.post_detail((select p3 from g)) is not null, 'someone outside the group can open it');
select ok(public.post_detail((select old from g)) is null, 'but not a post from before the change');
select ok(exists (select 1 from public.club_feed((select pub from g)) f where f ->> 'id' = (select p3 from g)::text)
          and not exists (select 1 from public.club_feed((select pub from g)) f where f ->> 'id' = (select old from g)::text),
          'outsiders see only those posts in a public group''s feed');
select ok(exists (select 1 from public.feed_discover(p_country => 'PK', p_city => 'Karachi') f where f ->> 'id' = (select p3 from g)::text),
          'they reach Discover in the group''s city');
select ok(not exists (select 1 from public.feed_discover(p_country => 'AE') f where f ->> 'id' = (select p3 from g)::text), 'and not elsewhere');
select ok(not exists (select 1 from public.feed_following() f where f ->> 'id' = (select p3 from g)::text), 'the Following feed keeps group posts to members');
select ok(exists (select 1 from public.discover_clubs(p_country => 'PK', p_city => 'Karachi') where id = (select pub from g))
          and not exists (select 1 from public.discover_clubs() where id = (select priv from g)), 'Discover groups lists public groups, never private ones');
reset role;
update public.profiles set discoverable = false where id = 'd2000000-0000-4000-8000-000000000002';
set local role authenticated; select pg_temp.as_user('d5000000-0000-4000-8000-000000000005');
select ok(not exists (select 1 from public.feed_discover(p_country => 'PK', p_city => 'Karachi') f where f ->> 'id' = (select p3 from g)::text),
          'an author who stays out of Discover is not shown there');
reset role;
update public.profiles set discoverable = true where id = 'd2000000-0000-4000-8000-000000000002';
set local role authenticated; select pg_temp.as_user('d1000000-0000-4000-8000-000000000001');
select throws_ok($$select public.set_club_visibility((select pub from g), 'private', 'open')$$, '22023', 'visibility', 'a private group cannot be open to join');
select public.set_club_visibility((select pub from g), 'private', 'request');
update g set pp = (public.create_post('club', 'Members only now', (select pub from g)) ->> 'post_id')::uuid;
select pg_temp.as_user('d5000000-0000-4000-8000-000000000005');
select ok(public.post_detail((select p3 from g)) is null, 'once the group turns private its posts are members-only again');
reset role;
select is((select visible_outside from public.posts where id = (select pp from g)), false, 'posts made in a private group stay inside it');

-- ---------------------------------------------------------------------------------------------
-- The console's view of a group
-- ---------------------------------------------------------------------------------------------
set local role authenticated; select pg_temp.as_user('d5000000-0000-4000-8000-000000000005');
update g set kase = public.submit_report('club', (select pub from g)::text, 'spam');
reset role;
update g set kase = (select case_id from public.reports where id = (select kase from g));
set local role authenticated; select pg_temp.as_user('d6000000-0000-4000-8000-000000000006');
select is((select o ->> 'visibility' || ' ' || (o ->> 'join_policy') || ' ' || (o ->> 'posting_policy') || ' ' || (o ->> 'chat_policy') || ' ' || (o ->> 'pending_posts')
             from (select public.ops_moderation_case((select kase from g)) -> 'object' as o) x),
          'private request members everyone 0', 'a group case shows its rules and its approval queue');
reset role;

-- ---------------------------------------------------------------------------------------------
-- Big groups: notifications go out from a job, in batches
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, email)
select (lpad(to_hex(i), 8, '0') || '-0000-4000-8000-0000000000ee')::uuid, 'bulk' || i || '@example.test' from generate_series(1, 205) i;
set local role authenticated; select pg_temp.as_user('d1000000-0000-4000-8000-000000000001');
update g set big = public.create_club('group', 'Big City Runners', 'public', 'open');
reset role;
insert into public.club_memberships (club_id, user_id, role, state)
select (select big from g), (lpad(to_hex(i), 8, '0') || '-0000-4000-8000-0000000000ee')::uuid, 'member', 'active' from generate_series(1, 205) i;
set local role authenticated; select pg_temp.as_user('d1000000-0000-4000-8000-000000000001');
update g set gm = (public.chat_send(public.chat_open_group((select big from g)), 'cccccccc-0000-4000-8000-000000000001', 'Welcome, everyone') ->> 'id')::uuid;
reset role;
select is((select count(*)::int from public.notifications where kind = 'group_message' and data ->> 'message_id' = (select gm from g)::text), 0,
          'in a big group nobody is notified inside the send');
select ok(exists (select 1 from internal.jobs where kind = 'chat_fanout' and payload ->> 'message_id' = (select gm from g)::text), 'a job sends the notifications');
do $$
declare
  v uuid;
  n integer := 0;
begin
  loop
    v := internal.chat_fanout_batch((select gm from g), v, 100);
    n := n + 1;
    exit when v is null or n > 10;
  end loop;
  update g set batches = n;
end $$;
select is((select batches from g), 3, 'in batches of 100 for 205 members');
select is((select count(*)::int from public.notifications where kind = 'group_message' and object_type = 'conversation'
             and object_id = (select id::text from public.conversations where club_id = (select big from g))), 205, 'every member but the sender is notified once');

select * from finish();
rollback;
