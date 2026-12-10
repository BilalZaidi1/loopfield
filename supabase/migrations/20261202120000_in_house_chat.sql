-- In-house chat, replacing Stream Chat. Direct messages and group chats live in Postgres: messages with
-- replies, threads, mentions, reactions, photos, videos and voice notes, read state and mutes.
--   * Every write is an RPC that re-checks the account, membership, blocks, switches and rate limits.
--   * Every read is an RPC that applies the viewer's rules (blocked senders folded away, deleted
--     messages emptied, media paths only once the media is ready). The tables have no client grants.
--   * Realtime carries signals only (a version, a sequence number, a user id), never message content:
--     phones fetch what changed through the RPCs. Topics: chat:<conversation> and inbox:<user>.
--   * Each conversation keeps last_seq (message order) and last_version (every change). Changes take
--     the conversation row lock to bump last_version, so versions commit in order and a phone that
--     syncs "everything after version N" never misses a change.
-- See docs/CHAT.md.

-- ---------------------------------------------------------------------------------------------
-- 1. Switches, limits and rate limits
-- ---------------------------------------------------------------------------------------------
insert into public.app_config (key, value, is_public, description) values
  ('chat_media_enabled', 'true', true, 'Off stops new photos and videos in chat. Media already sent stays.'),
  ('chat_voice_enabled', 'true', true, 'Off stops new voice notes in chat. Notes already sent stay.'),
  ('chat_max_chars', '2000', true, 'Longest chat message, in characters.'),
  ('chat_edit_window_minutes', '15', true, 'Minutes after sending in which a chat message can be edited (0: no editing).'),
  ('chat_max_attachments', '10', true, 'Most photos or videos in one chat message.'),
  ('chat_video_max_seconds', '60', true, 'Longest video in chat, in seconds.'),
  ('chat_video_max_mb', '50', true, 'Largest video in chat, in MB.'),
  ('chat_voice_max_seconds', '120', true, 'Longest voice note, in seconds.')
on conflict (key) do nothing;
update public.app_config set description = 'Kill switch: chat (direct and group messages). Chats stay readable.' where key = 'messaging_enabled';

insert into internal.config_registry (key, label, category, value_type, min_value, max_value, allowed, min_role, sort, help) values
  ('messaging_enabled', 'Chat', 'switch', 'boolean', null, null, null, 'territory_operator', 14, 'Off pauses all chat, direct and group. Chats stay readable.'),
  ('chat_media_enabled', 'Photos and videos in chat', 'switch', 'boolean', null, null, null, 'territory_operator', 31, 'Off stops new photos and videos in chat at once. Photos also stop while Photo uploads is off.'),
  ('chat_voice_enabled', 'Voice notes in chat', 'switch', 'boolean', null, null, null, 'territory_operator', 32, 'Off stops new voice notes in chat at once.'),
  ('chat_max_chars', 'Chat message length (characters)', 'limits', 'integer', 100, 4000, null, 'config', 99, null),
  ('chat_edit_window_minutes', 'Chat edit window (minutes)', 'limits', 'integer', 0, 1440, null, 'config', 100, '0 turns editing off.'),
  ('chat_max_attachments', 'Photos or videos per chat message', 'limits', 'integer', 1, 10, null, 'config', 101, null),
  ('chat_video_max_seconds', 'Chat video length (seconds)', 'limits', 'integer', 5, 180, null, 'config', 102, null),
  ('chat_video_max_mb', 'Chat video size (MB)', 'limits', 'integer', 5, 50, null, 'config', 103, 'Storage refuses files over 50 MB.'),
  ('chat_voice_max_seconds', 'Voice note length (seconds)', 'limits', 'integer', 10, 300, null, 'config', 104, null)
on conflict (key) do update set label = excluded.label, category = excluded.category, value_type = excluded.value_type, min_value = excluded.min_value,
  max_value = excluded.max_value, allowed = excluded.allowed, min_role = excluded.min_role, sort = excluded.sort, help = excluded.help;

insert into internal.rate_limit_catalog (action, label, default_limit, window_seconds, sort) values
  ('chat_message', 'Chat messages (a minute)', 30, 60, 126),
  ('chat_media', 'Chat photos, videos and voice notes', 60, 86400, 127),
  ('chat_reaction', 'Chat reactions (an hour)', 120, 3600, 128),
  ('conversation_start', 'New direct conversations', 20, 86400, 129)
on conflict (action) do nothing;
update internal.config_registry
   set allowed = (select array_agg(action order by sort) from internal.rate_limit_catalog)
 where key = 'rate_limits';

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------
-- Conversations: the existing direct-message rows stay (kind 'dm'); groups get one conversation each.
-- channel_id (Stream's channel) is no longer written and is dropped once no older app build is left.
alter table public.conversations alter column channel_id drop not null;
alter table public.conversations alter column member_a drop not null;
alter table public.conversations alter column member_b drop not null;
alter table public.conversations
  add column if not exists kind text not null default 'dm',
  add column if not exists club_id uuid references public.clubs (id) on delete cascade,
  add column if not exists last_seq bigint not null default 0,
  add column if not exists last_version bigint not null default 0,
  add column if not exists last_message_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();
alter table public.conversations add constraint conversations_kind_check check (kind in ('dm', 'group'));
alter table public.conversations add constraint conversations_shape check (
  (kind = 'dm' and member_a is not null and member_b is not null and club_id is null)
  or (kind = 'group' and club_id is not null and member_a is null and member_b is null));
create unique index if not exists conversations_club_idx on public.conversations (club_id) where club_id is not null;

-- Per-member state: read position next to the existing mute and hide flags. Written only through RPCs.
alter table public.conversation_prefs
  add column if not exists last_read_seq bigint not null default 0,
  add column if not exists last_read_at timestamptz;
revoke insert, update, delete on public.conversation_prefs from anon, authenticated;

-- Privacy switches for chat (both on by default; read receipts are reciprocal).
alter table public.user_settings
  add column if not exists chat_read_receipts boolean not null default true,
  add column if not exists chat_typing boolean not null default true;
grant update (chat_read_receipts, chat_typing) on public.user_settings to authenticated;

create table public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  seq bigint not null,
  version bigint not null,
  -- Null for system notes and for messages of deleted accounts (emptied, see chat_erase_user).
  sender_id uuid references public.profiles (id) on delete set null,
  -- Chosen by the phone; makes sending idempotent across retries.
  client_id uuid,
  kind text not null default 'user' check (kind in ('user', 'system')),
  body text check (char_length(body) <= 4000),
  system_event jsonb,
  reply_to_id uuid references public.chat_messages (id) on delete set null,
  thread_root_id uuid references public.chat_messages (id) on delete cascade,
  reply_count integer not null default 0,
  last_reply_at timestamptz,
  mentions uuid[] not null default '{}',
  edited_at timestamptz,
  deleted_at timestamptz,
  deleted_by text check (deleted_by in ('sender', 'moderator', 'system')),
  created_at timestamptz not null default now(),
  unique (conversation_id, seq),
  check (kind = 'user' or system_event is not null)
);
create unique index chat_messages_client_idx on public.chat_messages (sender_id, client_id) where client_id is not null;
create index chat_messages_timeline_idx on public.chat_messages (conversation_id, seq desc) where thread_root_id is null;
create index chat_messages_thread_idx on public.chat_messages (thread_root_id, seq) where thread_root_id is not null;
create index chat_messages_version_idx on public.chat_messages (conversation_id, version);
create index chat_messages_sender_idx on public.chat_messages (sender_id);
create index chat_messages_reply_to_idx on public.chat_messages (reply_to_id) where reply_to_id is not null;

create table public.chat_attachments (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  message_id uuid references public.chat_messages (id) on delete cascade,
  uploader_id uuid references public.profiles (id) on delete set null,
  kind text not null check (kind in ('image', 'video', 'voice')),
  mime text not null check (mime in ('image/jpeg', 'video/mp4', 'video/quicktime', 'audio/mp4')),
  bytes bigint not null check (bytes > 0),
  width integer check (width between 1 and 10000),
  height integer check (height between 1 and 10000),
  duration_ms integer check (duration_ms between 0 and 600000),
  waveform smallint[] check (waveform is null or cardinality(waveform) <= 64),
  path text not null unique,
  thumb_path text unique,
  -- pending: reserved, not sent yet; processing: sent, being checked (others see it once ready).
  status text not null default 'pending' check (status in ('pending', 'processing', 'ready', 'rejected', 'deleted')),
  reject_reason text,
  position smallint not null default 0,
  created_at timestamptz not null default now()
);
create index chat_attachments_message_idx on public.chat_attachments (message_id);
create index chat_attachments_conversation_idx on public.chat_attachments (conversation_id);
create index chat_attachments_uploader_idx on public.chat_attachments (uploader_id);
create index chat_attachments_pending_idx on public.chat_attachments (created_at) where status = 'pending';

-- One reaction per person per message (choosing another emoji replaces it).
create table public.chat_reactions (
  message_id uuid not null references public.chat_messages (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  emoji text not null check (char_length(emoji) between 1 and 16 and emoji !~ '[\x01-\x7F]'),
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
create index chat_reactions_user_idx on public.chat_reactions (user_id);

alter table public.chat_messages enable row level security;
alter table public.chat_attachments enable row level security;
alter table public.chat_reactions enable row level security;
revoke all on public.chat_messages, public.chat_attachments, public.chat_reactions from anon, authenticated;

-- Earlier text of edited messages, for moderators only; kept 90 days.
create table internal.chat_message_edits (
  id bigint generated always as identity primary key,
  message_id uuid not null references public.chat_messages (id) on delete cascade,
  previous_body text,
  edited_at timestamptz not null default now()
);
create index chat_message_edits_message_idx on internal.chat_message_edits (message_id);

-- Media of reported messages is kept for the case even if the message is deleted (until 90 days after
-- the case closes). Paths listed here are never removed by the other clean-ups.
create table internal.chat_held_media (
  path text primary key,
  case_id uuid not null references public.moderation_cases (id) on delete cascade,
  created_at timestamptz not null default now()
);

-- Throttle for waking the job runner from a send (at most once every two seconds).
create table internal.job_runner_kicks (
  id boolean primary key default true check (id),
  last_at timestamptz not null default 'epoch'
);
insert into internal.job_runner_kicks default values on conflict do nothing;

-- ---------------------------------------------------------------------------------------------
-- 3. Access
-- ---------------------------------------------------------------------------------------------
-- Who may read a conversation: the two people of a DM, or active members of an active group (a group
-- suspended by moderators stays readable to its members; an archived one is gone).
create or replace function authz.chat_can_read(p_conversation uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public as $$
  select p_user is not null and exists (
    select 1 from public.conversations c
     where c.id = p_conversation
       and ((c.kind = 'dm' and p_user in (c.member_a, c.member_b))
         or (c.kind = 'group' and exists (
               select 1 from public.club_memberships m join public.clubs cl on cl.id = m.club_id
                where m.club_id = c.club_id and m.user_id = p_user and m.state = 'active' and cl.status in ('active', 'suspended')))));
$$;

-- People in a conversation (both sides of a DM, active members of a group).
create or replace function internal.chat_member_ids(p_conversation uuid) returns setof uuid
language sql stable security definer set search_path = pg_catalog, public as $$
  select x from public.conversations c, unnest(array[c.member_a, c.member_b]) x where c.id = p_conversation and c.kind = 'dm'
  union
  select m.user_id from public.conversations c join public.club_memberships m on m.club_id = c.club_id and m.state = 'active'
   where c.id = p_conversation and c.kind = 'group';
$$;

-- Why this person cannot send here right now; null means they can.
create or replace function internal.chat_send_block(p_conversation uuid, p_user uuid) returns text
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

-- Takes the conversation row lock and moves its counters on; every change to a conversation goes
-- through here, so versions are handed out (and committed) in order.
create or replace function internal.chat_bump(p_conversation uuid, p_new_message boolean, out o_seq bigint, out o_version bigint)
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  update public.conversations
     set last_version = last_version + 1,
         last_seq = last_seq + case when p_new_message then 1 else 0 end,
         last_message_at = case when p_new_message then now() else last_message_at end,
         updated_at = now()
   where id = p_conversation
  returning last_seq, last_version into o_seq, o_version;
  if o_version is null then raise exception 'conversation not found' using errcode = 'P0002'; end if;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Realtime signals (content-free) and topic authorization
-- ---------------------------------------------------------------------------------------------
create or replace function internal.chat_signal(p_topic text, p_event text, p_payload jsonb) returns void
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if to_regprocedure('realtime.send(jsonb, text, text, boolean)') is null then return; end if;
  perform realtime.send(p_payload, p_event, p_topic, true);
exception when others then
  -- Signals are best effort: phones also sync when they reconnect or come back to the foreground.
  null;
end $$;

-- "Something changed in this chat" to the chat topic, and "your chat list changed" to every member.
create or replace function internal.chat_signal_change(p_conversation uuid, p_version bigint, p_inbox boolean default true) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v uuid;
begin
  perform internal.chat_signal('chat:' || p_conversation::text, 'change', jsonb_build_object('v', p_version));
  if p_inbox then
    for v in select u from internal.chat_member_ids(p_conversation) u where u is not null loop
      perform internal.chat_signal('inbox:' || v::text, 'inbox', jsonb_build_object('c', p_conversation));
    end loop;
  end if;
end $$;

-- Realtime topics: inbox:<own id> (receive only) and chat:<conversation> (members receive; members who
-- may send can also broadcast typing).
create or replace function authz.chat_topic_allowed(p_topic text, p_user uuid, p_send boolean) returns boolean
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
begin
  if p_user is null or p_topic is null then return false; end if;
  if p_topic = 'inbox:' || p_user::text then return not p_send; end if;
  if p_topic !~ '^chat:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return false; end if;
  if not p_send then return authz.chat_can_read(substr(p_topic, 6)::uuid, p_user); end if;
  return internal.chat_send_block(substr(p_topic, 6)::uuid, p_user) is null;
end $$;

do $$
begin
  if to_regclass('realtime.messages') is not null then
    execute 'drop policy if exists chat_topics_receive on realtime.messages';
    execute $p$create policy chat_topics_receive on realtime.messages for select to authenticated
             using (realtime.messages.extension = 'broadcast' and authz.chat_topic_allowed(realtime.topic(), (select auth.uid()), false))$p$;
    execute 'drop policy if exists chat_topics_send on realtime.messages';
    execute $p$create policy chat_topics_send on realtime.messages for insert to authenticated
             with check (realtime.messages.extension = 'broadcast' and authz.chat_topic_allowed(realtime.topic(), (select auth.uid()), true))$p$;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 5. What a viewer gets back
-- ---------------------------------------------------------------------------------------------
create or replace function internal.chat_viewer_blocked(p_viewer uuid, p_sender uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public as $$
  select p_sender is not null and p_sender <> p_viewer
     and exists (select 1 from public.blocks b where b.blocker_id = p_viewer and b.blocked_id = p_sender);
$$;

-- What a message shows in a list: text, photo, video, voice, system or deleted.
create or replace function internal.chat_message_kind(m public.chat_messages) returns text
language sql stable security definer set search_path = pg_catalog, public as $$
  select case when m.kind = 'system' then 'system' when m.deleted_at is not null then 'deleted'
              else coalesce((select case when bool_or(a.kind = 'voice') then 'voice' when bool_or(a.kind = 'video') then 'video' else 'photo' end
                               from public.chat_attachments a where a.message_id = m.id and a.status <> 'deleted' having count(*) > 0), 'text') end;
$$;

-- One message as the viewer may see it. Deleted messages and messages from someone the viewer blocked
-- come back without content; media paths appear only once the media is ready (or to its uploader).
create or replace function internal.chat_message_json(m public.chat_messages, p_viewer uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal as $$
declare
  v_hidden boolean := internal.chat_viewer_blocked(p_viewer, m.sender_id);
  v_empty boolean := m.deleted_at is not null or v_hidden;
  v_reply jsonb;
begin
  if m.reply_to_id is not null then
    select jsonb_build_object('id', r.id, 'sender_id', r.sender_id, 'deleted', r.deleted_at is not null,
                              'kind', internal.chat_message_kind(r),
                              'body', case when r.deleted_at is null and not internal.chat_viewer_blocked(p_viewer, r.sender_id) then left(r.body, 160) end)
      into v_reply from public.chat_messages r where r.id = m.reply_to_id;
  end if;
  return jsonb_build_object(
    'id', m.id, 'seq', m.seq, 'v', m.version, 'conversation_id', m.conversation_id, 'sender_id', m.sender_id,
    'client_id', case when m.sender_id = p_viewer then m.client_id end,
    'kind', m.kind, 'system', m.system_event,
    'body', case when v_empty then null else m.body end,
    'created_at', m.created_at, 'edited_at', m.edited_at,
    'deleted', m.deleted_at is not null, 'deleted_by', m.deleted_by, 'hidden', v_hidden,
    'reply_to', v_reply, 'thread_root_id', m.thread_root_id, 'reply_count', m.reply_count, 'last_reply_at', m.last_reply_at,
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

-- Names and pictures for everyone a set of messages refers to.
create or replace function internal.chat_people_json(p_ids uuid[]) returns jsonb
language sql stable security definer set search_path = pg_catalog, public as $$
  select coalesce(jsonb_object_agg(p.id::text, jsonb_build_object('name', p.display_name, 'handle', p.handle, 'avatar_path', p.avatar_path,
                                                                  'active', p.status = 'active')), '{}'::jsonb)
    from public.profiles p where p.id = any (p_ids);
$$;

-- Messages (in the order given) and the people they mention, reply to or come from.
create or replace function internal.chat_page_json(p_ids uuid[], p_viewer uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, public, internal as $$
  select jsonb_build_object(
    'messages', coalesce((select jsonb_agg(internal.chat_message_json(m, p_viewer) order by x.ord)
                            from unnest(p_ids) with ordinality x(id, ord) join public.chat_messages m on m.id = x.id), '[]'::jsonb),
    'people', internal.chat_people_json(array(
      select distinct u from (
        select m.sender_id as u from public.chat_messages m where m.id = any (p_ids)
        union all select r.sender_id from public.chat_messages m join public.chat_messages r on r.id = m.reply_to_id where m.id = any (p_ids)
        union all select unnest(m.mentions) from public.chat_messages m where m.id = any (p_ids)
        union all select (m.system_event ->> 'user_id')::uuid from public.chat_messages m where m.id = any (p_ids) and m.system_event ? 'user_id'
        union all select (m.system_event ->> 'by')::uuid from public.chat_messages m where m.id = any (p_ids) and m.system_event ? 'by'
      ) z where u is not null)));
$$;

-- The last message as a chat-list line.
create or replace function internal.chat_preview_json(m public.chat_messages, p_viewer uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, public, internal as $$
  select jsonb_build_object(
    'seq', m.seq, 'sender_id', m.sender_id,
    'sender_name', (select p.display_name from public.profiles p where p.id = m.sender_id),
    'kind', internal.chat_message_kind(m),
    'body', case when m.deleted_at is null and not internal.chat_viewer_blocked(p_viewer, m.sender_id) then left(m.body, 140) end,
    'hidden', internal.chat_viewer_blocked(p_viewer, m.sender_id),
    'system', m.system_event, 'created_at', m.created_at);
$$;

-- Unread messages in the main timeline (not thread replies, notes, own or deleted messages, or messages
-- from someone the viewer blocked), counted up to a cap.
create or replace function internal.chat_unread(p_conversation uuid, p_user uuid, p_after bigint, p_cap integer default 100) returns integer
language sql stable security definer set search_path = pg_catalog, public, internal as $$
  select count(*)::integer from (
    select 1 from public.chat_messages m
     where m.conversation_id = p_conversation and m.thread_root_id is null and m.seq > coalesce(p_after, 0)
       and m.kind = 'user' and m.deleted_at is null and m.sender_id is distinct from p_user
       and not internal.chat_viewer_blocked(p_user, m.sender_id)
     limit p_cap) x;
$$;

-- Chats with unread messages that are not muted (the app badge).
create or replace function internal.chat_unread_conversations(p_user uuid) returns integer
language sql stable security definer set search_path = pg_catalog, public, internal, authz as $$
  select count(*)::integer
    from public.conversations c
    left join public.conversation_prefs cp on cp.conversation_id = c.id and cp.user_id = p_user
   where ((c.kind = 'dm' and p_user in (c.member_a, c.member_b))
       or (c.kind = 'group' and exists (select 1 from public.club_memberships m join public.clubs cl on cl.id = m.club_id
                                          where m.club_id = c.club_id and m.user_id = p_user and m.state = 'active' and cl.status in ('active', 'suspended'))))
     and not coalesce(cp.muted, false)
     and c.last_seq > coalesce(cp.last_read_seq, 0)
     and internal.chat_unread(c.id, p_user, cp.last_read_seq, 1) > 0;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Notifications: one row per person and chat while unread, pushed without delay
-- ---------------------------------------------------------------------------------------------
create or replace function internal.kick_job_runner() returns void
language plpgsql security definer set search_path = pg_catalog, internal as $$
begin
  -- Skip, never wait, if another send is kicking right now.
  perform 1 from internal.job_runner_kicks where id and last_at < now() - interval '2 seconds' for update skip locked;
  if found then
    update internal.job_runner_kicks set last_at = now() where id;
    perform internal.invoke_job_runner();
  end if;
exception when others then
  null; -- a kick that fails only means the push waits for the next minute
end $$;

-- A notification row per recipient and unread burst: further messages update the same row (count, latest
-- sender, mention) and queue a push again. Reading the chat closes the burst.
create or replace function internal.chat_notify(p_user uuid, p_kind text, m public.chat_messages, c public.conversations, p_media text) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_read bigint;
begin
  if p_user is null or p_user = m.sender_id then return; end if;
  if authz.is_blocked(p_user, m.sender_id) or exists (select 1 from public.user_mutes where muter_id = p_user and muted_id = m.sender_id) then return; end if;
  if not exists (select 1 from public.profiles where id = p_user and status = 'active') then return; end if;
  select last_read_seq into v_read from public.conversation_prefs where user_id = p_user and conversation_id = c.id;
  insert into public.notifications (user_id, category, kind, actor_id, object_type, object_id, data, dedupe_key)
  values (p_user, 'message', p_kind, m.sender_id, 'conversation', c.id::text,
          jsonb_build_object('conversation_id', c.id, 'message_id', m.id, 'media', p_media, 'count', 1,
                             'group', case when c.kind = 'group' then (select cl.name from public.clubs cl where cl.id = c.club_id) end,
                             'thread_root_id', m.thread_root_id),
          'chat:' || c.id::text || ':' || coalesce(v_read, 0)::text)
  on conflict (user_id, dedupe_key) do update
     set kind = case when public.notifications.kind = 'chat_mention' or excluded.kind = 'chat_mention' then 'chat_mention' else excluded.kind end,
         actor_id = excluded.actor_id,
         data = public.notifications.data || jsonb_build_object(
                  'count', coalesce((public.notifications.data ->> 'count')::integer, 1) + 1,
                  'message_id', m.id, 'media', p_media, 'thread_root_id', m.thread_root_id),
         read_at = null, push_state = 'pending', created_at = now();
  perform internal.enqueue_job('notifications', 'push_pending', jsonb_build_object('user_id', p_user), 'push:' || p_user::text, now());
end $$;

create or replace function internal.chat_notify_message(m public.chat_messages, c public.conversations) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  r record;
  v_kind text;
  v_media text;
  v_thread uuid[] := '{}';
begin
  if m.kind <> 'user' or m.sender_id is null then return; end if;
  select case when bool_or(a.kind = 'voice') then 'voice' when bool_or(a.kind = 'video') then 'video' when count(*) > 0 then 'photo' end
    into v_media from public.chat_attachments a where a.message_id = m.id;
  if m.thread_root_id is not null then
    -- Thread replies reach the people in the thread: who started it and who replied.
    select coalesce(array_agg(distinct u), '{}') into v_thread from (
      select sender_id as u from public.chat_messages where id = m.thread_root_id
      union select sender_id from public.chat_messages where thread_root_id = m.thread_root_id) t where u is not null;
  end if;
  for r in select u as user_id from internal.chat_member_ids(m.conversation_id) u where u is not null and u <> m.sender_id loop
    v_kind := case
      when r.user_id = any (m.mentions) then 'chat_mention'
      when m.thread_root_id is not null then case when r.user_id = any (v_thread) then 'thread_reply' end
      when c.kind = 'dm' then 'message'
      else 'group_message' end;
    continue when v_kind is null;
    perform internal.chat_notify(r.user_id, v_kind, m, c, v_media);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Opening chats and reading them
-- ---------------------------------------------------------------------------------------------
-- Finds or starts a direct conversation. New conversations follow the recipient's setting (default:
-- mutual followers) and blocks always win; an existing conversation reopens unless there is a block.
create or replace function public.chat_open_dm(p_target uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  v_id uuid;
  v_check jsonb;
  v_reason text;
begin
  if p_target is null or p_target = v_user then raise exception 'self' using errcode = '22023'; end if;
  if authz.is_blocked(v_user, p_target) then raise exception 'blocked' using errcode = '42501'; end if;
  select id into v_id from public.conversations where kind = 'dm' and member_a = least(v_user, p_target) and member_b = greatest(v_user, p_target);
  if v_id is not null then return v_id; end if;
  v_check := public.messaging_eligibility(p_target);
  if not coalesce((v_check ->> 'allowed')::boolean, false) then
    v_reason := coalesce(v_check ->> 'reason', 'not_allowed');
    raise exception '%', v_reason using errcode = case when v_reason = 'messaging_suspended' then '55000' else '42501' end;
  end if;
  if not exists (select 1 from public.profiles where id = p_target and status = 'active') then raise exception 'unavailable' using errcode = '42501'; end if;
  perform internal.enforce_rate_limit(v_user::text, 'conversation_start', 20, 86400);
  insert into public.conversations (kind, member_a, member_b, created_by)
  values ('dm', least(v_user, p_target), greatest(v_user, p_target), v_user)
  on conflict (member_a, member_b) do update set updated_at = now()
  returning id into v_id;
  return v_id;
end $$;

-- The group's conversation, for its active members.
create or replace function public.chat_open_group(p_club uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_user uuid := internal.require_user();
  v_id uuid;
begin
  if not exists (select 1 from public.club_memberships m join public.clubs cl on cl.id = m.club_id
                  where m.club_id = p_club and m.user_id = v_user and m.state = 'active' and cl.kind = 'group' and cl.status in ('active', 'suspended')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select id into v_id from public.conversations where club_id = p_club;
  if v_id is null then
    insert into public.conversations (kind, club_id, created_by) values ('group', p_club, v_user) on conflict do nothing;
    select id into v_id from public.conversations where club_id = p_club;
  end if;
  return v_id;
end $$;

-- The chat list: newest activity first, with a preview, unread count, unread mention and mute.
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
                         where m.conversation_id = c.id and m.thread_root_id is null order by m.seq desc limit 1),
               'unread', case when c.last_seq > coalesce(cp.last_read_seq, 0) then internal.chat_unread(c.id, v_user, cp.last_read_seq) else 0 end,
               'mentioned', exists (select 1 from public.chat_messages m where m.conversation_id = c.id and m.seq > coalesce(cp.last_read_seq, 0)
                                       and v_user = any (m.mentions) and m.deleted_at is null),
               'muted', coalesce(cp.muted, false),
               'closed', coalesce(internal.chat_send_block(c.id, v_user) in ('blocked', 'closed', 'unavailable'), false),
               'last_at', coalesce(c.last_message_at, c.created_at)) as item,
             coalesce(c.last_message_at, c.created_at) as sort_at
        from public.conversations c
        left join public.conversation_prefs cp on cp.conversation_id = c.id and cp.user_id = v_user
       where (c.kind = 'dm' and v_user in (c.member_a, c.member_b))
          or (c.kind = 'group' and exists (select 1 from public.club_memberships m join public.clubs cl on cl.id = m.club_id
                                             where m.club_id = c.club_id and m.user_id = v_user and m.state = 'active' and cl.status in ('active', 'suspended')))
       order by coalesce(c.last_message_at, c.created_at) desc
       limit least(greatest(coalesce(p_limit, 100), 1), 200)) x), '[]'::jsonb);
end $$;

-- One chat's header and state: who is in it, whether (and why not) the viewer can send, mute, the read
-- positions the viewer may see, limits and which media are switched on.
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

-- A page of the main timeline, newest first. `version` is the conversation's version in the same
-- snapshot: syncing from it later returns every change after this page.
create or replace function public.chat_messages(p_conversation uuid, p_before_seq bigint default null, p_limit integer default 40) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  v_limit integer := least(greatest(coalesce(p_limit, 40), 1), 100);
  v_ids uuid[];
  v_version bigint;
begin
  if not authz.chat_can_read(p_conversation, v_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  select last_version into v_version from public.conversations where id = p_conversation;
  select coalesce(array_agg(id order by seq desc), '{}') into v_ids from (
    select m.id, m.seq from public.chat_messages m
     where m.conversation_id = p_conversation and m.thread_root_id is null and (p_before_seq is null or m.seq < p_before_seq)
     order by m.seq desc limit v_limit + 1) x;
  return internal.chat_page_json(v_ids[1:v_limit], v_user)
         || jsonb_build_object('has_more', cardinality(v_ids) > v_limit, 'version', v_version);
end $$;

-- Everything in a chat that changed after a version (new, edited, deleted, reacted, replied to, media
-- ready, moderated), thread replies included, oldest change first. When more remain, `version` is a
-- safe cursor for the next call.
create or replace function public.chat_sync(p_conversation uuid, p_since bigint, p_limit integer default 200) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  v_limit integer := least(greatest(coalesce(p_limit, 200), 1), 500);
  v_version bigint;
  v_ids uuid[];
  v_boundary bigint;
begin
  if not authz.chat_can_read(p_conversation, v_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  select last_version into v_version from public.conversations where id = p_conversation;
  -- The first version that does not fit; messages sharing it all wait for the next call.
  select m.version into v_boundary from public.chat_messages m
   where m.conversation_id = p_conversation and m.version > coalesce(p_since, 0)
   order by m.version offset v_limit limit 1;
  select coalesce(array_agg(id order by version, seq), '{}') into v_ids from public.chat_messages m
   where m.conversation_id = p_conversation and m.version > coalesce(p_since, 0)
     and (v_boundary is null or m.version < v_boundary);
  if v_boundary is not null and cardinality(v_ids) = 0 then
    select coalesce(array_agg(id order by version, seq), '{}') into v_ids from public.chat_messages m
     where m.conversation_id = p_conversation and m.version = v_boundary;
    return internal.chat_page_json(v_ids, v_user) || jsonb_build_object('has_more', true, 'version', v_boundary);
  end if;
  return internal.chat_page_json(v_ids, v_user)
         || jsonb_build_object('has_more', v_boundary is not null, 'version', case when v_boundary is null then v_version else v_boundary - 1 end);
end $$;

-- A thread: its first message and the replies, oldest first.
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
    select m.id, m.seq from public.chat_messages m where m.thread_root_id = p_root order by m.seq
     limit least(greatest(coalesce(p_limit, 300), 1), 1000)) x;
  return internal.chat_page_json(array[p_root] || v_ids, v_user) || jsonb_build_object('version', v_version);
end $$;

-- Search one chat's text (at least two characters), newest first.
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
       and not internal.chat_viewer_blocked(v_user, m.sender_id)
     order by m.seq desc limit least(greatest(coalesce(p_limit, 30), 1), 100)) x;
  return internal.chat_page_json(v_ids, v_user);
end $$;

-- Who reacted to a message (people the viewer blocked left out).
create or replace function public.chat_reactions_of(p_message uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  v_conv uuid;
begin
  select conversation_id into v_conv from public.chat_messages where id = p_message;
  if v_conv is null or not authz.chat_can_read(v_conv, v_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('emoji', r.emoji, 'user_id', p.id, 'name', p.display_name, 'avatar_path', p.avatar_path) order by r.created_at)
      from public.chat_reactions r join public.profiles p on p.id = r.user_id
     where r.message_id = p_message and not internal.chat_viewer_blocked(v_user, r.user_id)), '[]'::jsonb);
end $$;

-- Who has seen one of the viewer's group messages: only people who share read receipts, and only for a
-- viewer who shares theirs.
create or replace function public.chat_read_by(p_message uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  m public.chat_messages;
begin
  select * into m from public.chat_messages where id = p_message;
  if not found or not authz.chat_can_read(m.conversation_id, v_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  if m.sender_id is distinct from v_user
     or not coalesce((select chat_read_receipts from public.user_settings where user_id = v_user), true) then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('user_id', p.id, 'name', p.display_name, 'avatar_path', p.avatar_path, 'at', cp.last_read_at) order by cp.last_read_at)
      from public.conversation_prefs cp
      join public.profiles p on p.id = cp.user_id and p.status = 'active'
      join public.user_settings s on s.user_id = cp.user_id and s.chat_read_receipts
     where cp.conversation_id = m.conversation_id and cp.user_id <> v_user and cp.last_read_seq >= m.seq
       and cp.user_id in (select internal.chat_member_ids(m.conversation_id))), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Sending, editing, deleting, reacting
-- ---------------------------------------------------------------------------------------------
create or replace function internal.chat_object_size(p_path text) returns bigint
language sql stable security definer set search_path = pg_catalog, storage as $$
  select coalesce((o.metadata ->> 'size')::bigint, 0) from storage.objects o where o.bucket_id = 'chat-media' and o.name = p_path;
$$;

-- Reserves a photo, video or voice note for this chat and returns where to upload it. The upload policy
-- accepts only paths reserved here by the same person within the hour.
create or replace function public.chat_prepare_upload(p_conversation uuid, p_kind text, p_mime text, p_bytes bigint, p_duration_ms integer default null,
                                                     p_width integer default null, p_height integer default null, p_waveform smallint[] default null) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_user uuid := internal.require_user();
  v_block text := internal.chat_send_block(p_conversation, v_user);
  v_id uuid := gen_random_uuid();
  v_path text;
  v_thumb text;
  v_max_bytes bigint;
begin
  if v_block is not null then raise exception '%', v_block using errcode = case when v_block = 'messaging_suspended' then '55000' else '42501' end; end if;
  if p_kind = 'image' and not (internal.config_bool('chat_media_enabled') and internal.config_bool('photo_uploads_enabled'))
     or p_kind = 'video' and not internal.config_bool('chat_media_enabled')
     or p_kind = 'voice' and not internal.config_bool('chat_voice_enabled') then
    raise exception 'feature_paused' using errcode = '55000', hint = 'This is switched off for now. Please try again later.';
  end if;
  if not (p_kind = 'image' and p_mime = 'image/jpeg' or p_kind = 'video' and p_mime in ('video/mp4', 'video/quicktime') or p_kind = 'voice' and p_mime = 'audio/mp4') then
    raise exception 'unsupported_media' using errcode = '22023', detail = 'Send photos as JPEG, videos as MP4 or MOV and voice notes as M4A.';
  end if;
  v_max_bytes := case p_kind when 'video' then internal.config_int('chat_video_max_mb', 50)::bigint * 1048576 else 10485760 end;
  if p_bytes is null or p_bytes <= 0 or p_bytes > least(v_max_bytes, 52428800) then
    raise exception 'too_large' using errcode = '22023', detail = format('Files can be up to %s MB.', least(v_max_bytes, 52428800) / 1048576);
  end if;
  if p_kind = 'video' and (p_duration_ms is null or p_duration_ms > internal.config_int('chat_video_max_seconds', 60) * 1000 + 999) then
    raise exception 'too_long' using errcode = '22023', detail = format('Videos can be up to %s seconds.', internal.config_int('chat_video_max_seconds', 60));
  end if;
  if p_kind = 'voice' and (p_duration_ms is null or p_duration_ms < 500 or p_duration_ms > internal.config_int('chat_voice_max_seconds', 120) * 1000 + 999) then
    raise exception 'too_long' using errcode = '22023', detail = format('Voice notes can be up to %s seconds.', internal.config_int('chat_voice_max_seconds', 120));
  end if;
  if p_waveform is not null and (p_kind <> 'voice' or cardinality(p_waveform) > 64 or exists (select 1 from unnest(p_waveform) w where w < 0 or w > 100)) then
    raise exception 'invalid waveform' using errcode = '22023';
  end if;
  perform internal.enforce_rate_limit(v_user::text, 'chat_media', 60, 86400);
  v_path := p_conversation::text || '/' || v_id::text || case p_kind when 'image' then '.jpg' when 'voice' then '.m4a' else case when p_mime = 'video/quicktime' then '.mov' else '.mp4' end end;
  v_thumb := case when p_kind = 'video' then p_conversation::text || '/' || v_id::text || '.thumb.jpg' end;
  insert into public.chat_attachments (id, conversation_id, uploader_id, kind, mime, bytes, width, height, duration_ms, waveform, path, thumb_path)
  values (v_id, p_conversation, v_user, p_kind, p_mime, p_bytes, p_width, p_height, case when p_kind = 'image' then null else p_duration_ms end,
          case when p_kind = 'voice' then p_waveform end, v_path, v_thumb);
  return jsonb_build_object('id', v_id, 'bucket', 'chat-media', 'path', v_path, 'thumb_path', v_thumb);
end $$;

-- Sends a message (idempotent per client_id). Photos and videos are checked by a job before others
-- see them; voice notes are ready at once.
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

-- Own messages can be edited within the window; moderators keep the earlier text for 90 days.
create or replace function public.chat_edit(p_message uuid, p_body text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_user uuid := internal.require_user();
  m public.chat_messages;
  v_body text := nullif(btrim(coalesce(p_body, '')), '');
  v_block text;
  v_window integer := internal.config_int('chat_edit_window_minutes', 15);
  v_version bigint;
begin
  select * into m from public.chat_messages where id = p_message;
  if not found or m.sender_id is distinct from v_user or m.kind <> 'user' then raise exception 'forbidden' using errcode = '42501'; end if;
  if m.deleted_at is not null then raise exception 'message_deleted' using errcode = '22023'; end if;
  v_block := internal.chat_send_block(m.conversation_id, v_user);
  if v_block is not null then raise exception '%', v_block using errcode = case when v_block = 'messaging_suspended' then '55000' else '42501' end; end if;
  if v_window <= 0 or m.created_at < now() - make_interval(mins => v_window) then
    raise exception 'edit_window_closed' using errcode = '22023', detail = format('Messages can be edited for %s minutes after sending.', greatest(v_window, 0));
  end if;
  if v_body is null and not exists (select 1 from public.chat_attachments where message_id = m.id and status <> 'deleted') then
    raise exception 'empty_message' using errcode = '22023';
  end if;
  if char_length(coalesce(v_body, '')) > internal.config_int('chat_max_chars', 2000) then
    raise exception 'message_too_long' using errcode = '22023', detail = format('Messages can be up to %s characters.', internal.config_int('chat_max_chars', 2000));
  end if;
  if v_body is not distinct from m.body then return internal.chat_message_json(m, v_user); end if;
  select o_version into v_version from internal.chat_bump(m.conversation_id, false);
  insert into internal.chat_message_edits (message_id, previous_body) values (m.id, m.body);
  update public.chat_messages set body = v_body, edited_at = now(), version = v_version where id = m.id returning * into m;
  perform internal.chat_signal_change(m.conversation_id, v_version);
  return internal.chat_message_json(m, v_user);
end $$;

-- Empties a message for everyone (sender, moderator or system). Media leaves view at once and its files
-- go by job, unless held for a moderation case.
create or replace function internal.chat_scrub_message(p_message uuid, p_by text) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  m public.chat_messages;
  v_version bigint;
  v_paths text[];
begin
  select * into m from public.chat_messages where id = p_message;
  if not found or m.deleted_at is not null then return; end if;
  select o_version into v_version from internal.chat_bump(m.conversation_id, false);
  update public.chat_messages set body = null, mentions = '{}', deleted_at = now(), deleted_by = p_by, version = v_version where id = p_message;
  delete from public.chat_reactions where message_id = p_message;
  select coalesce(array_agg(p), '{}') into v_paths from (
    select a.path as p from public.chat_attachments a where a.message_id = p_message and a.status <> 'deleted'
    union all select a.thumb_path from public.chat_attachments a where a.message_id = p_message and a.status <> 'deleted' and a.thumb_path is not null) x
   where not exists (select 1 from internal.chat_held_media h where h.path = x.p);
  update public.chat_attachments set status = 'deleted' where message_id = p_message;
  if cardinality(v_paths) > 0 then
    perform internal.enqueue_job('media', 'delete_chat_media', jsonb_build_object('paths', to_jsonb(v_paths)), null, now());
  end if;
  perform internal.chat_signal_change(m.conversation_id, v_version);
end $$;

-- Delete for everyone: own messages, any time, even in a closed chat.
create or replace function public.chat_delete(p_message uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  m public.chat_messages;
begin
  select * into m from public.chat_messages where id = p_message;
  if not found or m.sender_id is distinct from v_user or m.kind <> 'user' or not authz.chat_can_read(m.conversation_id, v_user) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform internal.chat_scrub_message(p_message, 'sender');
  select * into m from public.chat_messages where id = p_message;
  return internal.chat_message_json(m, v_user);
end $$;

-- Sets (or with null clears) the viewer's reaction. Any single emoji; text is refused.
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
  v_block := internal.chat_send_block(m.conversation_id, v_user);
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

-- Read position (never moves back). Marks the chat's notifications read and, if the reader shares read
-- receipts, tells the chat.
create or replace function public.chat_mark_read(p_conversation uuid, p_seq bigint) returns bigint
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  v_last bigint;
  v_new bigint;
begin
  if not authz.chat_can_read(p_conversation, v_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  select last_seq into v_last from public.conversations where id = p_conversation;
  insert into public.conversation_prefs (user_id, conversation_id, last_read_seq, last_read_at)
  values (v_user, p_conversation, least(greatest(coalesce(p_seq, 0), 0), v_last), now())
  on conflict (user_id, conversation_id) do update
     set last_read_seq = excluded.last_read_seq, last_read_at = now(), updated_at = now()
   where public.conversation_prefs.last_read_seq < excluded.last_read_seq
  returning last_read_seq into v_new;
  update public.notifications set read_at = now()
   where user_id = v_user and category = 'message' and object_type = 'conversation' and object_id = p_conversation::text and read_at is null;
  if v_new is not null then
    if coalesce((select chat_read_receipts from public.user_settings where user_id = v_user), true) then
      perform internal.chat_signal('chat:' || p_conversation::text, 'read', jsonb_build_object('u', v_user, 's', v_new));
    end if;
    perform internal.chat_signal('inbox:' || v_user::text, 'inbox', jsonb_build_object('c', p_conversation));
  end if;
  return coalesce(v_new, (select last_read_seq from public.conversation_prefs where user_id = v_user and conversation_id = p_conversation));
end $$;

-- Mute a chat's pushes (mentions still come through).
create or replace function public.chat_set_muted(p_conversation uuid, p_muted boolean) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
begin
  if not authz.chat_can_read(p_conversation, v_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  insert into public.conversation_prefs (user_id, conversation_id, muted) values (v_user, p_conversation, coalesce(p_muted, false))
  on conflict (user_id, conversation_id) do update set muted = excluded.muted, updated_at = now();
  perform internal.chat_signal('inbox:' || v_user::text, 'inbox', jsonb_build_object('c', p_conversation));
end $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Reporting and moderation
-- ---------------------------------------------------------------------------------------------
-- A report captures the message and two messages either side as restricted evidence (never the whole
-- chat) and holds its media for the case.
create or replace function public.chat_report(p_message uuid, p_category text, p_details text default null) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_user uuid := internal.require_user();
  m public.chat_messages;
  c public.conversations;
  v_case uuid;
  v_report uuid;
  v_snap jsonb;
begin
  select * into m from public.chat_messages where id = p_message;
  if not found or not authz.chat_can_read(m.conversation_id, v_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  if m.kind <> 'user' or m.sender_id is null then raise exception 'nothing to report' using errcode = '22023'; end if;
  if m.sender_id = v_user then raise exception 'can_only_report_received_messages' using errcode = '22023'; end if;
  if m.deleted_at is not null then raise exception 'message_deleted' using errcode = '22023'; end if;
  perform internal.enforce_rate_limit(v_user::text, 'report', 20, 86400);
  select * into c from public.conversations where id = m.conversation_id;
  v_case := internal.open_moderation_case('message', m.id::text, p_category, m.sender_id);
  v_snap := jsonb_build_object(
    'conversation', jsonb_build_object('id', c.id, 'kind', c.kind, 'club_id', c.club_id),
    'reported', jsonb_build_object('id', m.id, 'sender_id', m.sender_id, 'body', m.body, 'created_at', m.created_at, 'edited_at', m.edited_at,
                                   'thread_root_id', m.thread_root_id,
                                   'earlier_text', (select jsonb_agg(e.previous_body order by e.edited_at) from internal.chat_message_edits e where e.message_id = m.id),
                                   'attachments', (select jsonb_agg(jsonb_build_object('kind', a.kind, 'mime', a.mime, 'path', a.path, 'thumb_path', a.thumb_path,
                                                                                       'duration_ms', a.duration_ms) order by a.position)
                                                     from public.chat_attachments a where a.message_id = m.id and a.status <> 'deleted')),
    'context', (select jsonb_agg(jsonb_build_object('id', x.id, 'sender_id', x.sender_id, 'body', x.body, 'created_at', x.created_at,
                                                    'kind', (select internal.chat_message_kind(cm) from public.chat_messages cm where cm.id = x.id)) order by x.seq)
                  from (
                    (select * from public.chat_messages b where b.conversation_id = m.conversation_id and b.thread_root_id is not distinct from m.thread_root_id
                        and b.seq < m.seq and b.deleted_at is null order by b.seq desc limit 2)
                    union all
                    (select * from public.chat_messages a where a.conversation_id = m.conversation_id and a.thread_root_id is not distinct from m.thread_root_id
                        and a.seq > m.seq and a.deleted_at is null order by a.seq limit 2)) x));
  insert into internal.moderation_evidence (case_id, evidence) values (v_case, v_snap);
  insert into internal.chat_held_media (path, case_id)
  select p, v_case from (
    select a.path as p from public.chat_attachments a where a.message_id = m.id and a.status <> 'deleted'
    union select a.thumb_path from public.chat_attachments a where a.message_id = m.id and a.status <> 'deleted' and a.thumb_path is not null) x
  on conflict (path) do nothing;
  insert into public.reports (reporter_id, object_type, object_id, category, details, case_id)
  values (v_user, 'message', m.id::text, p_category, left(p_details, 1000), v_case) returning id into v_report;
  return v_report;
end $$;

-- Case detail: a reported message now shows its current state (the evidence keeps what was reported).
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
    when 'club' then (select jsonb_build_object('name', cl.name, 'description', cl.description, 'rules', cl.rules, 'status', cl.status) from public.clubs cl where cl.id = c.object_id::uuid)
    when 'route' then (select jsonb_build_object('name', co.name, 'status', co.status) from public.courses co where co.id = c.object_id::uuid)
    when 'message' then case when c.object_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (
      select jsonb_build_object('body', ms.body, 'sender', ms.sender_id, 'created_at', ms.created_at, 'edited', ms.edited_at is not null,
                                'deleted', ms.deleted_at is not null, 'deleted_by', ms.deleted_by,
                                'chat', (select cv.kind from public.conversations cv where cv.id = ms.conversation_id),
                                'attachments', (select jsonb_agg(jsonb_build_object('kind', a.kind, 'mime', a.mime, 'path', a.path, 'thumb_path', a.thumb_path,
                                                                                    'duration_ms', a.duration_ms, 'status', a.status) order by a.position)
                                                  from public.chat_attachments a where a.message_id = ms.id))
        from public.chat_messages ms where ms.id = c.object_id::uuid) end
    else null end;
  return jsonb_build_object(
    'case', to_jsonb(c), 'object', v_object,
    'reports', (select jsonb_agg(jsonb_build_object('category', r.category, 'details', r.details, 'created_at', r.created_at)) from public.reports r where r.case_id = p_case),
    'evidence', (select jsonb_agg(e.evidence order by e.captured_at) from internal.moderation_evidence e where e.case_id = p_case),
    'actions', (select jsonb_agg(jsonb_build_object('action', a.action, 'reason', a.reason, 'at', a.created_at)) from internal.moderation_actions a where a.case_id = p_case)
  );
end $$;

-- Removing a reported message empties it for everyone ("Removed by a moderator"); the evidence and held
-- media stay with the case. Suspension needs no chat step: suspended accounts cannot use any chat RPC.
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
      else null;
    end case;
  elsif p_action = 'restore_content' then
    case c.object_type
      when 'post' then update public.posts set status = 'published', removed_reason = null where id = c.object_id::uuid and status = 'removed';
      when 'comment' then update public.comments set status = 'visible' where id = c.object_id::uuid and status = 'removed';
      when 'club' then update public.clubs set status = 'active' where id = c.object_id::uuid and status = 'suspended';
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

-- ---------------------------------------------------------------------------------------------
-- 10. Groups, blocks and lifecycle
-- ---------------------------------------------------------------------------------------------
-- A note in the chat (joined, left, removed, renamed, created). Notes count for order but are not unread.
create or replace function internal.chat_system_message(p_conversation uuid, p_event jsonb) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_seq bigint;
  v_version bigint;
begin
  select o_seq, o_version into v_seq, v_version from internal.chat_bump(p_conversation, true);
  insert into public.chat_messages (conversation_id, seq, version, kind, system_event) values (p_conversation, v_seq, v_version, 'system', p_event);
  perform internal.chat_signal_change(p_conversation, v_version);
end $$;

-- Every group has its chat from the start.
create or replace function internal.chat_on_club_insert() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if new.kind = 'group' then
    insert into public.conversations (kind, club_id, created_by) values ('group', new.id, new.created_by) on conflict do nothing;
  end if;
  return null;
end $$;
drop trigger if exists clubs_chat_insert on public.clubs;
create trigger clubs_chat_insert after insert on public.clubs for each row execute function internal.chat_on_club_insert();

-- A suspended or closed group's chat stops taking messages; a renamed group says so in its chat.
create or replace function internal.chat_on_club_update() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_conv uuid;
  v_version bigint;
begin
  if new.kind <> 'group' then return null; end if;
  select id into v_conv from public.conversations where club_id = new.id;
  if v_conv is null then return null; end if;
  if new.status is distinct from old.status then
    update public.conversations set frozen = new.status <> 'active', frozen_reason = case when new.status = 'active' then null else 'group_' || new.status end
     where id = v_conv;
    select o_version into v_version from internal.chat_bump(v_conv, false);
    perform internal.chat_signal_change(v_conv, v_version);
  end if;
  if new.name is distinct from old.name and new.status = 'active' then
    perform internal.chat_system_message(v_conv, jsonb_build_object('event', 'renamed', 'name', new.name, 'by', auth.uid()));
  end if;
  return null;
end $$;
drop trigger if exists clubs_chat_update on public.clubs;
create trigger clubs_chat_update after update of name, status on public.clubs for each row execute function internal.chat_on_club_update();

-- Group chat follows membership directly (no sync): notes for joining and leaving, and the person's chat
-- list is told.
create or replace function internal.on_group_membership_change() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_club uuid := coalesce(new.club_id, old.club_id);
  v_user uuid := coalesce(new.user_id, old.user_id);
  v_conv uuid;
  v_last bigint;
  v_created_by uuid;
  v_event text;
begin
  select c.id, c.last_seq, cl.created_by into v_conv, v_last, v_created_by
    from public.conversations c join public.clubs cl on cl.id = c.club_id
   where c.club_id = v_club and cl.kind = 'group' and cl.status = 'active';
  if v_conv is null then return null; end if;
  v_event := case
    when tg_op = 'INSERT' and new.state = 'active' then 'joined'
    when tg_op = 'UPDATE' and new.state = 'active' and old.state <> 'active' then 'joined'
    when tg_op = 'UPDATE' and old.state = 'active' and new.state = 'left' then 'left'
    when tg_op = 'UPDATE' and old.state = 'active' and new.state = 'removed' then 'removed'
    when tg_op = 'DELETE' and old.state = 'active' then 'left'
  end;
  if v_event is null then return null; end if;
  if v_event = 'joined' and v_last = 0 and v_user = v_created_by then v_event := 'created'; end if;
  perform internal.chat_system_message(v_conv, jsonb_build_object('event', v_event, 'user_id', v_user));
  perform internal.chat_signal('inbox:' || v_user::text, 'inbox', jsonb_build_object('c', v_conv));
  return null;
end $$;

-- Blocking closes the DM at once (both directions); unblocking reopens it when no block is left.
create or replace function internal.chat_sync_block(p_a uuid, p_b uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_conv uuid;
  v_frozen boolean := authz.is_blocked(p_a, p_b);
  v_version bigint;
begin
  update public.conversations set frozen = v_frozen, frozen_reason = case when v_frozen then 'block' end, updated_at = now()
   where kind = 'dm' and member_a = least(p_a, p_b) and member_b = greatest(p_a, p_b) and frozen is distinct from v_frozen
  returning id into v_conv;
  if v_conv is not null then
    select o_version into v_version from internal.chat_bump(v_conv, false);
    perform internal.chat_signal_change(v_conv, v_version);
  end if;
end $$;

create or replace function public.block_user(p_target uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_user uuid := internal.require_user();
begin
  if p_target = v_user then raise exception 'cannot block yourself'; end if;
  insert into public.blocks (blocker_id, blocked_id) values (v_user, p_target) on conflict do nothing;
  delete from public.follows where (follower_id = v_user and followee_id = p_target) or (follower_id = p_target and followee_id = v_user);
  delete from public.reactions r using public.posts p where r.post_id = p.id and p.author_id = v_user and r.user_id = p_target;
  perform internal.chat_sync_block(v_user, p_target);
end $$;

create or replace function public.unblock_user(p_target uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_user uuid := internal.require_user();
begin
  delete from public.blocks where blocker_id = v_user and blocked_id = p_target;
  perform internal.chat_sync_block(v_user, p_target);
end $$;

-- Account deletion (the job's chat step): the runner's DMs go entirely (both sides), their group
-- messages are emptied (so threads and order survive) and their reactions and read state go. Returns the
-- media files to delete; files held for a moderation case stay until the case is purged.
create or replace function internal.chat_erase_user(p_user uuid) returns text[]
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_paths text[];
  r record;
  v_version bigint;
begin
  select coalesce(array_agg(distinct p), '{}') into v_paths from (
    select a.path as p from public.chat_attachments a
      left join public.conversations c on c.id = a.conversation_id
     where a.uploader_id = p_user or (c.kind = 'dm' and p_user in (c.member_a, c.member_b))
    union all
    select a.thumb_path from public.chat_attachments a
      left join public.conversations c on c.id = a.conversation_id
     where a.thumb_path is not null and (a.uploader_id = p_user or (c.kind = 'dm' and p_user in (c.member_a, c.member_b)))) x
   where p is not null and not exists (select 1 from internal.chat_held_media h where h.path = x.p);
  delete from public.conversations where kind = 'dm' and p_user in (member_a, member_b);
  delete from internal.chat_message_edits e using public.chat_messages m where e.message_id = m.id and m.sender_id = p_user;
  for r in select distinct conversation_id from public.chat_messages where sender_id = p_user loop
    select o_version into v_version from internal.chat_bump(r.conversation_id, false);
    update public.chat_messages
       set body = null, mentions = '{}', client_id = null, sender_id = null, version = v_version,
           deleted_at = coalesce(deleted_at, now()), deleted_by = coalesce(deleted_by, 'system')
     where conversation_id = r.conversation_id and sender_id = p_user;
    perform internal.chat_signal_change(r.conversation_id, v_version, false);
  end loop;
  update public.chat_attachments set status = 'deleted', uploader_id = null where uploader_id = p_user;
  delete from public.chat_reactions where user_id = p_user;
  delete from public.conversation_prefs where user_id = p_user;
  update public.chat_messages set mentions = array_remove(mentions, p_user) where p_user = any (mentions);
  return v_paths;
end $$;

-- A closed group's chat goes with it (the close_club job deletes the files this returns).
create or replace function internal.chat_close_group(p_club uuid) returns text[]
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_paths text[];
begin
  select coalesce(array_agg(distinct p), '{}') into v_paths from (
    select a.path as p from public.chat_attachments a join public.conversations c on c.id = a.conversation_id where c.club_id = p_club
    union all
    select a.thumb_path from public.chat_attachments a join public.conversations c on c.id = a.conversation_id where c.club_id = p_club and a.thumb_path is not null) x
   where p is not null and not exists (select 1 from internal.chat_held_media h where h.path = x.p);
  delete from public.conversations where club_id = p_club;
  return v_paths;
end $$;

-- Retention: edit history 90 days; unsent reservations a day; held media until 90 days after its case.
create or replace function internal.chat_purge() returns integer
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_paths text[];
  v_n integer := 0;
begin
  delete from internal.chat_message_edits where edited_at < now() - interval '90 days';
  with gone as (
    delete from public.chat_attachments where status = 'pending' and message_id is null and created_at < now() - interval '1 day'
    returning path, thumb_path)
  select coalesce(array_agg(p), '{}') into v_paths from (select path as p from gone union all select thumb_path from gone where thumb_path is not null) x;
  with released as (
    delete from internal.chat_held_media h using public.moderation_cases c
     where c.id = h.case_id and c.resolved_at < now() - interval '90 days'
    returning h.path)
  select v_paths || coalesce(array_agg(r.path), '{}') into v_paths from released r
   where not exists (select 1 from public.chat_attachments a where (a.path = r.path or a.thumb_path = r.path) and a.status <> 'deleted');
  v_n := cardinality(v_paths);
  if v_n > 0 then
    perform internal.enqueue_job('media', 'delete_chat_media', jsonb_build_object('paths', to_jsonb(v_paths)), null, now());
  end if;
  return v_n;
end $$;

-- The daily purge, as before plus chat.
create or replace function internal.purge_expired() returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_evidence integer;
  v_chat integer;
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
  -- Held chat media is released first (it looks its case up), then the evidence goes.
  v_chat := internal.chat_purge();
  delete from internal.moderation_evidence e using public.moderation_cases c
   where c.id = e.case_id and c.resolved_at < now() - interval '90 days';
  update public.data_exports set status = 'expired' where status = 'ready' and expires_at < now();
  return jsonb_build_object('evidence_candidates', v_evidence, 'chat_files', v_chat);
end $$;

-- Badges: chat has its own unread count; the bell leaves chat out.
create or replace function public.badge_counts() returns jsonb
language sql stable security definer set search_path = pg_catalog, public, internal as $$
  select jsonb_build_object(
    'notifications', (select count(*) from public.notifications where user_id = auth.uid() and read_at is null and category <> 'message'),
    'messages', coalesce(internal.chat_unread_conversations(auth.uid()), 0),
    'follow_requests', (select count(*) from public.follows where followee_id = auth.uid() and state = 'pending'),
    'club_invites', (select count(*) from public.club_memberships where user_id = auth.uid() and state = 'invited'));
$$;

-- Groups that exist already get their chat.
insert into public.conversations (kind, club_id, created_by)
select 'group', cl.id, cl.created_by from public.clubs cl
 where cl.kind = 'group' and cl.status <> 'archived' and not exists (select 1 from public.conversations c where c.club_id = cl.id);

-- Stream jobs that can no longer run (their handlers are gone).
delete from internal.jobs where kind in ('sync_block', 'deactivate_user', 'moderate_message', 'configure_stream', 'sync_group_chat') and status <> 'running';

-- Conversations: members read their own (DM side or group membership); writes only through RPCs.
alter policy conversations_member_read on public.conversations using (authz.chat_can_read(id, (select auth.uid())));
alter policy conversation_prefs_own on public.conversation_prefs using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and authz.chat_can_read(conversation_id, (select auth.uid())));

-- The media job's verdict on one photo or video. When nothing of the message is left in processing, the
-- chat is told (a new version), so others see the media, or a "could not be sent" note. Rejected files go.
create or replace function internal.chat_media_result(p_attachment uuid, p_ok boolean, p_reason text default null,
                                                      p_width integer default null, p_height integer default null, p_bytes bigint default null) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  a public.chat_attachments;
  v_version bigint;
begin
  update public.chat_attachments
     set status = case when p_ok then 'ready' else 'rejected' end,
         reject_reason = case when p_ok then null else left(coalesce(p_reason, 'unsupported'), 200) end,
         width = coalesce(p_width, width), height = coalesce(p_height, height), bytes = coalesce(nullif(p_bytes, 0), bytes)
   where id = p_attachment and status = 'processing'
  returning * into a;
  if not found then return; end if;
  if not p_ok then
    perform internal.enqueue_job('media', 'delete_chat_media',
      jsonb_build_object('paths', to_jsonb(array_remove(array[a.path, a.thumb_path], null))), null, now());
  end if;
  if a.message_id is null or exists (select 1 from public.chat_attachments where message_id = a.message_id and status = 'processing') then return; end if;
  select o_version into v_version from internal.chat_bump(a.conversation_id, false);
  update public.chat_messages set version = v_version where id = a.message_id;
  perform internal.chat_signal_change(a.conversation_id, v_version, false);
end $$;

-- ---------------------------------------------------------------------------------------------
-- 11. Storage: chat-media (private)
-- ---------------------------------------------------------------------------------------------
-- `<conversation>/<attachment>.<ext>` and `<conversation>/<attachment>.thumb.jpg` for video posters.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-media', 'chat-media', false, 52428800, array['image/jpeg', 'video/mp4', 'video/quicktime', 'audio/mp4'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Uploads only to a path reserved by the same person within the hour, while it is still unsent.
create or replace function authz.chat_upload_allowed(p_name text, p_user uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public as $$
  select p_user is not null and exists (
    select 1 from public.chat_attachments a
     where (a.path = p_name or a.thumb_path = p_name) and a.uploader_id = p_user and a.status = 'pending'
       and a.created_at > now() - interval '1 hour');
$$;

-- Reading: the uploader, members of the chat once the media is ready and its message is not deleted, and
-- moderators for media held by a case.
create or replace function authz.chat_media_readable(p_name text, p_user uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public, internal, authz as $$
  select p_user is not null and (
    exists (
      select 1 from public.chat_attachments a
       where (a.path = p_name or a.thumb_path = p_name) and a.status <> 'deleted'
         and (a.uploader_id = p_user
           or (a.status = 'ready' and a.message_id is not null and authz.chat_can_read(a.conversation_id, p_user)
               and exists (select 1 from public.chat_messages m where m.id = a.message_id and m.deleted_at is null))))
    or (exists (select 1 from internal.chat_held_media h where h.path = p_name) and authz.has_role(p_user, 'moderator')));
$$;

drop policy if exists chat_media_insert on storage.objects;
create policy chat_media_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-media' and authz.chat_upload_allowed(name, (select auth.uid())));
drop policy if exists chat_media_update on storage.objects;
create policy chat_media_update on storage.objects for update to authenticated
  using (bucket_id = 'chat-media' and authz.chat_upload_allowed(name, (select auth.uid())))
  with check (bucket_id = 'chat-media' and authz.chat_upload_allowed(name, (select auth.uid())));
drop policy if exists chat_media_select on storage.objects;
create policy chat_media_select on storage.objects for select to authenticated
  using (bucket_id = 'chat-media' and authz.chat_media_readable(name, (select auth.uid())));

-- ---------------------------------------------------------------------------------------------
-- 12. Grants
-- ---------------------------------------------------------------------------------------------
revoke execute on function
  internal.chat_member_ids(uuid), internal.chat_send_block(uuid, uuid), internal.chat_bump(uuid, boolean),
  internal.chat_signal(text, text, jsonb), internal.chat_signal_change(uuid, bigint, boolean), internal.chat_viewer_blocked(uuid, uuid),
  internal.chat_message_kind(public.chat_messages), internal.chat_message_json(public.chat_messages, uuid), internal.chat_people_json(uuid[]),
  internal.chat_page_json(uuid[], uuid), internal.chat_preview_json(public.chat_messages, uuid), internal.chat_unread(uuid, uuid, bigint, integer),
  internal.chat_unread_conversations(uuid), internal.kick_job_runner(), internal.chat_notify(uuid, text, public.chat_messages, public.conversations, text),
  internal.chat_notify_message(public.chat_messages, public.conversations), internal.chat_object_size(text), internal.chat_scrub_message(uuid, text),
  internal.chat_system_message(uuid, jsonb), internal.chat_on_club_insert(), internal.chat_on_club_update(), internal.chat_sync_block(uuid, uuid),
  internal.chat_erase_user(uuid), internal.chat_close_group(uuid), internal.chat_purge(),
  internal.chat_media_result(uuid, boolean, text, integer, integer, bigint)
from public, anon, authenticated;
grant execute on function
  internal.chat_member_ids(uuid), internal.chat_send_block(uuid, uuid), internal.chat_bump(uuid, boolean),
  internal.chat_signal(text, text, jsonb), internal.chat_signal_change(uuid, bigint, boolean), internal.chat_viewer_blocked(uuid, uuid),
  internal.chat_message_kind(public.chat_messages), internal.chat_message_json(public.chat_messages, uuid), internal.chat_people_json(uuid[]),
  internal.chat_page_json(uuid[], uuid), internal.chat_preview_json(public.chat_messages, uuid), internal.chat_unread(uuid, uuid, bigint, integer),
  internal.chat_unread_conversations(uuid), internal.kick_job_runner(), internal.chat_notify(uuid, text, public.chat_messages, public.conversations, text),
  internal.chat_notify_message(public.chat_messages, public.conversations), internal.chat_object_size(text), internal.chat_scrub_message(uuid, text),
  internal.chat_system_message(uuid, jsonb), internal.chat_on_club_insert(), internal.chat_on_club_update(), internal.chat_sync_block(uuid, uuid),
  internal.chat_erase_user(uuid), internal.chat_close_group(uuid), internal.chat_purge(),
  internal.chat_media_result(uuid, boolean, text, integer, integer, bigint)
to service_role;
-- Policy helpers run as the caller.
revoke execute on function authz.chat_can_read(uuid, uuid), authz.chat_topic_allowed(text, uuid, boolean),
  authz.chat_upload_allowed(text, uuid), authz.chat_media_readable(text, uuid) from public, anon;
grant execute on function authz.chat_can_read(uuid, uuid), authz.chat_topic_allowed(text, uuid, boolean),
  authz.chat_upload_allowed(text, uuid), authz.chat_media_readable(text, uuid) to authenticated, service_role;
do $$
declare
  f text;
  rpc text[] := array['chat_open_dm', 'chat_open_group', 'chat_inbox', 'chat_conversation', 'chat_messages', 'chat_sync', 'chat_thread',
                      'chat_search', 'chat_reactions_of', 'chat_read_by', 'chat_prepare_upload', 'chat_send', 'chat_edit', 'chat_delete',
                      'chat_react', 'chat_mark_read', 'chat_set_muted', 'chat_report', 'block_user', 'unblock_user', 'badge_counts'];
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
