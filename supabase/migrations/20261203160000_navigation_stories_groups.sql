-- Navigation, stories and groups (docs/DECISIONS.md "Navigation", "Stories", "Groups"; docs/STORIES.md).
-- Everything here adds: nothing that installed apps read or call is removed or renamed, so older pilot builds
-- keep working (converted communities show as groups, the new post status only appears on posts those builds
-- never list, and stories simply don't show).
--
--  1. Groups: communities folded in (one kind), public or private, any joining rule, no member limit, posting
--     right away / admin approval / admins only, and a chat for every group (everyone or admins only).
--  2. Posts: the 'pending' status for approval groups; posts in public groups are seen outside the group.
--  3. Stories: tables, who sees what, the private picture bucket, RPCs, jobs, moderation and deletion.
--  4. Chat: story replies (a DM or a message request), admins-only group chats, big-group fan-out.
--  5. Back office: settings, wording, moderation, metrics.
--  6. Grants.

-- ---------------------------------------------------------------------------------------------
-- 1. Groups
-- ---------------------------------------------------------------------------------------------
-- Groups are no longer forced to be private and by invitation. A private group still can't be open to join
-- (the older clubs_check constraint stays).
alter table public.clubs drop constraint if exists clubs_group_shape;
alter table public.clubs drop constraint if exists clubs_posting_policy_check;
alter table public.clubs add constraint clubs_posting_policy_check check (posting_policy in ('members', 'organizers', 'approval'));
alter table public.clubs add column if not exists chat_policy text not null default 'everyone';
alter table public.clubs drop constraint if exists clubs_chat_policy_check;
alter table public.clubs add constraint clubs_chat_policy_check check (chat_policy in ('everyone', 'organizers'));

-- Existing communities become groups with the same visibility, joining and posting rules. Their new chat
-- starts admins-only, so a big community doesn't wake up to a chat everyone can write in.
update public.clubs set kind = 'group', chat_policy = 'organizers' where kind = 'community';
insert into public.conversations (kind, club_id, created_by)
select 'group', cl.id, cl.created_by from public.clubs cl
 where cl.kind = 'group' and cl.status <> 'archived' and not exists (select 1 from public.conversations c where c.club_id = cl.id);

-- No member limit: group_max_members stays in app_config for older builds but is no longer enforced.
drop trigger if exists club_memberships_group_size on public.club_memberships;

create or replace function authz.is_public_group(p_club uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public as $$
  select exists (select 1 from public.clubs where id = p_club and visibility = 'public' and status = 'active');
$$;

-- One kind: 'community' (and the oldest builds' 'club') make a group. The caller's visibility, joining,
-- posting and chat choices are kept (older builds send private and by invitation for groups).
drop function if exists public.create_club(text, text, text, text, text, text, text, uuid, uuid, text);
create function public.create_club(p_kind text, p_name text, p_visibility text, p_join_policy text, p_description text default null,
  p_rules text default null, p_posting_policy text default 'members', p_region uuid default null, p_district uuid default null,
  p_city_label text default null, p_chat_policy text default 'everyone')
returns uuid
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_user uuid := internal.require_user();
  v_visibility text := coalesce(p_visibility, 'private');
  v_join text := coalesce(p_join_policy, 'invite_only');
  v_posting text := coalesce(p_posting_policy, 'members');
  v_chat text := coalesce(p_chat_policy, 'everyone');
  v_club uuid;
begin
  perform internal.enforce_rate_limit(v_user::text, 'club_create', 5, 86400);
  if coalesce(p_kind, 'group') not in ('group', 'community', 'club') then raise exception 'invalid kind' using errcode = '22023'; end if;
  if v_visibility not in ('public', 'private') or v_join not in ('open', 'request', 'invite_only')
     or v_posting not in ('members', 'organizers', 'approval') or v_chat not in ('everyone', 'organizers') then
    raise exception 'invalid settings' using errcode = '22023';
  end if;
  if v_visibility = 'private' and v_join = 'open' then
    raise exception 'visibility' using errcode = '22023', detail = 'A private group cannot be open to everyone.';
  end if;
  insert into public.clubs (kind, name, description, rules, visibility, join_policy, posting_policy, chat_policy, region_id, district_id, city_label, created_by)
  values ('group', btrim(p_name), p_description, p_rules, v_visibility, v_join, v_posting, v_chat, p_region, p_district, p_city_label, v_user)
  returning id into v_club;
  insert into public.club_memberships (club_id, user_id, role, state) values (v_club, v_user, 'owner', 'active');
  if p_region is not null then
    insert into public.competitions (kind, region_id, club_id, name) values ('club', p_region, v_club, btrim(p_name) || ' race');
  end if;
  perform internal.audit(v_user, 'organizer', 'club_created', 'club', v_club::text,
                         jsonb_build_object('kind', 'group', 'visibility', v_visibility, 'join', v_join, 'posting', v_posting, 'chat', v_chat));
  return v_club;
end $$;

-- Group settings by its admins (visibility stays the owner's, below).
create or replace function public.update_club(p_club uuid, p_name text default null, p_description text default null, p_rules text default null,
  p_posting_policy text default null, p_join_policy text default null, p_city_label text default null) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  c public.clubs;
begin
  if not authz.is_organizer(p_club, v_user) then raise exception 'organizers only' using errcode = '42501'; end if;
  select * into c from public.clubs where id = p_club;
  if p_name is not null and char_length(btrim(p_name)) not between 3 and 60 then raise exception 'name_length' using errcode = '22023'; end if;
  if p_posting_policy is not null and p_posting_policy not in ('members', 'organizers', 'approval') then
    raise exception 'invalid posting policy' using errcode = '22023';
  end if;
  if p_join_policy is not null and (p_join_policy not in ('open', 'request', 'invite_only') or (c.visibility = 'private' and p_join_policy = 'open')) then
    raise exception 'visibility' using errcode = '22023', detail = 'A private group cannot be open to everyone.';
  end if;
  update public.clubs set name = coalesce(btrim(p_name), name), description = coalesce(p_description, description), rules = coalesce(p_rules, rules),
         posting_policy = coalesce(p_posting_policy, posting_policy), join_policy = coalesce(p_join_policy, join_policy),
         city_label = coalesce(p_city_label, city_label)
   where id = p_club;
  perform internal.audit(v_user, 'organizer', 'club_updated', 'club', p_club::text,
                         jsonb_strip_nulls(jsonb_build_object('posting', p_posting_policy, 'join', p_join_policy)));
end $$;

-- Visibility and joining (the owner). A group that turns private takes its posts back to members only.
create or replace function public.set_club_visibility(p_club uuid, p_visibility text, p_join_policy text) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
begin
  if authz.club_role(p_club, v_user) is distinct from 'owner' then raise exception 'owner only' using errcode = '42501'; end if;
  if p_visibility not in ('public', 'private') or p_join_policy not in ('open', 'request', 'invite_only') or (p_visibility = 'private' and p_join_policy = 'open') then
    raise exception 'visibility' using errcode = '22023', detail = 'A private group cannot be open to everyone.';
  end if;
  update public.clubs set visibility = p_visibility, join_policy = p_join_policy where id = p_club;
  perform internal.audit(v_user, 'organizer', 'club_visibility_set', 'club', p_club::text, jsonb_build_object('visibility', p_visibility, 'join', p_join_policy));
end $$;

-- Who can write in the group's chat (its admins choose). Members can still read, react and open threads.
create or replace function public.set_club_chat_policy(p_club uuid, p_policy text) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  v_conv uuid;
  v_version bigint;
begin
  if not authz.is_organizer(p_club, v_user) then raise exception 'admins only' using errcode = '42501'; end if;
  if p_policy is null or p_policy not in ('everyone', 'organizers') then raise exception 'invalid chat policy' using errcode = '22023'; end if;
  update public.clubs set chat_policy = p_policy where id = p_club and chat_policy is distinct from p_policy;
  if not found then return; end if;
  -- Phones in the chat sync and pick up who can write (no note in the chat: older builds can't show one).
  select id into v_conv from public.conversations where club_id = p_club;
  if v_conv is not null then
    select o_version into v_version from internal.chat_bump(v_conv, false);
    perform internal.chat_signal_change(v_conv, v_version, false);
  end if;
  perform internal.audit(v_user, 'organizer', 'club_chat_policy_set', 'club', p_club::text, jsonb_build_object('policy', p_policy));
end $$;

-- Discover groups: public groups (any kind, so converted communities and new groups alike). Same signature.
drop function if exists public.discover_clubs(uuid, text, integer, text, text);
create function public.discover_clubs(p_district uuid default null, p_query text default null, p_limit integer default 30,
                                      p_country text default null, p_city text default null)
returns table (id uuid, kind text, name text, city_label text, visibility text, join_policy text, member_count bigint, my_state text, avatar_path text, artwork text, tone text)
language sql stable security definer set search_path = pg_catalog, public as $$
  select c.id, c.kind, c.name, c.city_label, c.visibility, c.join_policy,
         (select count(*) from public.club_memberships m where m.club_id = c.id and m.state = 'active'),
         coalesce((select m.state from public.club_memberships m where m.club_id = c.id and m.user_id = auth.uid()), 'none'),
         c.avatar_path, c.artwork, c.tone
    from public.clubs c
   where auth.uid() is not null and c.status = 'active' and c.visibility = 'public'
     and (p_district is null or c.district_id = p_district)
     and (p_country is null or c.country_code = upper(btrim(p_country)))
     and (p_city is null or internal.city_key(c.city_label) = internal.city_key(p_city))
     and (coalesce(p_query, '') = '' or c.name ilike '%' || replace(p_query, '%', '') || '%')
   order by c.name limit least(p_limit, 50);
$$;

-- Group details: the chat policy, and the approval queue's size (its admins) or your own waiting posts.
create or replace function public.club_detail(p_club uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := auth.uid();
  c public.clubs;
  m public.club_memberships;
  o internal.club_ownership_offers;
  v_admin boolean;
begin
  if not authz.can_view_club(p_club, v_user) then return null; end if;
  select * into c from public.clubs where id = p_club;
  select * into m from public.club_memberships where club_id = p_club and user_id = v_user;
  select * into o from internal.club_ownership_offers where club_id = p_club and expires_at > now();
  v_admin := authz.is_organizer(p_club, v_user);
  return jsonb_build_object(
    'id', c.id, 'kind', c.kind, 'name', c.name, 'description', c.description, 'rules', c.rules,
    'visibility', c.visibility, 'join_policy', c.join_policy, 'posting_policy', c.posting_policy, 'chat_policy', c.chat_policy,
    'city_label', c.city_label, 'avatar_path', c.avatar_path, 'cover_path', c.cover_path, 'artwork', c.artwork, 'tone', c.tone, 'status', c.status,
    'region_id', c.region_id,
    'my_role', case when m.state = 'active' then m.role end, 'my_state', coalesce(m.state, 'none'),
    'member_count', (select count(*) from public.club_memberships where club_id = p_club and state = 'active'),
    'pending_requests', case when v_admin then (select count(*) from public.club_memberships where club_id = p_club and state = 'requested') end,
    'pending_posts', case when v_admin then (select count(*) from public.posts where club_id = p_club and status = 'pending') end,
    'my_pending_posts', case when m.state = 'active' then (select count(*) from public.posts where club_id = p_club and status = 'pending' and author_id = v_user) else 0 end,
    'competition_id', (select id from public.competitions where club_id = p_club and status = 'active'),
    'organizers', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'handle', p.handle, 'display_name', p.display_name, 'role', cm.role)), '[]'::jsonb)
                     from public.club_memberships cm join public.profiles p on p.id = cm.user_id
                    where cm.club_id = p_club and cm.state = 'active' and cm.role in ('owner', 'organizer') and p.status = 'active'),
    'ownership_offer', case
      when o.club_id is null then null
      when o.to_user = v_user then jsonb_build_object('to_me', true, 'expires_at', o.expires_at)
      when o.from_user = v_user then jsonb_build_object('to_me', false, 'expires_at', o.expires_at,
                                     'to', (select jsonb_build_object('id', p.id, 'display_name', p.display_name) from public.profiles p where p.id = o.to_user))
      else null end
  );
end $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Posts: approval and posts seen outside the group
-- ---------------------------------------------------------------------------------------------
-- 'pending': a member's post in an approval group, seen only by its author and the group's admins until
-- an admin decides. visible_outside: made in a public group after this change; anyone may see it while
-- the group stays public (older group posts stay members-only). needs_approval: decided when the post is
-- made, so the photo job knows to hold it.
alter table public.posts drop constraint if exists posts_status_check;
alter table public.posts add constraint posts_status_check check (status in ('processing', 'published', 'removed', 'deleted', 'pending'));
alter table public.posts add column if not exists visible_outside boolean not null default false;
alter table public.posts add column if not exists needs_approval boolean not null default false;
create index if not exists posts_pending_idx on public.posts (club_id, created_at) where status = 'pending';
create index if not exists posts_outside_idx on public.posts (published_at desc) where status = 'published' and visible_outside;

create or replace function authz.can_view_post_row(p_author uuid, p_audience text, p_club uuid, p_status text, p_publish_after timestamptz,
                                                   p_viewer uuid, p_visible_outside boolean)
returns boolean language sql stable security definer set search_path = pg_catalog, public, authz as $$
  select case
    when p_viewer is null then false
    when p_author = p_viewer then p_status in ('processing', 'published', 'removed')
    when p_status <> 'published' or p_publish_after > now() then false
    when not authz.is_active_profile(p_author) then false
    when authz.is_blocked(p_author, p_viewer) then false
    when p_audience = 'public' then true
    when p_audience = 'followers' then authz.follows(p_viewer, p_author)
    when p_audience = 'club' then authz.is_active_member(p_club, p_viewer) or (coalesce(p_visible_outside, false) and authz.is_public_group(p_club))
    else false
  end;
$$;

-- The earlier form: group posts stay members-only (the Following feed and older callers).
create or replace function authz.can_view_post_row(p_author uuid, p_audience text, p_club uuid, p_status text, p_publish_after timestamptz, p_viewer uuid)
returns boolean language sql stable security definer set search_path = pg_catalog, public, authz as $$
  select authz.can_view_post_row(p_author, p_audience, p_club, p_status, p_publish_after, p_viewer, false);
$$;

create or replace function authz.can_view_post(p_post uuid, p_viewer uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public, authz as $$
  select coalesce((select authz.can_view_post_row(p.author_id, p.audience, p.club_id, p.status, p.publish_after, p_viewer, p.visible_outside)
                     from public.posts p where p.id = p_post), false);
$$;

alter policy posts_read on public.posts
  using (authz.can_view_post_row(author_id, audience, club_id, status, publish_after, (select auth.uid()), visible_outside));

create or replace function internal.post_row_json(p public.posts, p_viewer uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, public, authz as $$
  select jsonb_build_object(
    'id', p.id, 'audience', p.audience, 'body', p.body, 'status', p.status,
    'author', jsonb_build_object('id', a.id, 'handle', a.handle, 'display_name', a.display_name, 'avatar_path', a.avatar_path),
    'club', case when p.club_id is null then null else (select jsonb_build_object('id', c.id, 'name', c.name, 'kind', c.kind, 'avatar_path', c.avatar_path, 'tone', c.tone,
                                                                                  'visibility', c.visibility) from public.clubs c where c.id = p.club_id) end,
    'visible_outside', p.visible_outside,
    'shared_summary', p.shared_summary,
    'shared_route', p.shared_route,
    'shared_land', case when p.shared_land is not null
                         and exists (select 1 from public.loop_claims lc where lc.id = (p.shared_land ->> 'claim_id')::uuid and lc.status = 'eligible')
                        then p.shared_land - 'publish_after' end,
    'route', case when p.route_course_id is null then null else (select jsonb_build_object('id', c.id, 'name', c.name) from public.courses c where c.id = p.route_course_id and c.status = 'active') end,
    'comments_enabled', p.comments_enabled, 'is_announcement', p.is_announcement,
    'published_at', coalesce(p.published_at, p.created_at), 'edited_at', p.edited_at,
    'reaction_count', (select count(*) from public.reactions r where r.post_id = p.id and not authz.is_blocked(r.user_id, p_viewer)),
    'i_reacted', exists (select 1 from public.reactions r where r.post_id = p.id and r.user_id = p_viewer),
    'comment_count', (select count(*) from public.comments cm where cm.post_id = p.id and cm.status = 'visible' and not authz.is_blocked(cm.author_id, p_viewer)),
    'media', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'path', m.derivative_path, 'alt', m.alt_text, 'width', m.width, 'height', m.height, 'status', m.status) order by m.position)
                         from public.post_media m where m.post_id = p.id and (m.status = 'ready' or p.author_id = p_viewer)), '[]'::jsonb),
    'is_mine', p.author_id = p_viewer
  )
  from public.profiles a where a.id = p.author_id;
$$;

-- A post's page: anyone who may see it; a waiting post also to its author and the group's admins.
create or replace function public.post_detail(p_post uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, public, internal, authz as $$
  select internal.post_row_json(p, auth.uid()) from public.posts p
   where p.id = p_post
     and (authz.can_view_post_row(p.author_id, p.audience, p.club_id, p.status, p.publish_after, auth.uid(), p.visible_outside)
          or (p.status = 'pending' and auth.uid() is not null and (p.author_id = auth.uid() or authz.is_organizer(p.club_id, auth.uid()))));
$$;

-- A group's feed: everything for members; for anyone else, a public group's posts made since this change.
create or replace function public.club_feed(p_club uuid, p_before timestamptz default null, p_before_id uuid default null, p_limit integer default 20)
returns setof jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null or not (authz.is_active_member(p_club, v_user) or authz.is_public_group(p_club)) then return; end if;
  return query
  select internal.post_row_json(p, v_user) || jsonb_build_object('pinned', exists (select 1 from public.club_pins cp where cp.club_id = p_club and cp.post_id = p.id))
    from public.posts p
   where p.club_id = p_club and p.audience = 'club'
     and authz.can_view_post_row(p.author_id, p.audience, p.club_id, p.status, p.publish_after, v_user, p.visible_outside)
     and (p_before is null or (coalesce(p.published_at, p.created_at), p.id) < (p_before, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
   order by (exists (select 1 from public.club_pins cp where cp.club_id = p_club and cp.post_id = p.id)) desc, coalesce(p.published_at, p.created_at) desc, p.id desc
   limit least(p_limit, 50);
end $$;

-- Discover: public posts by discoverable runners in the place asked for (as before), plus posts in public
-- groups based there, made since this change, by runners who appear in Discover.
drop function if exists public.feed_discover(uuid, timestamptz, uuid, integer, text, text);
create function public.feed_discover(p_district uuid default null, p_before timestamptz default null, p_before_id uuid default null,
                                     p_limit integer default 20, p_country text default null, p_city text default null)
returns setof jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null or (p_district is null and p_country is null) then return; end if;
  return query
  select internal.post_row_json(p, v_user)
    from public.posts p join public.profiles a on a.id = p.author_id
    left join public.clubs c on c.id = p.club_id
   where p.status = 'published' and p.publish_after <= now()
     and a.discoverable and a.status = 'active'
     and ((p.audience = 'public'
           and (p_district is null or a.district_id = p_district)
           and (p_country is null or a.country_code = upper(btrim(p_country)))
           and (p_city is null or internal.city_key(a.city_label) = internal.city_key(p_city)))
       or (p.audience = 'club' and p.visible_outside and c.visibility = 'public' and c.status = 'active'
           and (p_district is null or c.district_id = p_district)
           and (p_country is null or c.country_code = upper(btrim(p_country)))
           and (p_city is null or internal.city_key(c.city_label) = internal.city_key(p_city))))
     and not authz.is_blocked(a.id, v_user)
     and not exists (select 1 from public.user_mutes mu where mu.muter_id = v_user and mu.muted_id = p.author_id)
     and (p_before is null or (p.published_at, p.id) < (p_before, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
   order by p.published_at desc, p.id desc
   limit least(p_limit, 50);
end $$;

-- Admins hear about waiting posts at most once every three hours per group (later ones fold into it).
create or replace function internal.club_post_submitted(p_post uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  p public.posts;
  c public.clubs;
  r record;
  v_slot text := floor(extract(epoch from now()) / 10800)::bigint::text;
begin
  select * into p from public.posts where id = p_post and status = 'pending';
  if not found then return; end if;
  select * into c from public.clubs where id = p.club_id;
  for r in select m.user_id from public.club_memberships m
            where m.club_id = p.club_id and m.state = 'active' and m.role in ('owner', 'organizer') and m.user_id <> p.author_id loop
    perform internal.notify(r.user_id, 'club', 'club_post_pending', null, 'club', p.club_id::text,
                            jsonb_build_object('club_name', c.name), 'clubpending:' || p.club_id::text || ':' || v_slot);
  end loop;
end $$;

-- Posting: members of an approval group wait for an admin (admins post right away); posts in a public
-- group can be seen outside it. Signature and answer unchanged ('pending' is new in 'status').
create or replace function public.create_post(p_audience text, p_body text default null, p_club uuid default null, p_activity uuid default null,
  p_share_fields text[] default '{}', p_route_course uuid default null, p_comments_enabled boolean default true, p_media_count integer default 0,
  p_is_announcement boolean default false)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  v_post uuid := gen_random_uuid();
  v_summary jsonb;
  v_act public.activities;
  v_club public.clubs;
  v_publish_after timestamptz := now();
  v_payload jsonb;
  v_slots jsonb := '[]'::jsonb;
  v_handle text;
  v_approval boolean := false;
  v_outside boolean := false;
  v_status text;
  i integer;
begin
  perform internal.enforce_rate_limit(v_user::text, 'post', 10, 3600);
  if p_audience not in ('only_me', 'followers', 'public', 'club') then raise exception 'invalid audience'; end if;
  if coalesce(btrim(p_body), '') = '' and p_activity is null and p_media_count = 0 and p_route_course is null then raise exception 'empty post'; end if;
  if p_media_count < 0 or p_media_count > least(10, internal.config_int('post_max_photos', 5)) then raise exception 'at most % photos', least(10, internal.config_int('post_max_photos', 5)) using errcode = '22023'; end if;
  if p_media_count > 0 and not internal.config_bool('photo_uploads_enabled') then raise exception 'photo uploads are temporarily unavailable' using errcode = 'P0503'; end if;
  if p_audience = 'club' then
    if p_club is null or not authz.is_active_member(p_club, v_user) then raise exception 'not a member' using errcode = '42501'; end if;
    select * into v_club from public.clubs where id = p_club;
    if v_club.posting_policy = 'organizers' and not authz.is_organizer(p_club, v_user) then
      raise exception 'only organizers can post here' using errcode = '42501';
    end if;
    v_approval := v_club.posting_policy = 'approval' and not authz.is_organizer(p_club, v_user);
    v_outside := v_club.visibility = 'public';
  elsif p_club is not null then raise exception 'club given for a non-club audience';
  end if;
  if p_is_announcement and (p_audience <> 'club' or not authz.is_organizer(p_club, v_user)) then raise exception 'only organizers can announce' using errcode = '42501'; end if;

  -- Shared activity fields are copied from the server's own record, never from the client: the route is
  -- trimmed at both ends and outside the runner's private areas, and land comes from the published result.
  if p_activity is not null then
    select * into v_act from public.activities where id = p_activity and user_id = v_user and deleted_at is null;
    if not found then raise exception 'activity not found'; end if;
    v_payload := internal.share_payload(v_act, p_share_fields);
    v_summary := v_payload -> 'summary';
    v_publish_after := greatest(v_publish_after, (v_payload ->> 'publish_after')::timestamptz);
  end if;
  if p_route_course is not null and not exists (select 1 from public.courses where id = p_route_course and status = 'active') then
    raise exception 'route unavailable';
  end if;

  v_status := case when p_media_count > 0 then 'processing' when v_approval then 'pending' else 'published' end;
  insert into public.posts (id, author_id, audience, club_id, body, activity_id, shared_summary, shared_route, shared_land, route_course_id, comments_enabled,
                            is_announcement, status, publish_after, published_at, needs_approval, visible_outside)
  values (v_post, v_user, p_audience, p_club, nullif(btrim(p_body), ''), p_activity, v_summary, v_payload -> 'route', v_payload -> 'land', p_route_course, p_comments_enabled,
          p_is_announcement, v_status, v_publish_after, case when v_status = 'published' then now() end, v_approval, v_outside);

  for i in 0 .. p_media_count - 1 loop
    insert into public.post_media (post_id, owner_id, position, upload_path) values (v_post, v_user, i, v_user || '/' || v_post || '/' || i || '.jpg');
    v_slots := v_slots || jsonb_build_object('position', i, 'bucket', 'media-uploads', 'path', v_user || '/' || v_post || '/' || i || '.jpg');
  end loop;

  -- Mentions never grant access; only users who can already see the post are notified.
  for v_handle in select unnest(regexp_matches(coalesce(p_body, ''), '@([A-Za-z0-9_]{3,24})', 'g')) limit 10 loop
    insert into public.mentions (post_id, mentioned_user_id, author_id)
    select v_post, pr.id, v_user from public.profiles pr where pr.handle = v_handle and pr.status = 'active' and pr.id <> v_user;
  end loop;
  if v_status = 'published' then perform internal.notify_post_mentions(v_post); end if;
  if v_status = 'pending' then perform internal.club_post_submitted(v_post); end if;
  return jsonb_build_object('post_id', v_post, 'upload_slots', v_slots, 'status', v_status);
end $$;

-- The approval queue: all waiting posts for the group's admins, your own for a member.
create or replace function public.club_pending_posts(p_club uuid) returns setof jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := auth.uid();
  v_admin boolean;
begin
  if v_user is null or not authz.is_active_member(p_club, v_user) then return; end if;
  v_admin := authz.is_organizer(p_club, v_user);
  return query
  select internal.post_row_json(p, v_user) || jsonb_build_object('submitted_at', p.created_at)
    from public.posts p
   where p.club_id = p_club and p.status = 'pending' and (v_admin or p.author_id = v_user)
   order by p.created_at, p.id
   limit 100;
end $$;

-- An admin approves (it reaches feeds as usual) or declines (removed, with a reason the author sees).
create or replace function public.decide_club_post(p_post uuid, p_approve boolean, p_reason text default null) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  p public.posts;
  v_name text;
  v_reason text := left(nullif(btrim(coalesce(p_reason, '')), ''), 200);
begin
  select * into p from public.posts where id = p_post for update;
  if not found or p.club_id is null or not authz.is_organizer(p.club_id, v_user) then raise exception 'admins only' using errcode = '42501'; end if;
  if p.status <> 'pending' then
    raise exception 'not_pending' using errcode = 'P0409', detail = 'This post is no longer waiting for approval.';
  end if;
  select name into v_name from public.clubs where id = p.club_id;
  if coalesce(p_approve, false) then
    update public.posts set status = 'published', published_at = now() where id = p_post;
    perform internal.notify_post_mentions(p_post);
  else
    update public.posts set status = 'deleted', removed_reason = v_reason where id = p_post;
    perform internal.enqueue_job('media', 'delete_post_media', jsonb_build_object('post_id', p_post), 'media-del:' || p_post);
    perform internal.notify(p.author_id, 'club', 'club_post_declined', null, 'club', p.club_id::text,
                            jsonb_build_object('club_name', v_name, 'reason', v_reason), 'clubdecl:' || p_post::text);
  end if;
  perform internal.audit(v_user, 'organizer', case when p_approve then 'club_post_approved' else 'club_post_declined' end, 'post', p_post::text,
                         jsonb_build_object('club', p.club_id, 'reason', v_reason));
end $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Stories
-- ---------------------------------------------------------------------------------------------
-- Posted by hand only. A photo (the run sticker and caption are drawn into it on the phone), seen by
-- accepted followers or only those on the author's list, for story_hours. Heart rate is never stored: only
-- whether the picture shows one (has_heart_rate, for analytics). view_count is kept when views go.
create table public.stories (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles (id) on delete cascade,
  audience text not null check (audience in ('followers', 'list')),
  media_path text not null unique,
  width integer check (width between 1 and 4096),
  height integer check (height between 1 and 4096),
  caption text check (char_length(caption) <= 500),
  activity_id uuid references public.activities (id) on delete set null,
  has_heart_rate boolean not null default false,
  -- processing: reserved, then uploaded (uploaded_at) and being checked; published: others may see it.
  status text not null default 'processing' check (status in ('processing', 'published', 'removed', 'deleted', 'expired')),
  uploaded_at timestamptz,
  published_at timestamptz,
  view_count integer not null default 0,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  held_case_id uuid references public.moderation_cases (id) on delete set null
);
create index stories_author_idx on public.stories (author_id, created_at desc);
create index stories_live_idx on public.stories (expires_at) where status in ('processing', 'published');

create table public.story_views (
  story_id uuid not null references public.stories (id) on delete cascade,
  viewer_id uuid not null references public.profiles (id) on delete cascade,
  viewed_at timestamptz not null default now(),
  primary key (story_id, viewer_id)
);
create index story_views_viewer_idx on public.story_views (viewer_id);

-- "My list": the followers who see the stories an author shares with it.
create table public.story_list_members (
  owner_id uuid not null references public.profiles (id) on delete cascade,
  member_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (owner_id, member_id),
  check (owner_id <> member_id)
);
create index story_list_members_member_idx on public.story_list_members (member_id);

-- "Mute their stories": hides one person's stories from your row (muting the person hides them too).
create table public.story_mutes (
  muter_id uuid not null references public.profiles (id) on delete cascade,
  muted_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (muter_id, muted_id),
  check (muter_id <> muted_id)
);

-- Pictures of reported stories are kept for the case (until 90 days after it closes), even after the
-- story ends or the account goes. Paths listed here are never removed by the other clean-ups.
create table internal.story_held_media (
  path text primary key,
  case_id uuid not null references public.moderation_cases (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index story_held_media_case_idx on internal.story_held_media (case_id);

-- Reached only through the RPCs below.
alter table public.stories enable row level security;
alter table public.story_views enable row level security;
alter table public.story_list_members enable row level security;
alter table public.story_mutes enable row level security;
revoke all on public.stories, public.story_views, public.story_list_members, public.story_mutes from anon, authenticated;
grant all on public.stories, public.story_views, public.story_list_members, public.story_mutes to service_role;

alter table public.moderation_cases drop constraint if exists moderation_cases_object_type_check;
alter table public.moderation_cases add constraint moderation_cases_object_type_check
  check (object_type in ('post', 'comment', 'profile', 'message', 'club', 'route', 'area', 'media', 'story'));
alter table public.reports drop constraint if exists reports_object_type_check;
alter table public.reports add constraint reports_object_type_check
  check (object_type in ('post', 'comment', 'profile', 'message', 'club', 'route', 'area', 'media', 'story'));

insert into public.app_config (key, value, description, is_public) values
  ('stories_enabled', 'true'::jsonb, 'Stories: posting and replying.', true),
  ('story_hours', '24'::jsonb, 'Hours a new story stays up.', true),
  ('stories_per_day', '20'::jsonb, 'Most stories one runner can post in 24 hours.', true),
  ('story_caption_max', '200'::jsonb, 'Longest story caption (characters).', true)
on conflict (key) do nothing;

-- Who sees a story: its author while it is up; accepted followers (pending requests don't count), or
-- only those on the author's list; never across a block, after it ends, or while the author is suspended
-- or deleted.
create or replace function authz.story_visible(p_author uuid, p_audience text, p_status text, p_expires_at timestamptz, p_viewer uuid)
returns boolean language sql stable security definer set search_path = pg_catalog, public, authz as $$
  select case
    when p_viewer is null then false
    when p_author = p_viewer then p_status in ('processing', 'published') and p_expires_at > now()
    when p_status <> 'published' or p_expires_at <= now() then false
    when not authz.is_active_profile(p_author) then false
    when authz.is_blocked(p_author, p_viewer) then false
    when not authz.follows(p_viewer, p_author) then false
    when p_audience = 'list' then exists (select 1 from public.story_list_members l where l.owner_id = p_author and l.member_id = p_viewer)
    else p_audience = 'followers'
  end;
$$;

create or replace function authz.can_view_story(p_story uuid, p_viewer uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public, authz as $$
  select coalesce((select authz.story_visible(s.author_id, s.audience, s.status, s.expires_at, p_viewer) from public.stories s where s.id = p_story), false);
$$;

-- Storage: `story-media/<author>/<story>.jpg`. The author uploads once to a reservation of the last hour;
-- people who may see the story read it through short-lived signed links; moderators read held pictures.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('story-media', 'story-media', false, 10485760, array['image/jpeg'])
on conflict (id) do nothing;

create or replace function authz.story_upload_allowed(p_name text, p_user uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public as $$
  select p_user is not null and exists (
    select 1 from public.stories s
     where s.media_path = p_name and s.author_id = p_user and s.status = 'processing' and s.uploaded_at is null
       and s.created_at > now() - interval '1 hour');
$$;

create or replace function authz.story_media_readable(p_name text, p_user uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public, internal, authz as $$
  select p_user is not null and (
    exists (select 1 from public.stories s where s.media_path = p_name and authz.story_visible(s.author_id, s.audience, s.status, s.expires_at, p_user))
    or (exists (select 1 from internal.story_held_media h where h.path = p_name) and authz.has_role(p_user, 'moderator')));
$$;

drop policy if exists story_media_insert on storage.objects;
create policy story_media_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'story-media' and authz.story_upload_allowed(name, (select auth.uid())));
drop policy if exists story_media_update on storage.objects;
create policy story_media_update on storage.objects for update to authenticated
  using (bucket_id = 'story-media' and authz.story_upload_allowed(name, (select auth.uid())))
  with check (bucket_id = 'story-media' and authz.story_upload_allowed(name, (select auth.uid())));
drop policy if exists story_media_select on storage.objects;
create policy story_media_select on storage.objects for select to authenticated
  using (bucket_id = 'story-media' and authz.story_media_readable(name, (select auth.uid())));

-- 0 when nothing was uploaded (a missing file must not read as "unknown size").
create or replace function internal.story_object_size(p_path text) returns bigint
language sql stable security definer set search_path = pg_catalog, storage as $$
  select coalesce((select (o.metadata ->> 'size')::bigint from storage.objects o where o.bucket_id = 'story-media' and o.name = p_path), 0);
$$;

-- The same fix for chat: a photo or video that was never uploaded now stops the send ("upload_missing")
-- instead of reaching the media check as a file that isn't there.
create or replace function internal.chat_object_size(p_path text) returns bigint
language sql stable security definer set search_path = pg_catalog, storage as $$
  select coalesce((select (o.metadata ->> 'size')::bigint from storage.objects o where o.bucket_id = 'chat-media' and o.name = p_path), 0);
$$;

-- Pictures to delete, leaving those held for a moderation case.
create or replace function internal.story_drop_media(p_paths text[]) returns integer
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_paths text[];
begin
  select coalesce(array_agg(distinct p), '{}') into v_paths from unnest(coalesce(p_paths, '{}')) p
   where p is not null and not exists (select 1 from internal.story_held_media h where h.path = p);
  if cardinality(v_paths) > 0 then
    perform internal.enqueue_job('media', 'delete_story_media', jsonb_build_object('paths', to_jsonb(v_paths)), null, now());
  end if;
  return cardinality(v_paths);
end $$;

-- Why the viewer can't reply to an author's stories (null when they can).
create or replace function internal.story_reply_block(p_author uuid, p_viewer uuid) returns text
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  c public.conversations;
begin
  if p_viewer is null or p_author is null or p_author = p_viewer then return 'forbidden'; end if;
  if not internal.config_bool('messaging_enabled') or not internal.config_bool('stories_enabled') then return 'messaging_suspended'; end if;
  if not authz.is_active_profile(p_viewer) or authz.is_blocked(p_author, p_viewer) then return 'forbidden'; end if;
  select * into c from public.conversations where kind = 'dm' and member_a = least(p_author, p_viewer) and member_b = greatest(p_author, p_viewer);
  if found then
    -- A chat they already have: the reply goes there (like any message in it).
    if c.frozen then return 'closed'; end if;
    if c.request_from = p_viewer then return 'request_pending'; end if;
    return null;
  end if;
  -- No chat yet: an author who takes no new messages takes no replies either.
  if coalesce((select s.messages_from from public.user_settings s where s.user_id = p_author), 'mutual') = 'nobody' then return 'replies_off'; end if;
  return null;
end $$;

/**
 * The stories row: people whose stories you may see, with how many you haven't seen and the newest
 * time; your own first, then unseen first, then newest. People you follow only; muted ones left out.
 */
create or replace function public.stories_row()
returns table (author_id uuid, handle text, display_name text, avatar_path text, story_count integer, unseen_count integer, newest_at timestamptz, is_me boolean)
language sql stable security definer set search_path = pg_catalog, public, authz as $$
  select x.author_id, x.handle, x.display_name, x.avatar_path, x.story_count, x.unseen_count, x.newest_at, x.is_me
    from (
      select s.author_id, p.handle::text as handle, p.display_name, p.avatar_path,
             count(*)::integer as story_count,
             (count(*) filter (where s.author_id <> auth.uid()
                                 and not exists (select 1 from public.story_views v where v.story_id = s.id and v.viewer_id = auth.uid())))::integer as unseen_count,
             max(coalesce(s.published_at, s.created_at)) as newest_at,
             s.author_id = auth.uid() as is_me
        from public.stories s join public.profiles p on p.id = s.author_id
       where auth.uid() is not null
         and s.status in ('processing', 'published') and s.expires_at > now()
         and ((s.author_id = auth.uid() and (s.status = 'published' or s.uploaded_at is not null))
           or (s.author_id in (select f.followee_id from public.follows f where f.follower_id = auth.uid() and f.state = 'accepted')
               and authz.story_visible(s.author_id, s.audience, s.status, s.expires_at, auth.uid())
               and not exists (select 1 from public.user_mutes mu where mu.muter_id = auth.uid() and mu.muted_id = s.author_id)
               and not exists (select 1 from public.story_mutes sm where sm.muter_id = auth.uid() and sm.muted_id = s.author_id)))
       group by s.author_id, p.handle, p.display_name, p.avatar_path) x
   order by x.is_me desc, (x.unseen_count > 0) desc, x.newest_at desc, x.author_id
   limit 100;
$$;

/**
 * One person's stories that you may see, oldest first, with whether you have seen each. Your own also
 * carry their audience, state and view count. Pictures are read through signed links (storage checks
 * story_media_readable).
 */
create or replace function public.stories_of(p_author uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := auth.uid();
  v_mine boolean := p_author = auth.uid();
  v_items jsonb;
begin
  if v_user is null or p_author is null then return null; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.id, 'path', s.media_path, 'width', s.width, 'height', s.height, 'caption', s.caption,
           'created_at', coalesce(s.published_at, s.created_at), 'expires_at', s.expires_at,
           'seen', v_mine or exists (select 1 from public.story_views v where v.story_id = s.id and v.viewer_id = v_user),
           'with_run', s.activity_id is not null,
           'audience', case when v_mine then s.audience end,
           'status', case when v_mine then s.status end,
           'view_count', case when v_mine then s.view_count end)
         order by coalesce(s.published_at, s.created_at), s.id), '[]'::jsonb)
    into v_items
    from public.stories s
   where s.author_id = p_author
     and authz.story_visible(s.author_id, s.audience, s.status, s.expires_at, v_user)
     and (s.status = 'published' or s.uploaded_at is not null);
  return jsonb_build_object(
    'author', (select jsonb_build_object('id', p.id, 'handle', p.handle, 'display_name', p.display_name, 'avatar_path', p.avatar_path)
                 from public.profiles p where p.id = p_author and (p.status = 'active' or v_mine)),
    'is_me', v_mine,
    'reply_block', case when v_mine then null else internal.story_reply_block(p_author, v_user) end,
    'muted', exists (select 1 from public.story_mutes sm where sm.muter_id = v_user and sm.muted_id = p_author),
    'stories', v_items);
end $$;

/**
 * Reserves a story and returns where to upload its picture (story-media, `<author>/<story>.jpg`). The phone
 * draws the photo, sticker and caption into one JPEG; the caption is kept as text too (for reports and the
 * owner's export). Stories go out as soon as they are posted (no publication delay).
 */
create or replace function public.story_prepare_upload(p_audience text, p_activity_id uuid default null, p_caption text default null,
  p_has_heart_rate boolean default false, p_width integer default null, p_height integer default null) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_user uuid := internal.require_user();
  v_id uuid := gen_random_uuid();
  v_path text;
  v_caption text := nullif(btrim(coalesce(p_caption, '')), '');
  v_max integer := internal.config_int('story_caption_max', 200);
  v_per_day integer := internal.config_int('stories_per_day', 20);
begin
  if not internal.config_bool('stories_enabled') or not internal.config_bool('photo_uploads_enabled') then
    raise exception 'feature_paused' using errcode = '55000', detail = 'stories_enabled', hint = 'This is switched off for now. Please try again later.';
  end if;
  if p_audience is null or p_audience not in ('followers', 'list') then raise exception 'invalid audience' using errcode = '22023'; end if;
  if char_length(coalesce(v_caption, '')) > least(v_max, 500) then
    raise exception 'caption_too_long' using errcode = '22023', detail = format('Captions can be up to %s characters.', least(v_max, 500));
  end if;
  if p_width is null or p_height is null or p_width not between 1 and 4096 or p_height not between 1 and 4096 then
    raise exception 'invalid size' using errcode = '22023';
  end if;
  if p_activity_id is not null and not exists (select 1 from public.activities a where a.id = p_activity_id and a.user_id = v_user and a.deleted_at is null) then
    raise exception 'activity not found' using errcode = 'P0002';
  end if;
  if (select count(*) from public.stories where author_id = v_user and uploaded_at is not null and created_at > now() - interval '24 hours') >= v_per_day then
    raise exception 'story_limit' using errcode = 'P0429', detail = format('You can post up to %s stories a day.', v_per_day);
  end if;
  if (select count(*) from public.stories where author_id = v_user and uploaded_at is null and status = 'processing' and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'rate limit exceeded for story_upload' using errcode = 'P0429';
  end if;
  v_path := v_user::text || '/' || v_id::text || '.jpg';
  insert into public.stories (id, author_id, audience, media_path, width, height, caption, activity_id, has_heart_rate, expires_at)
  values (v_id, v_user, p_audience, v_path, p_width, p_height, v_caption, p_activity_id, coalesce(p_has_heart_rate, false),
          now() + make_interval(hours => greatest(1, least(internal.config_int('story_hours', 24), 48))));
  return jsonb_build_object('story_id', v_id, 'bucket', 'story-media', 'path', v_path);
end $$;

-- The upload finished: the server checks the picture (metadata removed) and then it shows.
create or replace function public.story_publish(p_story uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_user uuid := internal.require_user();
  s public.stories;
  v_size bigint;
begin
  select * into s from public.stories where id = p_story and author_id = v_user for update;
  if not found then raise exception 'story not found' using errcode = 'P0002'; end if;
  if s.uploaded_at is not null then return jsonb_build_object('story_id', s.id, 'status', s.status); end if;
  if s.status <> 'processing' then raise exception 'story not awaiting upload' using errcode = '22023'; end if;
  v_size := internal.story_object_size(s.media_path);
  if v_size = 0 then raise exception 'upload_missing' using errcode = '22023', detail = 'The upload did not finish. Try posting it again.'; end if;
  if v_size > 10485760 then raise exception 'too_large' using errcode = '22023'; end if;
  update public.stories
     set uploaded_at = now(), expires_at = now() + make_interval(hours => greatest(1, least(internal.config_int('story_hours', 24), 48)))
   where id = p_story;
  perform internal.enqueue_job('media', 'process_story_media', jsonb_build_object('story_id', p_story), 'storymedia:' || p_story::text, now());
  perform internal.kick_job_runner();
  return jsonb_build_object('story_id', s.id, 'status', 'processing');
end $$;

-- The picture job's answer: published (others see it now) or turned away (removed with its picture).
create or replace function internal.story_media_result(p_story uuid, p_ok boolean, p_width integer default null, p_height integer default null) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  s public.stories;
begin
  if p_ok then
    update public.stories set status = 'published', published_at = now(), width = coalesce(p_width, width), height = coalesce(p_height, height)
     where id = p_story and status = 'processing' and expires_at > now() returning * into s;
  else
    update public.stories set status = 'deleted' where id = p_story and status = 'processing' returning * into s;
    if found then perform internal.story_drop_media(array[s.media_path]); end if;
  end if;
end $$;

-- Seen by: once per person, never the author's own looks.
create or replace function public.story_view(p_story uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  s public.stories;
begin
  select * into s from public.stories where id = p_story;
  if not found or not authz.story_visible(s.author_id, s.audience, s.status, s.expires_at, v_user) then raise exception 'story_unavailable' using errcode = '42501'; end if;
  if s.author_id = v_user then return; end if;
  insert into public.story_views (story_id, viewer_id) values (p_story, v_user) on conflict do nothing;
  if found then update public.stories set view_count = view_count + 1 where id = p_story; end if;
end $$;

-- Who has seen your story (yours only; people you blocked since are left out).
create or replace function public.story_viewers(p_story uuid)
returns table (user_id uuid, handle text, display_name text, avatar_path text, viewed_at timestamptz)
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null or not exists (select 1 from public.stories s where s.id = p_story and s.author_id = v_user) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
  select p.id, p.handle::text, p.display_name, p.avatar_path, v.viewed_at
    from public.story_views v join public.profiles p on p.id = v.viewer_id
   where v.story_id = p_story and p.status = 'active' and not authz.is_blocked(p.id, v_user)
   order by v.viewed_at desc, p.id
   limit 1000;
end $$;

-- The author takes a story down now; its picture goes unless a moderation case holds it.
create or replace function public.story_delete(p_story uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_user uuid := internal.require_user();
  s public.stories;
begin
  update public.stories set status = 'deleted' where id = p_story and author_id = v_user and status in ('processing', 'published') returning * into s;
  if not found then return; end if;
  delete from public.story_views where story_id = p_story;
  perform internal.story_drop_media(array[s.media_path]);
end $$;

-- Report a story: opens or joins a moderation case, keeps what it showed as evidence and holds its picture.
create or replace function public.story_report(p_story uuid, p_category text, p_details text default null) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  s public.stories;
  v_case uuid;
  v_report uuid;
begin
  select * into s from public.stories where id = p_story;
  if not found or s.author_id = v_user or not authz.story_visible(s.author_id, s.audience, s.status, s.expires_at, v_user) then
    raise exception 'story_unavailable' using errcode = '42501';
  end if;
  perform internal.enforce_rate_limit(v_user::text, 'report', 20, 86400);
  v_case := internal.open_moderation_case('story', s.id::text, p_category, s.author_id);
  insert into internal.moderation_evidence (case_id, evidence)
  values (v_case, jsonb_build_object('story', jsonb_build_object(
            'id', s.id, 'author_id', s.author_id, 'audience', s.audience, 'caption', s.caption, 'path', s.media_path,
            'with_run', s.activity_id is not null, 'created_at', s.created_at, 'published_at', s.published_at, 'expires_at', s.expires_at)))
  on conflict do nothing;
  -- A hold from a case that has closed moves to this one.
  insert into internal.story_held_media (path, case_id) values (s.media_path, v_case)
  on conflict (path) do update set case_id = excluded.case_id, created_at = now()
   where exists (select 1 from public.moderation_cases mc where mc.id = internal.story_held_media.case_id and mc.resolved_at is not null);
  update public.stories set held_case_id = v_case where id = s.id and held_case_id is distinct from v_case;
  insert into public.reports (reporter_id, object_type, object_id, category, details, case_id)
  values (v_user, 'story', s.id::text, p_category, left(p_details, 1000), v_case) returning id into v_report;
  return v_report;
end $$;

-- My list: who is on it, and whether each still follows you (only followers see list stories).
create or replace function public.story_list()
returns table (user_id uuid, handle text, display_name text, avatar_path text, added_at timestamptz, follows_me boolean)
language sql stable security definer set search_path = pg_catalog, public, authz as $$
  select p.id, p.handle::text, p.display_name, p.avatar_path, l.created_at, authz.follows(p.id, auth.uid())
    from public.story_list_members l join public.profiles p on p.id = l.member_id
   where l.owner_id = auth.uid() and p.status = 'active'
   order by p.display_name, p.id;
$$;

create or replace function public.story_list_set(p_user uuid, p_on boolean) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
begin
  if p_user is null or p_user = v_user then raise exception 'self' using errcode = '22023'; end if;
  if coalesce(p_on, false) then
    if not authz.follows(p_user, v_user) or authz.is_blocked(p_user, v_user) then
      raise exception 'not_a_follower' using errcode = '22023', detail = 'Only people who follow you can be on your list.';
    end if;
    if (select count(*) from public.story_list_members where owner_id = v_user) >= 1000 then
      raise exception 'list_full' using errcode = '22023', detail = 'Your list can have up to 1,000 people.';
    end if;
    insert into public.story_list_members (owner_id, member_id) values (v_user, p_user) on conflict do nothing;
  else
    delete from public.story_list_members where owner_id = v_user and member_id = p_user;
  end if;
end $$;

-- Mute or unmute one person's stories (they aren't told).
create or replace function public.story_mute_set(p_user uuid, p_muted boolean) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_user uuid := internal.require_user();
begin
  if p_user is null or p_user = v_user then raise exception 'self' using errcode = '22023'; end if;
  if coalesce(p_muted, false) then
    insert into public.story_mutes (muter_id, muted_id) values (v_user, p_user) on conflict do nothing;
  else
    delete from public.story_mutes where muter_id = v_user and muted_id = p_user;
  end if;
end $$;

-- Stories past their time end: views go (the count stays) and pictures are deleted unless held.
create or replace function internal.expire_stories() returns integer
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_ids uuid[];
  v_paths text[];
begin
  with due as (
    update public.stories set status = 'expired' where status in ('processing', 'published') and expires_at <= now()
    returning id, media_path)
  select coalesce(array_agg(id), '{}'), coalesce(array_agg(media_path), '{}') into v_ids, v_paths from due;
  if cardinality(v_ids) = 0 then return 0; end if;
  delete from public.story_views where story_id = any (v_ids);
  perform internal.story_drop_media(v_paths);
  return cardinality(v_ids);
end $$;

-- Daily: holds released 90 days after their case closes (their pictures go if the story is over), and the
-- rows of stories that ended more than 30 days ago (their captions) unless a case still holds them.
create or replace function internal.story_purge() returns integer
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_released text[];
  v_rows integer;
begin
  with released as (
    delete from internal.story_held_media h using public.moderation_cases c
     where c.id = h.case_id and c.resolved_at < now() - interval '90 days'
    returning h.path)
  select coalesce(array_agg(r.path), '{}') into v_released from released r
   where not exists (select 1 from public.stories s where s.media_path = r.path and s.status in ('processing', 'published'));
  perform internal.story_drop_media(v_released);
  delete from public.stories s
   where s.status in ('expired', 'deleted', 'removed') and s.expires_at < now() - interval '30 days'
     and not exists (select 1 from internal.story_held_media h where h.path = s.media_path);
  get diagnostics v_rows = row_count;
  return v_rows + cardinality(v_released);
end $$;

-- Account deletion: the runner's stories, views, list and mutes go; returns pictures to delete (held ones stay).
create or replace function internal.story_erase_user(p_user uuid) returns text[]
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_paths text[];
begin
  select coalesce(array_agg(s.media_path), '{}') into v_paths from public.stories s
   where s.author_id = p_user and not exists (select 1 from internal.story_held_media h where h.path = s.media_path);
  delete from public.stories where author_id = p_user;
  delete from public.story_views where viewer_id = p_user;
  delete from public.story_list_members where owner_id = p_user or member_id = p_user;
  delete from public.story_mutes where muter_id = p_user or muted_id = p_user;
  return v_paths;
end $$;

-- Stories never go through the generic report path: story_report keeps the picture for the case.
create or replace function public.submit_report(p_object_type text, p_object_id text, p_category text, p_details text default null) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_user uuid := internal.require_user();
  v_subject uuid;
  v_case uuid;
  v_report uuid;
begin
  perform internal.enforce_rate_limit(v_user::text, 'report', 20, 86400);
  if p_object_type = 'message' then raise exception 'report messages through the chat endpoint so evidence can be captured'; end if;
  if p_object_type = 'story' then raise exception 'report stories through story_report so the picture is kept'; end if;
  v_subject := case p_object_type
    when 'post' then (select author_id from public.posts where id = p_object_id::uuid)
    when 'comment' then (select author_id from public.comments where id = p_object_id::uuid)
    when 'profile' then p_object_id::uuid
    when 'club' then (select created_by from public.clubs where id = p_object_id::uuid)
    when 'route' then (select creator_id from public.courses where id = p_object_id::uuid)
    else null end;
  v_case := internal.open_moderation_case(p_object_type, p_object_id, p_category, v_subject);
  insert into public.reports (reporter_id, object_type, object_id, category, details, case_id)
  values (v_user, p_object_type, p_object_id, p_category, left(p_details, 1000), v_case) returning id into v_report;
  return v_report;
end $$;

-- Every five minutes where pg_cron runs (reads never show an expired story either way).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('loopfield-stories', '*/5 * * * *', 'select internal.expire_stories()');
  end if;
end $$;

create or replace function internal.purge_expired() returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_evidence integer;
  v_chat integer;
  v_stories integer;
begin
  -- Raw competitive evidence: through the season plus 30 days after settlement (PRD §11).
  with due as (
    select a.id from public.activities a
      left join public.seasons s on s.id = a.season_id
     where a.raw_evidence_purged_at is null
       and ((s.id is not null and s.settled_at is not null and s.settled_at + interval '30 days' < now())
         or (s.id is null and a.ended_at + interval '30 days' < now()))
       and not exists (select 1 from public.integrity_cases ic where ic.status <> 'resolved'
                        and ic.object_id in (select id from public.loop_claims where activity_id = a.id union select id from public.speed_attempts where activity_id = a.id))
     limit 500)
  select count(*) into v_evidence from due;
  if v_evidence > 0 then
    perform internal.enqueue_job('maintenance', 'purge_raw_evidence', '{}', 'purge-evidence', now());
  end if;
  delete from internal.rate_limits where window_start < now() - interval '2 days';
  delete from internal.webhook_events where received_at < now() - interval '30 days';
  delete from internal.jobs where status = 'succeeded' and finished_at < now() - interval '14 days';
  delete from public.notifications where created_at < now() - interval '180 days';
  delete from internal.email_outbox where created_at < now() - interval '180 days';
  -- Held chat and story media are released first (they look their case up), then the evidence goes.
  v_chat := internal.chat_purge();
  v_stories := internal.story_purge();
  delete from internal.moderation_evidence e using public.moderation_cases c
   where c.id = e.case_id and c.resolved_at < now() - interval '90 days';
  update public.data_exports set status = 'expired' where status = 'ready' and expires_at < now();
  return jsonb_build_object('evidence_candidates', v_evidence, 'chat_files', v_chat, 'stories', v_stories);
end $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Chat: story replies and message requests, admins-only group chats, big groups
-- ---------------------------------------------------------------------------------------------
-- request_from: a DM opened by a story reply that the DM rule would not have allowed. The replier can't
-- send more until the other person replies or accepts. story_id: the story a reply answers (kept after the
-- story is gone, so the chat can say it is no longer available).
alter table public.conversations add column if not exists request_from uuid references public.profiles (id) on delete set null;
alter table public.chat_messages add column if not exists story_id uuid;
create index if not exists chat_messages_story_idx on public.chat_messages (story_id) where story_id is not null;

insert into internal.rate_limit_catalog (action, label, default_limit, window_seconds, sort) values
  ('story_reply', 'Story replies (an hour)', 60, 3600, 131)
on conflict (action) do nothing;
update internal.config_registry
   set allowed = (select array_agg(action order by sort) from internal.rate_limit_catalog)
 where key = 'rate_limits';

-- The rules every chat action shares (unchanged from before).
create or replace function internal.chat_base_block(p_conversation uuid, p_user uuid) returns text
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  c public.conversations;
  v_other uuid;
begin
  select * into c from public.conversations where id = p_conversation;
  if not found or not authz.chat_can_read(p_conversation, p_user) then return 'forbidden'; end if;
  if not internal.config_bool('messaging_enabled') then return 'messaging_suspended'; end if;
  if c.kind = 'dm' then
    v_other := case when c.member_a = p_user then c.member_b else c.member_a end;
    if authz.is_blocked(p_user, v_other) then return 'blocked'; end if;
    if c.frozen then return 'closed'; end if;
    if not exists (select 1 from public.profiles where id = v_other and status = 'active') then return 'unavailable'; end if;
  elsif c.frozen or not exists (select 1 from public.clubs where id = c.club_id and status = 'active') then
    return 'closed';
  end if;
  return null;
end $$;

-- Sending: also waits for a message request to be answered, and keeps admins-only group chats to admins.
create or replace function internal.chat_send_block(p_conversation uuid, p_user uuid) returns text
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_block text := internal.chat_base_block(p_conversation, p_user);
  c public.conversations;
begin
  if v_block is not null then return v_block; end if;
  select * into c from public.conversations where id = p_conversation;
  if c.kind = 'dm' and c.request_from = p_user then return 'request_pending'; end if;
  if c.kind = 'group' and exists (select 1 from public.clubs cl where cl.id = c.club_id and cl.chat_policy = 'organizers')
     and not authz.is_organizer(c.club_id, p_user) then
    return 'admins_only';
  end if;
  return null;
end $$;

-- Reactions follow the shared rules: members of an admins-only chat still react; a pending request can't.
create or replace function public.chat_react(p_message uuid, p_emoji text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_user uuid := internal.require_user();
  m public.chat_messages;
  v_emoji text := nullif(btrim(coalesce(p_emoji, '')), '');
  v_block text;
  v_changed integer;
  v_version bigint;
begin
  select * into m from public.chat_messages where id = p_message;
  if not found then raise exception 'forbidden' using errcode = '42501'; end if;
  v_block := internal.chat_base_block(m.conversation_id, v_user);
  if v_block is null and exists (select 1 from public.conversations c where c.id = m.conversation_id and c.request_from = v_user) then v_block := 'request_pending'; end if;
  if v_block is not null then raise exception '%', v_block using errcode = case when v_block = 'messaging_suspended' then '55000' else '42501' end; end if;
  if m.kind <> 'user' or m.deleted_at is not null then raise exception 'message_deleted' using errcode = '22023'; end if;
  if v_emoji is not null and (char_length(v_emoji) > 16 or v_emoji ~ '[\x01-\x7F]') then raise exception 'invalid_reaction' using errcode = '22023'; end if;
  perform internal.enforce_rate_limit(v_user::text, 'chat_reaction', 120, 3600);
  if v_emoji is null then
    delete from public.chat_reactions where message_id = p_message and user_id = v_user;
  else
    insert into public.chat_reactions (message_id, user_id, emoji) values (p_message, v_user, v_emoji)
    on conflict (message_id, user_id) do update set emoji = excluded.emoji, created_at = now()
     where public.chat_reactions.emoji is distinct from excluded.emoji;
  end if;
  get diagnostics v_changed = row_count;
  if v_changed > 0 then
    select o_version into v_version from internal.chat_bump(m.conversation_id, false);
    update public.chat_messages set version = v_version where id = p_message returning * into m;
    perform internal.chat_signal_change(m.conversation_id, v_version, false);
  end if;
  return internal.chat_message_json(m, v_user);
end $$;

-- Sending answers a message request waiting for you (replying accepts it).
create or replace function public.chat_send(p_conversation uuid, p_client_id uuid, p_body text default null, p_reply_to uuid default null,
  p_thread_root uuid default null, p_attachments uuid[] default '{}', p_mentions uuid[] default '{}') returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  v_block text;
  c public.conversations;
  m public.chat_messages;
  v_root public.chat_messages;
  v_body text := nullif(btrim(coalesce(p_body, '')), '');
  v_att uuid[] := coalesce(p_attachments, '{}');
  v_mentions uuid[] := '{}';
  v_kinds text[];
  v_max integer := internal.config_int('chat_max_chars', 2000);
  v_seq bigint;
  v_version bigint;
begin
  if p_client_id is null then raise exception 'client_id required' using errcode = '22023'; end if;
  select * into m from public.chat_messages where sender_id = v_user and client_id = p_client_id;
  if found then return internal.chat_message_json(m, v_user); end if;
  v_block := internal.chat_send_block(p_conversation, v_user);
  if v_block is not null then raise exception '%', v_block using errcode = case when v_block = 'messaging_suspended' then '55000' else '42501' end; end if;
  perform internal.enforce_rate_limit(v_user::text, 'chat_message', 30, 60);
  if v_body is null and cardinality(v_att) = 0 then raise exception 'empty_message' using errcode = '22023'; end if;
  if char_length(coalesce(v_body, '')) > v_max then
    raise exception 'message_too_long' using errcode = '22023', detail = format('Messages can be up to %s characters.', v_max);
  end if;
  if cardinality(v_att) > internal.config_int('chat_max_attachments', 10) then
    raise exception 'too_many_attachments' using errcode = '22023', detail = format('Send up to %s photos or videos at a time.', internal.config_int('chat_max_attachments', 10));
  end if;
  select * into c from public.conversations where id = p_conversation;
  if p_reply_to is not null and not exists (select 1 from public.chat_messages where id = p_reply_to and conversation_id = p_conversation) then
    raise exception 'reply_not_found' using errcode = 'P0002';
  end if;
  if p_thread_root is not null then
    select * into v_root from public.chat_messages where id = p_thread_root and conversation_id = p_conversation;
    if not found or v_root.thread_root_id is not null or v_root.kind <> 'user' then raise exception 'thread_not_found' using errcode = 'P0002'; end if;
    if v_root.deleted_at is not null then raise exception 'thread_closed' using errcode = '22023', detail = 'The first message of this thread was deleted.'; end if;
  end if;
  if cardinality(v_att) > 0 then
    if (select count(*) from public.chat_attachments a
         where a.id = any (v_att) and a.uploader_id = v_user and a.conversation_id = p_conversation and a.status = 'pending' and a.message_id is null)
       <> cardinality(v_att) then
      raise exception 'attachment_not_found' using errcode = 'P0002';
    end if;
    if exists (select 1 from public.chat_attachments a where a.id = any (v_att) and internal.chat_object_size(a.path) = 0) then
      raise exception 'upload_missing' using errcode = '22023', detail = 'The upload did not finish. Try sending it again.';
    end if;
    if exists (select 1 from public.chat_attachments a where a.id = any (v_att)
                and internal.chat_object_size(a.path) > case a.kind when 'video' then least(internal.config_int('chat_video_max_mb', 50)::bigint * 1048576, 52428800) else 10485760 end) then
      raise exception 'too_large' using errcode = '22023', detail = 'A photo or video is larger than chat allows.';
    end if;
    select array_agg(distinct a.kind) into v_kinds from public.chat_attachments a where a.id = any (v_att);
    if 'voice' = any (v_kinds) and (cardinality(v_att) > 1 or v_body is not null) then
      raise exception 'voice_alone' using errcode = '22023', detail = 'A voice note is sent on its own.';
    end if;
    if 'image' = any (v_kinds) and not (internal.config_bool('chat_media_enabled') and internal.config_bool('photo_uploads_enabled'))
       or 'video' = any (v_kinds) and not internal.config_bool('chat_media_enabled')
       or 'voice' = any (v_kinds) and not internal.config_bool('chat_voice_enabled') then
      raise exception 'feature_paused' using errcode = '55000', hint = 'This is switched off for now. Please try again later.';
    end if;
  end if;
  -- Mentions: active members of the group only, at most 20.
  if c.kind = 'group' and cardinality(coalesce(p_mentions, '{}')) > 0 then
    select coalesce(array_agg(u), '{}') into v_mentions from (
      select distinct u from unnest(p_mentions) u
       where u <> v_user and exists (select 1 from public.club_memberships cm where cm.club_id = c.club_id and cm.user_id = u and cm.state = 'active')
       limit 20) x;
  end if;
  -- A request waiting for this runner: their reply accepts it.
  if c.kind = 'dm' and c.request_from is not null and c.request_from <> v_user then
    update public.conversations set request_from = null, updated_at = now() where id = p_conversation returning * into c;
  end if;
  select o_seq, o_version into v_seq, v_version from internal.chat_bump(p_conversation, true);
  insert into public.chat_messages (conversation_id, seq, version, sender_id, client_id, body, reply_to_id, thread_root_id, mentions)
  values (p_conversation, v_seq, v_version, v_user, p_client_id, v_body, p_reply_to, p_thread_root, v_mentions)
  returning * into m;
  if cardinality(v_att) > 0 then
    update public.chat_attachments a
       set message_id = m.id, position = (x.ord - 1)::smallint, bytes = greatest(internal.chat_object_size(a.path), 1),
           status = case when a.kind = 'voice' then 'ready' else 'processing' end
      from unnest(v_att) with ordinality x(id, ord)
     where a.id = x.id;
    if exists (select 1 from public.chat_attachments where message_id = m.id and status = 'processing') then
      perform internal.enqueue_job('media', 'process_chat_media', jsonb_build_object('message_id', m.id), 'chatmedia:' || m.id::text, now());
    end if;
  end if;
  if p_thread_root is not null then
    update public.chat_messages set reply_count = reply_count + 1, last_reply_at = now(), version = v_version where id = p_thread_root;
  end if;
  -- The sender has read up to their own message.
  insert into public.conversation_prefs (user_id, conversation_id, last_read_seq, last_read_at) values (v_user, p_conversation, v_seq, now())
  on conflict (user_id, conversation_id) do update
     set last_read_seq = greatest(public.conversation_prefs.last_read_seq, excluded.last_read_seq), last_read_at = now(), updated_at = now();
  perform internal.chat_notify_message(m, c);
  perform internal.chat_signal_change(p_conversation, v_version);
  perform internal.kick_job_runner();
  return internal.chat_message_json(m, v_user);
end $$;

-- Reading a message request doesn't tell its sender: no read signal until the request is accepted.
create or replace function public.chat_mark_read(p_conversation uuid, p_seq bigint) returns bigint
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  v_last bigint;
  v_new bigint;
  v_request boolean;
begin
  if not authz.chat_can_read(p_conversation, v_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  select last_seq, request_from is not null into v_last, v_request from public.conversations where id = p_conversation;
  insert into public.conversation_prefs (user_id, conversation_id, last_read_seq, last_read_at)
  values (v_user, p_conversation, least(greatest(coalesce(p_seq, 0), 0), v_last), now())
  on conflict (user_id, conversation_id) do update
     set last_read_seq = excluded.last_read_seq, last_read_at = now(), updated_at = now()
   where public.conversation_prefs.last_read_seq < excluded.last_read_seq
  returning last_read_seq into v_new;
  update public.notifications set read_at = now()
   where user_id = v_user and category = 'message' and object_type = 'conversation' and object_id = p_conversation::text and read_at is null;
  if v_new is not null then
    if coalesce((select chat_read_receipts from public.user_settings where user_id = v_user), true) and not v_request then
      perform internal.chat_signal('chat:' || p_conversation::text, 'read', jsonb_build_object('u', v_user, 's', v_new));
    end if;
    perform internal.chat_signal('inbox:' || v_user::text, 'inbox', jsonb_build_object('c', p_conversation));
  end if;
  return coalesce(v_new, (select last_read_seq from public.conversation_prefs where user_id = v_user and conversation_id = p_conversation));
end $$;

-- Accept a message request waiting for you (replying also accepts it). Delete and Block work as for any DM.
create or replace function public.chat_accept_request(p_conversation uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_user uuid := internal.require_user();
  c public.conversations;
  v_version bigint;
begin
  select * into c from public.conversations where id = p_conversation for update;
  if not found or c.kind <> 'dm' or v_user not in (c.member_a, c.member_b) then raise exception 'forbidden' using errcode = '42501'; end if;
  if c.request_from is null then return; end if;
  if c.request_from = v_user then raise exception 'forbidden' using errcode = '42501', detail = 'The other person accepts a request.'; end if;
  update public.conversations set request_from = null, updated_at = now() where id = p_conversation;
  select o_version into v_version from internal.chat_bump(p_conversation, false);
  perform internal.chat_signal_change(p_conversation, v_version);
end $$;

/**
 * Reply to a story: a DM to its author with the story attached (a preview while it lasts). When the DM
 * rule would not allow the chat, it opens as a message request: the replier can't send more until the
 * author replies or accepts. Blocks always win; an author who takes no messages takes no replies.
 */
create or replace function public.story_reply(p_story uuid, p_client_id uuid, p_body text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  s public.stories;
  c public.conversations;
  m public.chat_messages;
  v_body text := nullif(btrim(coalesce(p_body, '')), '');
  v_request boolean;
  v_block text;
  v_seq bigint;
  v_version bigint;
begin
  if p_client_id is null then raise exception 'client_id required' using errcode = '22023'; end if;
  select * into m from public.chat_messages where sender_id = v_user and client_id = p_client_id;
  if found then
    return internal.chat_message_json(m, v_user)
        || jsonb_build_object('conversation_id', m.conversation_id,
                              'request', exists (select 1 from public.conversations x where x.id = m.conversation_id and x.request_from = v_user));
  end if;
  select * into s from public.stories where id = p_story;
  if not found or s.author_id = v_user or not authz.story_visible(s.author_id, s.audience, s.status, s.expires_at, v_user) then
    raise exception 'story_unavailable' using errcode = '42501';
  end if;
  if v_body is null then raise exception 'empty_message' using errcode = '22023'; end if;
  if char_length(v_body) > internal.config_int('chat_max_chars', 2000) then
    raise exception 'message_too_long' using errcode = '22023', detail = format('Messages can be up to %s characters.', internal.config_int('chat_max_chars', 2000));
  end if;
  v_block := internal.story_reply_block(s.author_id, v_user);
  if v_block is not null then raise exception '%', v_block using errcode = case when v_block = 'messaging_suspended' then '55000' else '42501' end; end if;
  perform internal.enforce_rate_limit(v_user::text, 'story_reply', 60, 3600);
  perform internal.enforce_rate_limit(v_user::text, 'chat_message', 30, 60);
  select * into c from public.conversations
   where kind = 'dm' and member_a = least(v_user, s.author_id) and member_b = greatest(v_user, s.author_id) for update;
  if not found then
    v_request := not coalesce((public.messaging_eligibility(s.author_id) ->> 'allowed')::boolean, false);
    perform internal.enforce_rate_limit(v_user::text, 'conversation_start', 20, 86400);
    insert into public.conversations (kind, member_a, member_b, created_by, request_from)
    values ('dm', least(v_user, s.author_id), greatest(v_user, s.author_id), v_user, case when v_request then v_user end)
    on conflict (member_a, member_b) do update set updated_at = now()
    returning * into c;
  end if;
  -- The shared rules (a waiting request was refused above; the first reply opens one).
  v_block := internal.chat_base_block(c.id, v_user);
  if v_block is not null then raise exception '%', v_block using errcode = case when v_block = 'messaging_suspended' then '55000' else '42501' end; end if;
  if c.request_from is not null and c.request_from <> v_user then
    update public.conversations set request_from = null, updated_at = now() where id = c.id returning * into c;
  end if;
  select o_seq, o_version into v_seq, v_version from internal.chat_bump(c.id, true);
  insert into public.chat_messages (conversation_id, seq, version, sender_id, client_id, body, story_id)
  values (c.id, v_seq, v_version, v_user, p_client_id, v_body, s.id)
  returning * into m;
  insert into public.conversation_prefs (user_id, conversation_id, last_read_seq, last_read_at) values (v_user, c.id, v_seq, now())
  on conflict (user_id, conversation_id) do update
     set last_read_seq = greatest(public.conversation_prefs.last_read_seq, excluded.last_read_seq), last_read_at = now(), updated_at = now();
  perform internal.chat_notify_message(m, c);
  perform internal.chat_signal_change(c.id, v_version);
  perform internal.kick_job_runner();
  return internal.chat_message_json(m, v_user) || jsonb_build_object('conversation_id', c.id, 'request', c.request_from is not null);
end $$;

-- Messages carry the story they answer: a preview while the viewer may still see it.
create or replace function internal.chat_message_json(m public.chat_messages, p_viewer uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_hidden boolean := internal.chat_viewer_blocked(p_viewer, m.sender_id);
  v_empty boolean := m.deleted_at is not null or v_hidden;
  v_reply jsonb;
  v_story jsonb;
begin
  if m.reply_to_id is not null then
    select jsonb_build_object('id', r.id, 'sender_id', r.sender_id, 'deleted', r.deleted_at is not null,
                              'kind', internal.chat_message_kind(r),
                              'body', case when r.deleted_at is null and not internal.chat_viewer_blocked(p_viewer, r.sender_id) then left(r.body, 160) end)
      into v_reply from public.chat_messages r where r.id = m.reply_to_id;
  end if;
  if m.story_id is not null and not v_empty then
    select jsonb_build_object('id', m.story_id, 'author_id', s.author_id,
                              'available', coalesce(authz.story_visible(s.author_id, s.audience, s.status, s.expires_at, p_viewer), false),
                              'path', case when authz.story_visible(s.author_id, s.audience, s.status, s.expires_at, p_viewer) then s.media_path end)
      into v_story from (select 1) one left join public.stories s on s.id = m.story_id;
  end if;
  return jsonb_build_object(
    'id', m.id, 'seq', m.seq, 'v', m.version, 'conversation_id', m.conversation_id, 'sender_id', m.sender_id,
    'client_id', case when m.sender_id = p_viewer then m.client_id end,
    'kind', m.kind, 'system', m.system_event,
    'body', case when v_empty then null else m.body end,
    'created_at', m.created_at, 'edited_at', m.edited_at,
    'deleted', m.deleted_at is not null, 'deleted_by', m.deleted_by, 'hidden', v_hidden,
    'reply_to', v_reply, 'thread_root_id', m.thread_root_id, 'reply_count', m.reply_count, 'last_reply_at', m.last_reply_at,
    'story', v_story,
    'mentions', case when v_empty then '[]'::jsonb else to_jsonb(m.mentions) end,
    'attachments', case when v_empty then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', a.id, 'kind', a.kind, 'mime', a.mime, 'bytes', a.bytes, 'width', a.width, 'height', a.height,
               'duration_ms', a.duration_ms, 'waveform', to_jsonb(a.waveform), 'status', a.status,
               'path', case when a.status = 'ready' or a.uploader_id = p_viewer then a.path end,
               'thumb_path', case when a.status = 'ready' or a.uploader_id = p_viewer then a.thumb_path end) order by a.position)
        from public.chat_attachments a where a.message_id = m.id and a.status <> 'deleted'), '[]'::jsonb) end,
    'reactions', case when m.deleted_at is not null then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('emoji', x.emoji, 'count', x.n, 'mine', x.mine) order by x.first_at)
        from (select r.emoji, count(*) as n, bool_or(r.user_id = p_viewer) as mine, min(r.created_at) as first_at
                from public.chat_reactions r
               where r.message_id = m.id and not internal.chat_viewer_blocked(p_viewer, r.user_id)
               group by r.emoji) x), '[]'::jsonb) end);
end $$;

create or replace function internal.chat_preview_json(m public.chat_messages, p_viewer uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, public, internal as $$
  select jsonb_build_object(
    'seq', m.seq, 'sender_id', m.sender_id,
    'sender_name', (select p.display_name from public.profiles p where p.id = m.sender_id),
    'kind', internal.chat_message_kind(m),
    'body', case when m.deleted_at is null and not internal.chat_viewer_blocked(p_viewer, m.sender_id) then left(m.body, 140) end,
    'hidden', internal.chat_viewer_blocked(p_viewer, m.sender_id),
    'story_reply', m.story_id is not null,
    'system', m.system_event, 'created_at', m.created_at);
$$;

-- The list says which chats are message requests ('incoming' waits for you, 'outgoing' for them).
create or replace function public.chat_inbox(p_limit integer default 100) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
begin
  return coalesce((
    select jsonb_agg(x.item order by x.sort_at desc) from (
      select jsonb_build_object(
               'id', c.id, 'kind', c.kind,
               'other', case when c.kind = 'dm' then (
                 select jsonb_build_object('id', p.id, 'name', p.display_name, 'handle', p.handle, 'avatar_path', p.avatar_path, 'active', p.status = 'active')
                   from public.profiles p where p.id = case when c.member_a = v_user then c.member_b else c.member_a end) end,
               'group', case when c.kind = 'group' then (
                 select jsonb_build_object('id', cl.id, 'name', cl.name, 'avatar_path', cl.avatar_path, 'tone', cl.tone, 'status', cl.status)
                   from public.clubs cl where cl.id = c.club_id) end,
               'last', (select internal.chat_preview_json(m, v_user) from public.chat_messages m
                         where m.conversation_id = c.id and m.thread_root_id is null and m.seq > coalesce(cp.cleared_seq, 0)
                         order by m.seq desc limit 1),
               'unread', case when c.last_seq > greatest(coalesce(cp.last_read_seq, 0), coalesce(cp.cleared_seq, 0))
                              then internal.chat_unread(c.id, v_user, greatest(coalesce(cp.last_read_seq, 0), coalesce(cp.cleared_seq, 0))) else 0 end,
               'mentioned', exists (select 1 from public.chat_messages m where m.conversation_id = c.id
                                       and m.seq > greatest(coalesce(cp.last_read_seq, 0), coalesce(cp.cleared_seq, 0))
                                       and v_user = any (m.mentions) and m.deleted_at is null),
               'muted', coalesce(cp.muted, false),
               'archived', coalesce(cp.archived, false),
               'closed', coalesce(internal.chat_send_block(c.id, v_user) in ('blocked', 'closed', 'unavailable'), false),
               'request', case when c.kind = 'dm' and c.request_from is not null then case when c.request_from = v_user then 'outgoing' else 'incoming' end end,
               'last_at', coalesce(c.last_message_at, c.created_at)) as item,
             coalesce(c.last_message_at, c.created_at) as sort_at
        from public.conversations c
        left join public.conversation_prefs cp on cp.conversation_id = c.id and cp.user_id = v_user
       -- A DM is listed once it has a message the runner has not deleted (never just because it was opened).
       where (c.kind = 'dm' and v_user in (c.member_a, c.member_b) and c.last_seq > coalesce(cp.cleared_seq, 0))
          or (c.kind = 'group' and exists (select 1 from public.club_memberships m join public.clubs cl on cl.id = m.club_id
                                             where m.club_id = c.club_id and m.user_id = v_user and m.state = 'active' and cl.status in ('active', 'suspended')))
       order by coalesce(c.last_message_at, c.created_at) desc
       limit least(greatest(coalesce(p_limit, 100), 1), 200)) x), '[]'::jsonb);
end $$;

-- A chat's header and state, with the request state and the group's chat policy.
create or replace function public.chat_conversation(p_conversation uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  c public.conversations;
  v_prefs public.conversation_prefs;
  v_receipts boolean;
  v_typing boolean;
  v_other uuid;
begin
  if not authz.chat_can_read(p_conversation, v_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into c from public.conversations where id = p_conversation;
  select * into v_prefs from public.conversation_prefs where conversation_id = p_conversation and user_id = v_user;
  select coalesce(s.chat_read_receipts, true), coalesce(s.chat_typing, true) into v_receipts, v_typing from public.user_settings s where s.user_id = v_user;
  v_receipts := coalesce(v_receipts, true);
  if c.kind = 'dm' then v_other := case when c.member_a = v_user then c.member_b else c.member_a end; end if;
  return jsonb_build_object(
    'id', c.id, 'kind', c.kind, 'last_seq', c.last_seq, 'version', c.last_version,
    'other', case when c.kind = 'dm' then (
      select jsonb_build_object('id', p.id, 'name', p.display_name, 'handle', p.handle, 'avatar_path', p.avatar_path, 'active', p.status = 'active',
                                'blocked_by_me', exists (select 1 from public.blocks b where b.blocker_id = v_user and b.blocked_id = p.id))
        from public.profiles p where p.id = v_other) end,
    'group', case when c.kind = 'group' then (
      select jsonb_build_object('id', cl.id, 'name', cl.name, 'avatar_path', cl.avatar_path, 'tone', cl.tone, 'status', cl.status,
                                'chat_policy', cl.chat_policy,
                                'my_role', (select m.role from public.club_memberships m where m.club_id = cl.id and m.user_id = v_user))
        from public.clubs cl where cl.id = c.club_id) end,
    'members', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.display_name, 'handle', p.handle, 'avatar_path', p.avatar_path,
                                          'role', (select m.role from public.club_memberships m where m.club_id = c.club_id and m.user_id = p.id))
                       order by p.display_name)
        from public.profiles p where p.id in (select internal.chat_member_ids(c.id)) and p.status = 'active'), '[]'::jsonb),
    'muted', coalesce(v_prefs.muted, false),
    'archived', coalesce(v_prefs.archived, false),
    'cleared_seq', coalesce(v_prefs.cleared_seq, 0),
    'last_read_seq', coalesce(v_prefs.last_read_seq, 0),
    'send_block', internal.chat_send_block(c.id, v_user),
    'request', case when c.kind = 'dm' and c.request_from is not null then case when c.request_from = v_user then 'outgoing' else 'incoming' end end,
    'read_receipts', v_receipts,
    'typing', coalesce(v_typing, true),
    -- Read positions only of people who share theirs, only to a viewer who shares theirs, and never while a
    -- message request waits (the replier isn't told whether it was seen).
    'reads', case when v_receipts and c.request_from is null then coalesce((
      select jsonb_agg(jsonb_build_object('user_id', cp.user_id, 'seq', cp.last_read_seq))
        from public.conversation_prefs cp join public.user_settings s on s.user_id = cp.user_id
       where cp.conversation_id = c.id and cp.user_id <> v_user and s.chat_read_receipts and cp.last_read_seq > 0
         and cp.user_id in (select internal.chat_member_ids(c.id))), '[]'::jsonb) else '[]'::jsonb end,
    'limits', jsonb_build_object(
      'max_chars', internal.config_int('chat_max_chars', 2000),
      'edit_minutes', internal.config_int('chat_edit_window_minutes', 15),
      'max_attachments', internal.config_int('chat_max_attachments', 10),
      'video_seconds', internal.config_int('chat_video_max_seconds', 60),
      'video_mb', internal.config_int('chat_video_max_mb', 50),
      'voice_seconds', internal.config_int('chat_voice_max_seconds', 120)),
    'media', jsonb_build_object(
      'photos', internal.config_bool('chat_media_enabled') and internal.config_bool('photo_uploads_enabled'),
      'videos', internal.config_bool('chat_media_enabled'),
      'voice', internal.config_bool('chat_voice_enabled')));
end $$;

/**
 * Notifications for one message to a batch of the chat's members (ordered by id, after p_after); returns the
 * last member handled when the batch was full, so the next one continues from there, or null when done.
 */
create or replace function internal.chat_fanout_batch(p_message uuid, p_after uuid, p_limit integer) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  m public.chat_messages;
  c public.conversations;
  r record;
  v_kind text;
  v_media text;
  v_thread uuid[] := '{}';
  v_last uuid;
  v_n integer := 0;
begin
  select * into m from public.chat_messages where id = p_message;
  if not found or m.kind <> 'user' or m.sender_id is null or m.deleted_at is not null then return null; end if;
  select * into c from public.conversations where id = m.conversation_id;
  select case when bool_or(a.kind = 'voice') then 'voice' when bool_or(a.kind = 'video') then 'video' when count(*) > 0 then 'photo' end
    into v_media from public.chat_attachments a where a.message_id = m.id;
  if m.thread_root_id is not null then
    -- Thread replies reach the people in the thread: who started it and who replied.
    select coalesce(array_agg(distinct u), '{}') into v_thread from (
      select sender_id as u from public.chat_messages where id = m.thread_root_id
      union select sender_id from public.chat_messages where thread_root_id = m.thread_root_id) t where u is not null;
  end if;
  for r in select u as user_id from internal.chat_member_ids(m.conversation_id) u
            where u is not null and u <> m.sender_id and (p_after is null or u > p_after)
            order by u limit p_limit loop
    v_last := r.user_id;
    v_n := v_n + 1;
    v_kind := case
      when r.user_id = any (m.mentions) then 'chat_mention'
      when m.thread_root_id is not null then case when r.user_id = any (v_thread) then 'thread_reply' end
      when c.kind = 'dm' then case when m.story_id is not null then 'story_reply' else 'message' end
      else 'group_message' end;
    continue when v_kind is null;
    perform internal.chat_notify(r.user_id, v_kind, m, c, v_media);
  end loop;
  return case when p_limit is not null and v_n >= p_limit then v_last end;
end $$;

-- In a big group the notifications go out from a job in batches, not inside the send.
create or replace function internal.chat_notify_message(m public.chat_messages, c public.conversations) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
begin
  if m.kind <> 'user' or m.sender_id is null then return; end if;
  if c.kind = 'group' and (select count(*) from public.club_memberships cm where cm.club_id = c.club_id and cm.state = 'active') > 200 then
    perform internal.enqueue_job('notifications', 'chat_fanout', jsonb_build_object('message_id', m.id), 'fanout:' || m.id::text, now());
    return;
  end if;
  perform internal.chat_fanout_batch(m.id, null, null);
end $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Back office
-- ---------------------------------------------------------------------------------------------
-- Settings: the story switch and limits; "groups" wording; the group size limit hidden (no longer used).
alter table internal.config_registry add column if not exists hidden boolean not null default false;
insert into internal.config_registry (key, label, category, value_type, min_value, max_value, allowed, min_role, sort, help) values
  ('stories_enabled', 'Stories', 'switch', 'boolean', null, null, null, 'territory_operator', 33,
   'Off stops new stories and story replies at once. Stories already up stay until they end; moderators can still remove any. Stories also stop while Photo uploads is off.'),
  ('story_hours', 'Story lifetime (hours)', 'limits', 'integer', 1, 48, null, 'admin', 105, 'How long a new story stays up. Stories already up keep their time.'),
  ('stories_per_day', 'Stories per runner per day', 'limits', 'integer', 1, 100, null, 'admin', 106, 'Most stories one runner can post in 24 hours.'),
  ('story_caption_max', 'Story caption length (characters)', 'limits', 'integer', 20, 500, null, 'admin', 107, null)
on conflict (key) do update set label = excluded.label, category = excluded.category, value_type = excluded.value_type,
  min_value = excluded.min_value, max_value = excluded.max_value, min_role = excluded.min_role, sort = excluded.sort, help = excluded.help;
update internal.config_registry set label = 'Group creation', help = 'Off stops new groups from being created.' where key = 'club_creation_enabled';
update internal.config_registry set label = 'Group email invites per day', help = 'Daily limit on group invitations sent by email, per member.' where key = 'invite_emails_per_day';
update internal.config_registry set hidden = true, help = 'No longer used: groups have no member limit.' where key = 'group_max_members';
update public.app_config set description = 'No longer used: groups have no member limit (kept for older app builds).' where key = 'group_max_members';
update public.app_config set description = 'Off pauses creating groups.' where key = 'club_creation_enabled';
update internal.rate_limit_catalog set label = 'New groups' where action = 'club_create';
update internal.rate_limit_catalog set label = 'Group invites' where action = 'club_invite';
update internal.rate_limit_catalog set label = 'Group email invites' where action = 'club_email_invite';

create or replace function public.ops_config()
returns table (key text, value jsonb, is_public boolean, description text, updated_at timestamptz, label text, category text, value_type text,
               min_value numeric, max_value numeric, allowed text[], min_role text, sort integer, help text, can_edit boolean,
               last_changed_by text, last_reason text, last_changed_at timestamptz)
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
#variable_conflict use_column
declare
  v uuid := internal.require_any_staff();
begin
  return query
  select c.key, c.value, c.is_public, c.description, c.updated_at,
         coalesce(r.label, c.key), coalesce(r.category, 'other'), coalesce(r.value_type, jsonb_typeof(c.value)),
         r.min_value, r.max_value, r.allowed, coalesce(r.min_role, 'admin'), coalesce(r.sort, 999)::integer, r.help,
         authz.has_role(v, coalesce(r.min_role, 'admin')),
         h.handle, h.reason, h.created_at
    from public.app_config c
    left join internal.config_registry r on r.key = c.key
    left join lateral (
      select p.handle::text as handle, ch.reason, ch.created_at
        from internal.config_history ch left join public.profiles p on p.id = ch.actor_id
       where ch.key = c.key order by ch.created_at desc, ch.id desc limit 1) h on true
   where not coalesce(r.hidden, false)
   order by coalesce(r.sort, 999), c.key;
end $$;

-- Moderation: a story ends for everyone when removed (its picture stays with the case); restoring brings
-- it back only while it would still be up.
create or replace function public.ops_moderate(p_case uuid, p_action text, p_reason text) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_actor uuid := internal.require_role('moderator');
  c public.moderation_cases;
begin
  select * into c from public.moderation_cases where id = p_case for update;
  if not found then raise exception 'case not found'; end if;
  if p_action = 'remove_content' then
    case c.object_type
      when 'post' then update public.posts set status = 'removed', removed_reason = left(p_reason, 200) where id = c.object_id::uuid;
      when 'comment' then update public.comments set status = 'removed' where id = c.object_id::uuid;
      when 'profile' then update public.profiles set bio = null, avatar_path = null, display_name = 'Runner' where id = c.object_id::uuid;
      when 'club' then update public.clubs set status = 'suspended' where id = c.object_id::uuid;
      when 'route' then perform internal.withdraw_course(c.object_id::uuid, 'moderation', v_actor);
      when 'message' then
        if c.object_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
          perform internal.chat_scrub_message(c.object_id::uuid, 'moderator');
        end if;
      when 'story' then
        update public.stories set status = 'removed' where id = c.object_id::uuid and status in ('processing', 'published');
        delete from public.story_views where story_id = c.object_id::uuid;
      else null;
    end case;
  elsif p_action = 'restore_content' then
    case c.object_type
      when 'post' then update public.posts set status = 'published', removed_reason = null where id = c.object_id::uuid and status = 'removed';
      when 'comment' then update public.comments set status = 'visible' where id = c.object_id::uuid and status = 'removed';
      when 'club' then update public.clubs set status = 'active' where id = c.object_id::uuid and status = 'suspended';
      when 'story' then update public.stories set status = 'published', published_at = coalesce(published_at, now())
                         where id = c.object_id::uuid and status = 'removed' and expires_at > now();
      else null;
    end case;
  elsif p_action = 'suspend_account' then
    update public.profiles set status = 'suspended' where id = c.subject_user_id;
  elsif p_action = 'reinstate_account' then
    update public.profiles set status = 'active' where id = c.subject_user_id and status = 'suspended';
  elsif p_action not in ('dismiss', 'warn') then
    raise exception 'unknown action %', p_action;
  end if;
  update public.moderation_cases
     set status = case when p_action = 'dismiss' then 'dismissed' else 'actioned' end, outcome = p_action, outcome_reason = left(p_reason, 500), resolved_at = now(), assigned_to = v_actor
   where id = p_case;
  update public.reports set status = case when p_action = 'dismiss' then 'dismissed' else 'actioned' end where case_id = p_case;
  insert into internal.moderation_actions (case_id, actor_id, action, reason) values (p_case, v_actor, p_action, p_reason);
  perform internal.audit(v_actor, 'staff', 'moderation_' || p_action, c.object_type, c.object_id, jsonb_build_object('case', p_case));
  if c.subject_user_id is not null and p_action not in ('dismiss') then
    perform internal.notify(c.subject_user_id, 'system', 'moderation_decision', null, 'moderation_case', p_case::text, jsonb_build_object('action', p_action), 'mod:' || p_case);
  end if;
end $$;

-- A case's object: stories show their picture (signed by the moderator's own session), audience and times;
-- groups show their visibility, joining, posting and chat policy and the approval queue's size.
create or replace function public.ops_moderation_case(p_case uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal as $$
declare
  c public.moderation_cases;
  v_object jsonb;
begin
  perform internal.require_role('moderator');
  select * into c from public.moderation_cases where id = p_case;
  if not found then return null; end if;
  v_object := case c.object_type
    when 'post' then (select jsonb_build_object('body', p.body, 'audience', p.audience, 'status', p.status, 'author', p.author_id,
                        'media', (select jsonb_agg(m.derivative_path) from public.post_media m where m.post_id = p.id)) from public.posts p where p.id = c.object_id::uuid)
    when 'comment' then (select jsonb_build_object('body', cm.body, 'status', cm.status, 'author', cm.author_id, 'post', cm.post_id) from public.comments cm where cm.id = c.object_id::uuid)
    when 'profile' then (select jsonb_build_object('handle', pr.handle, 'display_name', pr.display_name, 'bio', pr.bio, 'avatar_path', pr.avatar_path, 'status', pr.status) from public.profiles pr where pr.id = c.object_id::uuid)
    when 'club' then (select jsonb_build_object('name', cl.name, 'description', cl.description, 'rules', cl.rules, 'status', cl.status,
                        'visibility', cl.visibility, 'join_policy', cl.join_policy, 'posting_policy', cl.posting_policy, 'chat_policy', cl.chat_policy,
                        'members', (select count(*) from public.club_memberships m where m.club_id = cl.id and m.state = 'active'),
                        'pending_posts', (select count(*) from public.posts po where po.club_id = cl.id and po.status = 'pending'))
                        from public.clubs cl where cl.id = c.object_id::uuid)
    when 'route' then (select jsonb_build_object('name', co.name, 'status', co.status) from public.courses co where co.id = c.object_id::uuid)
    when 'message' then case when c.object_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (
      select jsonb_build_object('body', ms.body, 'sender', ms.sender_id, 'created_at', ms.created_at, 'edited', ms.edited_at is not null,
                                'deleted', ms.deleted_at is not null, 'deleted_by', ms.deleted_by,
                                'chat', (select cv.kind from public.conversations cv where cv.id = ms.conversation_id),
                                'attachments', (select jsonb_agg(jsonb_build_object('kind', a.kind, 'mime', a.mime, 'path', a.path, 'thumb_path', a.thumb_path,
                                                                                    'duration_ms', a.duration_ms, 'status', a.status) order by a.position)
                                                  from public.chat_attachments a where a.message_id = ms.id))
        from public.chat_messages ms where ms.id = c.object_id::uuid) end
    when 'story' then case when c.object_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (
      select jsonb_build_object('author', s.author_id, 'audience', s.audience, 'caption', s.caption, 'status', s.status,
                                'path', s.media_path, 'held', exists (select 1 from internal.story_held_media h where h.path = s.media_path),
                                'with_run', s.activity_id is not null, 'views', s.view_count,
                                'created_at', s.created_at, 'published_at', s.published_at, 'expires_at', s.expires_at)
        from public.stories s where s.id = c.object_id::uuid) end
    else null end;
  return jsonb_build_object(
    'case', to_jsonb(c), 'object', v_object,
    'reports', (select jsonb_agg(jsonb_build_object('category', r.category, 'details', r.details, 'created_at', r.created_at)) from public.reports r where r.case_id = p_case),
    'evidence', (select jsonb_agg(e.evidence order by e.captured_at) from internal.moderation_evidence e where e.case_id = p_case),
    'actions', (select jsonb_agg(jsonb_build_object('action', a.action, 'reason', a.reason, 'at', a.created_at)) from internal.moderation_actions a where a.case_id = p_case)
  );
end $$;

-- Daily metrics: a Stories group and a Groups group; "Club joins" reads "Group joins".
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
    {"key":"club_joins","label":"Group joins","unit":"joins","agg":"sum","group":"Community"},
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
    {"key":"chat_group_messages","label":"Messages in group chats","unit":"messages","agg":"sum","group":"Chat","description":"Of the messages sent, those in a group’s chat."},
    {"key":"chat_dms_started","label":"DMs started","unit":"chats","agg":"sum","group":"Chat","description":"Direct-message chats whose first message was sent that day (opening a chat without writing does not count)."},
    {"key":"chat_photos","label":"Photos sent","unit":"photos","agg":"sum","group":"Chat","description":"Photos sent in messages, not counting any the checks turned away."},
    {"key":"chat_videos","label":"Videos sent","unit":"videos","agg":"sum","group":"Chat","description":"Videos sent in messages, not counting any the checks turned away."},
    {"key":"chat_voice_notes","label":"Voice notes sent","unit":"notes","agg":"sum","group":"Chat","description":"Voice notes sent in messages, not counting any the checks turned away."},
    {"key":"chat_media_mb","label":"Media sent","unit":"MB","agg":"sum","group":"Chat","description":"Size of the photos, videos and voice notes sent, as stored after the checks (thumbnails not included)."},
    {"key":"chat_media_rejected","label":"Media turned away","unit":"files","agg":"sum","group":"Chat","description":"Photos, videos and voice notes sent that day that the checks refused, so nobody received them."},
    {"key":"chat_reactions","label":"Reactions","unit":"reactions","agg":"sum","group":"Chat","description":"Emoji reactions added to messages and still there."},
    {"key":"chat_messages_reported","label":"Messages reported","unit":"reports","agg":"sum","group":"Chat","description":"Reports of messages, each opening or joining a moderation case."},
    {"key":"chat_messages_removed","label":"Messages removed by moderators","unit":"messages","agg":"sum","group":"Chat","description":"Messages a moderator emptied for everyone, counted on the day of the removal."},
    {"key":"stories_posted","label":"Stories posted","unit":"stories","agg":"sum","group":"Stories","description":"Stories runners posted, counted on the day they went up, including any taken down or ended since."},
    {"key":"story_views","label":"Story views","unit":"views","agg":"sum","group":"Stories","description":"Views of the stories posted that day, each viewer once per story. Authors looking at their own are not counted."},
    {"key":"story_replies","label":"Story replies","unit":"replies","agg":"sum","group":"Stories","description":"Replies sent to stories, emoji replies included. Each one is a message in Messages."},
    {"key":"stories_reported","label":"Stories reported","unit":"reports","agg":"sum","group":"Stories","description":"Reports of stories, each opening or joining a moderation case."},
    {"key":"groups_public","label":"Public groups","unit":"groups","agg":"max","group":"Groups","description":"Active groups anyone can see, at the end of the day. A day keeps its count once it is two days old."},
    {"key":"groups_private","label":"Private groups","unit":"groups","agg":"max","group":"Groups","description":"Active groups only their members can see, at the end of the day. A day keeps its count once it is two days old."},
    {"key":"group_posts_waiting","label":"Posts waiting for approval","unit":"posts","agg":"max","group":"Groups","description":"Posts in groups that approve posts, still waiting for an admin at the end of the day. A day keeps its count once it is two days old."}
  ]'::jsonb;
$$;

create or replace function internal.metric_kept(p_metric text, p_day date) returns boolean
language sql stable set search_path = pg_catalog as $$
  select coalesce(p_day < (now() at time zone 'utc')::date - case p_metric
                    when 'route_snap_requests' then 88
                    when 'running_now_peak' then 395
                    when 'live_links_started' then 28
                    when 'live_links_opened' then 28
                    when 'friends_live_runs' then 28
                    when 'gear_reminders_sent' then 178
                    -- Story rows go 30 days after a story ends; group counts are end-of-day states.
                    when 'stories_posted' then 28
                    when 'story_views' then 28
                    when 'groups_public' then 2
                    when 'groups_private' then 2
                    when 'group_posts_waiting' then 2
                  end, false);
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
    -- Stories (counts only; never who posted, viewed or replied).
    union all
    select (uploaded_at at time zone tz)::date, 'stories_posted', count(*) from public.stories
     where uploaded_at >= t0 and uploaded_at < t1 group by 1
    union all
    select (uploaded_at at time zone tz)::date, 'story_views', coalesce(sum(view_count), 0) from public.stories
     where uploaded_at >= t0 and uploaded_at < t1 group by 1
    union all
    select (created_at at time zone tz)::date, 'story_replies', count(*) from public.chat_messages
     where created_at >= t0 and created_at < t1 and kind = 'user' and story_id is not null group by 1
    union all
    select (created_at at time zone tz)::date, 'stories_reported', count(*) from public.reports
     where created_at >= t0 and created_at < t1 and object_type = 'story' group by 1
    -- Groups at the end of each day (recent days only: older ones keep the count they had).
    union all
    select g.day::date, 'groups_public', (select count(*) from public.clubs c
                                             where c.status = 'active' and c.visibility = 'public' and c.created_at < ((g.day::date + 1)::timestamp at time zone tz))
      from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') g(day)
    union all
    select g.day::date, 'groups_private', (select count(*) from public.clubs c
                                              where c.status = 'active' and c.visibility = 'private' and c.created_at < ((g.day::date + 1)::timestamp at time zone tz))
      from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') g(day)
    union all
    select g.day::date, 'group_posts_waiting', (select count(*) from public.posts p
                                                   where p.status = 'pending' and p.created_at < ((g.day::date + 1)::timestamp at time zone tz))
      from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') g(day)
  ) x where d between p_from and p_to and not internal.metric_kept(x.m, x.d);
  update internal.metrics_meta set refreshed_at = now() where id;
end $$;


-- ---------------------------------------------------------------------------------------------
-- 6. Grants
-- ---------------------------------------------------------------------------------------------
revoke execute on function
  internal.club_post_submitted(uuid), internal.story_object_size(text), internal.story_drop_media(text[]), internal.story_reply_block(uuid, uuid),
  internal.story_media_result(uuid, boolean, integer, integer), internal.expire_stories(), internal.story_purge(), internal.story_erase_user(uuid),
  internal.chat_base_block(uuid, uuid), internal.chat_fanout_batch(uuid, uuid, integer)
from public, anon, authenticated;
grant execute on function
  internal.club_post_submitted(uuid), internal.story_object_size(text), internal.story_drop_media(text[]), internal.story_reply_block(uuid, uuid),
  internal.story_media_result(uuid, boolean, integer, integer), internal.expire_stories(), internal.story_purge(), internal.story_erase_user(uuid),
  internal.chat_base_block(uuid, uuid), internal.chat_fanout_batch(uuid, uuid, integer)
to service_role;
-- Policy and visibility helpers run as the caller.
revoke execute on function authz.is_public_group(uuid), authz.story_visible(uuid, text, text, timestamptz, uuid), authz.can_view_story(uuid, uuid),
  authz.story_upload_allowed(text, uuid), authz.story_media_readable(text, uuid),
  authz.can_view_post_row(uuid, text, uuid, text, timestamptz, uuid, boolean) from public, anon;
grant execute on function authz.is_public_group(uuid), authz.story_visible(uuid, text, text, timestamptz, uuid), authz.can_view_story(uuid, uuid),
  authz.story_upload_allowed(text, uuid), authz.story_media_readable(text, uuid),
  authz.can_view_post_row(uuid, text, uuid, text, timestamptz, uuid, boolean) to authenticated, service_role;
do $$
declare
  f text;
  rpc text[] := array['create_club', 'set_club_chat_policy', 'club_pending_posts', 'decide_club_post',
                      'stories_row', 'stories_of', 'story_prepare_upload', 'story_publish', 'story_view', 'story_viewers', 'story_delete',
                      'story_reply', 'story_report', 'story_list', 'story_list_set', 'story_mute_set', 'chat_accept_request',
                      'discover_clubs', 'feed_discover'];
begin
  for f in
    select format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid))
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = any (rpc)
  loop
    execute 'revoke execute on function ' || f || ' from public, anon';
    execute 'grant execute on function ' || f || ' to authenticated';
  end loop;
end $$;
grant execute on all functions in schema public to service_role;
