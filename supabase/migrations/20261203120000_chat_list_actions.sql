-- Chat list actions (3 Dec, owner): a chat with no messages is no longer listed, and each runner can
-- archive a chat or delete it for themselves. The DM kept from the Stream days (history was not moved)
-- reopened empty but still showed the other runner in Messages, with nothing to do about it.
--
--   * conversation_prefs.archived: the chat moves to Archived and stays there when new messages arrive
--     (unread counts and pushes carry on unless the chat is muted) until the runner moves it back.
--   * conversation_prefs.cleared_seq: "Delete chat" (DM) and "Clear messages" (group) hide everything up to
--     that point for this runner only, in the list, the chat, threads' replies and search. Others keep theirs.
--     A deleted DM comes back to the list with the next message, showing only what came after.
--   * chat_inbox lists a DM only once it has a message after the runner's cleared point, so a DM that was
--     opened and never written in (or emptied) does not show the other runner.
-- Older builds keep working: the list and reads change on the server, the new keys are extra.

alter table public.conversation_prefs
  add column if not exists archived boolean not null default false,
  add column if not exists cleared_seq bigint not null default 0;

-- The point up to which a runner cleared a chat (0 when never).
create or replace function internal.chat_cleared_seq(p_conversation uuid, p_user uuid) returns bigint
language sql stable security definer set search_path = pg_catalog, public as $$
  select coalesce((select cleared_seq from public.conversation_prefs where conversation_id = p_conversation and user_id = p_user), 0);
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. The list, the header and the reads (as in 20261202120000, with the cleared point and archiving)
-- ---------------------------------------------------------------------------------------------
-- The chat list: newest activity first, with a preview, unread count, unread mention, mute and archive.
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

-- One chat's header and state, now with the runner's archive flag and cleared point.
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
    'read_receipts', v_receipts,
    'typing', coalesce(v_typing, true),
    -- Read positions only of people who share theirs, and only to a viewer who shares theirs.
    'reads', case when v_receipts then coalesce((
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

-- A page of the main timeline, newest first, without what the runner cleared.
create or replace function public.chat_messages(p_conversation uuid, p_before_seq bigint default null, p_limit integer default 40) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  v_limit integer := least(greatest(coalesce(p_limit, 40), 1), 100);
  v_ids uuid[];
  v_version bigint;
  v_cleared bigint;
begin
  if not authz.chat_can_read(p_conversation, v_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  select last_version into v_version from public.conversations where id = p_conversation;
  v_cleared := internal.chat_cleared_seq(p_conversation, v_user);
  select coalesce(array_agg(id order by seq desc), '{}') into v_ids from (
    select m.id, m.seq from public.chat_messages m
     where m.conversation_id = p_conversation and m.thread_root_id is null and (p_before_seq is null or m.seq < p_before_seq)
       and m.seq > v_cleared
     order by m.seq desc limit v_limit + 1) x;
  return internal.chat_page_json(v_ids[1:v_limit], v_user)
         || jsonb_build_object('has_more', cardinality(v_ids) > v_limit, 'version', v_version);
end $$;

-- Everything in a chat that changed after a version, without what the runner cleared. The boundary still
-- counts every message, so cursors move exactly as before.
create or replace function public.chat_sync(p_conversation uuid, p_since bigint, p_limit integer default 200) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  v_limit integer := least(greatest(coalesce(p_limit, 200), 1), 500);
  v_version bigint;
  v_ids uuid[];
  v_boundary bigint;
  v_cleared bigint;
begin
  if not authz.chat_can_read(p_conversation, v_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  select last_version into v_version from public.conversations where id = p_conversation;
  v_cleared := internal.chat_cleared_seq(p_conversation, v_user);
  -- The first version that does not fit; messages sharing it all wait for the next call.
  select m.version into v_boundary from public.chat_messages m
   where m.conversation_id = p_conversation and m.version > coalesce(p_since, 0)
   order by m.version offset v_limit limit 1;
  select coalesce(array_agg(id order by version, seq), '{}') into v_ids from public.chat_messages m
   where m.conversation_id = p_conversation and m.version > coalesce(p_since, 0)
     and (v_boundary is null or m.version < v_boundary) and m.seq > v_cleared;
  if v_boundary is not null and cardinality(v_ids) = 0 then
    select coalesce(array_agg(id order by version, seq), '{}') into v_ids from public.chat_messages m
     where m.conversation_id = p_conversation and m.version = v_boundary and m.seq > v_cleared;
    return internal.chat_page_json(v_ids, v_user) || jsonb_build_object('has_more', true, 'version', v_boundary);
  end if;
  return internal.chat_page_json(v_ids, v_user)
         || jsonb_build_object('has_more', v_boundary is not null, 'version', case when v_boundary is null then v_version else v_boundary - 1 end);
end $$;

-- A thread: its first message (kept as the thread's heading) and the replies after the runner's cleared point.
create or replace function public.chat_thread(p_root uuid, p_limit integer default 300) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  r public.chat_messages;
  v_ids uuid[];
  v_version bigint;
begin
  select * into r from public.chat_messages where id = p_root;
  if not found or not authz.chat_can_read(r.conversation_id, v_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  select last_version into v_version from public.conversations where id = r.conversation_id;
  select coalesce(array_agg(id order by seq), '{}') into v_ids from (
    select m.id, m.seq from public.chat_messages m
     where m.thread_root_id = p_root and m.seq > internal.chat_cleared_seq(r.conversation_id, v_user) order by m.seq
     limit least(greatest(coalesce(p_limit, 300), 1), 1000)) x;
  return internal.chat_page_json(array[p_root] || v_ids, v_user) || jsonb_build_object('version', v_version);
end $$;

-- Search one chat's text (at least two characters), newest first, without what the runner cleared.
create or replace function public.chat_search(p_conversation uuid, p_query text, p_limit integer default 30) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  v_q text := btrim(coalesce(p_query, ''));
  v_ids uuid[];
begin
  if not authz.chat_can_read(p_conversation, v_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  if char_length(v_q) < 2 then return jsonb_build_object('messages', '[]'::jsonb, 'people', '{}'::jsonb); end if;
  v_q := '%' || replace(replace(replace(left(v_q, 100), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  select coalesce(array_agg(id order by seq desc), '{}') into v_ids from (
    select m.id, m.seq from public.chat_messages m
     where m.conversation_id = p_conversation and m.kind = 'user' and m.deleted_at is null and m.body ilike v_q escape '\'
       and m.seq > internal.chat_cleared_seq(p_conversation, v_user)
       and not internal.chat_viewer_blocked(v_user, m.sender_id)
     order by m.seq desc limit least(greatest(coalesce(p_limit, 30), 1), 100)) x;
  return internal.chat_page_json(v_ids, v_user);
end $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Archive, delete and clear
-- ---------------------------------------------------------------------------------------------
-- Archive a chat or bring it back. It stays archived when new messages arrive.
create or replace function public.chat_set_archived(p_conversation uuid, p_archived boolean) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
begin
  if not authz.chat_can_read(p_conversation, v_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  insert into public.conversation_prefs (user_id, conversation_id, archived) values (v_user, p_conversation, coalesce(p_archived, false))
  on conflict (user_id, conversation_id) do update set archived = excluded.archived, updated_at = now()
   where public.conversation_prefs.archived is distinct from excluded.archived;
  perform internal.chat_signal('inbox:' || v_user::text, 'inbox', jsonb_build_object('c', p_conversation));
end $$;

-- "Delete chat" (DM) or "Clear messages" (group), for this runner only: everything sent so far is hidden
-- from them, read, and its notifications cleared. A deleted DM also leaves Archived, so it comes back to the
-- list with the next message. Returns the cleared point.
create or replace function public.chat_clear(p_conversation uuid) returns bigint
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  c public.conversations;
begin
  if not authz.chat_can_read(p_conversation, v_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into c from public.conversations where id = p_conversation;
  insert into public.conversation_prefs (user_id, conversation_id, cleared_seq, last_read_seq, last_read_at, archived)
  values (v_user, p_conversation, c.last_seq, c.last_seq, now(), false)
  on conflict (user_id, conversation_id) do update
     set cleared_seq = greatest(public.conversation_prefs.cleared_seq, excluded.cleared_seq),
         last_read_seq = greatest(public.conversation_prefs.last_read_seq, excluded.last_read_seq),
         last_read_at = now(),
         archived = case when c.kind = 'dm' then false else public.conversation_prefs.archived end,
         updated_at = now();
  update public.notifications set read_at = now()
   where user_id = v_user and category = 'message' and object_type = 'conversation' and object_id = p_conversation::text and read_at is null;
  perform internal.chat_signal('inbox:' || v_user::text, 'inbox', jsonb_build_object('c', p_conversation));
  return c.last_seq;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Grants
-- ---------------------------------------------------------------------------------------------
revoke execute on function internal.chat_cleared_seq(uuid, uuid) from public, anon, authenticated;
grant execute on function internal.chat_cleared_seq(uuid, uuid) to service_role;
revoke execute on function public.chat_set_archived(uuid, boolean), public.chat_clear(uuid) from public, anon;
grant execute on function public.chat_set_archived(uuid, boolean), public.chat_clear(uuid) to authenticated, service_role;
