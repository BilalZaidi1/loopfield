-- Console users: back-office accounts of their own (owner's decision, 4 Dec 2026).
--
-- Runners use the app and console users use the console; no account is ever both. Roles can be held only
-- by console users, a console user has no runner profile (so never appears among runners and cannot use the
-- app), and a runner account can no longer be given a role.
--
-- A console user is added on the console's Users page through the console-users edge function: the
-- function asks internal.console_invite for a one-time token, creates the auth user with that token in its
-- user metadata, and internal.handle_new_user makes the new account a console user instead of a runner.
-- The first admin of a new project is converted in SQL from a fresh auth user (internal.make_console_user,
-- docs/BACK_OFFICE.md "First admin").
--
-- Data: an account holding a live role that never became a runner (no finished onboarding, no runs) becomes
-- a console user and loses its empty runner profile; a runner account holding a role loses the role.
-- Columns that record which staff member did something now point at auth.users, since a console user has no
-- profile. Every UPDATE and DELETE in a function has a WHERE clause (the Data API's safeupdate).

-- ---------------------------------------------------------------------------------------------
-- Accounts
-- ---------------------------------------------------------------------------------------------
create table internal.console_users (
  user_id uuid primary key references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  status text not null default 'active' check (status in ('active', 'disabled')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  status_changed_at timestamptz,
  -- Last set-password or reset email, so they cannot be sent more than once a minute.
  password_email_at timestamptz
);
create index console_users_created_by_idx on internal.console_users (created_by);
create trigger console_users_touch before update on internal.console_users for each row execute function internal.touch_updated_at();
comment on table internal.console_users is
  'Back-office accounts. Only console users hold roles (public.staff_roles); they have no runner profile and cannot use the app.';

-- One-time tokens linking a new auth user to the console user it was created for (kept briefly).
create table internal.console_invites (
  token text primary key check (char_length(token) = 48),
  email extensions.citext not null,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  roles text[] not null check (cardinality(roles) > 0),
  invited_by uuid references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_by uuid references auth.users (id) on delete set null,
  used_at timestamptz
);
create index console_invites_email_idx on internal.console_invites (email);
create index console_invites_invited_by_idx on internal.console_invites (invited_by);
create index console_invites_used_by_idx on internal.console_invites (used_by);

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------
/** An active console user: may use the console now. */
create or replace function authz.is_console_user(p_user uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, internal as $$
  select exists (select 1 from internal.console_users c where c.user_id = p_user and c.status = 'active');
$$;

/** How the console names whoever did something: a console user by name, an older runner account by @handle. */
create or replace function internal.person_label(p_user uuid) returns text
language sql stable security definer set search_path = pg_catalog, public, internal as $$
  select coalesce((select c.name from internal.console_users c where c.user_id = p_user),
                  (select '@' || p.handle::text from public.profiles p where p.id = p_user));
$$;

/** What someone's roles give them, whether or not their account is active (admins hold every permission). */
create or replace function internal.granted_permissions(p_user uuid) returns text[]
language sql stable security definer set search_path = pg_catalog, public, internal as $$
  select case
    when exists (select 1 from public.staff_roles where user_id = p_user and revoked_at is null and role = 'admin')
      then array(select key from internal.staff_permissions order by sort)
    else array(
      select distinct p from public.staff_roles sr join internal.staff_role_defs d on d.key = sr.role, unnest(d.permissions) p
       where sr.user_id = p_user and sr.revoked_at is null order by p)
  end;
$$;

-- Role checks: only active console users hold roles. A disabled console user keeps their roles (re-enabling
-- restores them) but passes no check.
create or replace function authz.has_role(p_user uuid, p_role text) returns boolean
language sql stable security definer set search_path = pg_catalog, public, internal as $$
  select exists (
    select 1 from public.staff_roles sr
      join internal.staff_role_defs d on d.key = sr.role
      join internal.console_users c on c.user_id = sr.user_id and c.status = 'active'
     where sr.user_id = p_user and sr.revoked_at is null
       and (d.key = 'admin' or (p_role <> 'admin' and authz.permission_for(p_role) = any (d.permissions)))
  );
$$;

create or replace function authz.staff_permissions(p_user uuid) returns text[]
language sql stable security definer set search_path = pg_catalog, public, internal, authz as $$
  select case when authz.is_console_user(p_user) then internal.granted_permissions(p_user) else '{}'::text[] end;
$$;

create or replace function internal.require_any_staff() returns uuid
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v uuid := auth.uid();
begin
  if v is null or not authz.is_console_user(v)
     or not exists (select 1 from public.staff_roles s where s.user_id = v and s.revoked_at is null) then
    raise exception 'requires a staff role' using errcode = '42501';
  end if;
  perform internal.require_mfa_if_enabled();
  return v;
end $$;

/** Granting or removing a role: never one with permissions you do not hold, and only admins grant admin. */
create or replace function internal.assert_can_grant(p_actor uuid, p_role text) returns internal.staff_role_defs
language plpgsql stable security definer set search_path = pg_catalog, internal, authz as $$
declare
  v_def internal.staff_role_defs;
begin
  select * into v_def from internal.staff_role_defs where key = p_role;
  if not found then raise exception 'unknown role %', p_role using errcode = '22023'; end if;
  if (p_role = 'admin' or not (v_def.permissions <@ authz.staff_permissions(p_actor))) and not authz.has_role(p_actor, 'admin') then
    raise exception 'only an admin can grant or remove the % role', v_def.label using errcode = '42501';
  end if;
  return v_def;
end $$;

/**
 * Managing another console user (roles, name, status, password emails) needs every permission they hold, so
 * nobody can lock out or take over someone with more access than themselves. Admins manage everyone.
 */
create or replace function internal.assert_can_manage(p_actor uuid, p_target uuid) returns internal.console_users
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  c internal.console_users;
begin
  select * into c from internal.console_users where user_id = p_target;
  if not found then raise exception 'roles are only for console users; add them on the Users page' using errcode = 'P0002'; end if;
  if not authz.has_role(p_actor, 'admin') and (
       exists (select 1 from public.staff_roles s where s.user_id = p_target and s.role = 'admin' and s.revoked_at is null)
       or not (internal.granted_permissions(p_target) <@ authz.staff_permissions(p_actor))) then
    raise exception 'only an admin can manage someone with more access than you' using errcode = '42501';
  end if;
  return c;
end $$;

/** Managing console users needs the users permission and an MFA-verified session, whatever ops_require_mfa says. */
create or replace function internal.assert_console_manager(p_actor uuid, p_aal text) returns void
language plpgsql stable security definer set search_path = pg_catalog, internal, authz as $$
begin
  if p_actor is null or not authz.has_role(p_actor, 'staff') then
    raise exception 'requires the users permission' using errcode = '42501';
  end if;
  if coalesce(p_aal, '') <> 'aal2' then
    raise exception 'managing console users needs an MFA-verified session' using errcode = '42501';
  end if;
end $$;

/** Creates the console user for an auth user that has no runner profile. */
create or replace function internal.create_console_account(p_user uuid, p_name text, p_roles text[], p_by uuid,
                                                           p_action text default 'console_user_created') returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
begin
  insert into internal.console_users (user_id, name, created_by) values (p_user, btrim(p_name), p_by);
  -- Marks the account in its JWT (app_metadata), so the app and the auth emails can tell it is a console account.
  update auth.users set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"loopfield_account": "console"}'::jsonb
   where id = p_user;
  insert into public.staff_roles (user_id, role, granted_by)
  select p_user, r, p_by from unnest(coalesce(p_roles, '{}'::text[])) r
  on conflict (user_id, role) do update set revoked_at = null, granted_by = excluded.granted_by, granted_at = now();
  perform internal.audit(p_by, case when p_by is null then 'system' else 'staff' end, p_action, 'console_user', p_user::text,
    jsonb_build_object('name', btrim(p_name),
                       'roles', coalesce((select jsonb_agg(s.role order by s.role) from public.staff_roles s
                                           where s.user_id = p_user and s.revoked_at is null), '[]'::jsonb)));
end $$;

/**
 * Turns a fresh auth user into a console user: the first admin of a new project (create the user in the
 * Supabase dashboard, then run this) and the 4 Dec migration. The empty runner profile made at sign-up is
 * removed; an account already used as a runner is refused, since a console user needs an address of its own.
 */
create or replace function internal.make_console_user(p_user uuid, p_name text, p_roles text[] default '{}', p_by uuid default null) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  p public.profiles;
begin
  if char_length(btrim(coalesce(p_name, ''))) not between 1 and 60 then raise exception 'give the console user a name of 1 to 60 characters' using errcode = '22023'; end if;
  if exists (select 1 from internal.console_users where user_id = p_user) then raise exception 'already a console user' using errcode = '23505'; end if;
  if not exists (select 1 from auth.users where id = p_user) then raise exception 'no such account' using errcode = 'P0002'; end if;
  select * into p from public.profiles where id = p_user;
  if found then
    if p.onboarding_completed_at is not null or exists (select 1 from public.activities a where a.user_id = p_user) then
      raise exception 'this account is used as a runner; a console user needs an email address of their own' using errcode = '22023';
    end if;
    -- Its settings, preferences and any queued welcome email go with it.
    delete from public.profiles where id = p_user;
  end if;
  perform internal.create_console_account(p_user, p_name, p_roles, p_by, 'console_user_converted');
end $$;

-- ---------------------------------------------------------------------------------------------
-- Columns naming a staff member point at auth.users (console users have no profile)
-- ---------------------------------------------------------------------------------------------
alter table public.staff_roles drop constraint staff_roles_user_id_fkey;
alter table public.staff_roles drop constraint staff_roles_granted_by_fkey;
alter table internal.staff_preferences drop constraint staff_preferences_user_id_fkey;
alter table internal.saved_queries drop constraint saved_queries_owner_id_fkey;

do $$
declare
  r record;
  v_con text;
begin
  for r in
    select * from (values
      ('public.competitions', 'created_by'), ('public.exclusion_zones', 'created_by'), ('public.route_proposals', 'reviewed_by'),
      ('public.integrity_cases', 'assigned_to'), ('public.appeals', 'decided_by'), ('public.moderation_cases', 'assigned_to'),
      ('public.support_tickets', 'assigned_to'), ('public.support_messages', 'author_id'), ('internal.config_history', 'actor_id'),
      ('internal.staff_role_defs', 'created_by'), ('internal.rule_versions', 'created_by'), ('internal.rule_next', 'set_by')) t(tbl, col)
  loop
    select c.conname into v_con
      from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.conrelid = r.tbl::regclass and c.contype = 'f' and c.confrelid = 'public.profiles'::regclass
       and cardinality(c.conkey) = 1 and a.attname = r.col;
    if v_con is null then raise exception 'expected a foreign key from %.% to public.profiles', r.tbl, r.col; end if;
    execute format('alter table %s drop constraint %I', r.tbl, v_con);
    execute format('alter table %s add constraint %I foreign key (%I) references auth.users (id) on delete set null', r.tbl, v_con, r.col);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Existing role holders
-- ---------------------------------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in
    select p.id, p.display_name,
           (p.onboarding_completed_at is not null or exists (select 1 from public.activities a where a.user_id = p.id)) as is_runner
      from public.profiles p
     where exists (select 1 from public.staff_roles s where s.user_id = p.id and s.revoked_at is null)
     order by p.created_at
  loop
    if r.is_runner then
      perform internal.audit(null, 'system', 'runner_roles_removed', 'profile', r.id::text, jsonb_build_object(
        'roles', (select jsonb_agg(s.role order by s.role) from public.staff_roles s where s.user_id = r.id and s.revoked_at is null),
        'reason', 'Runner accounts cannot hold roles; console users have accounts of their own.'));
    else
      perform internal.make_console_user(r.id, coalesce(nullif(btrim(r.display_name), ''), 'Console user'));
    end if;
  end loop;
end $$;

-- Grants on runner accounts (live or revoked) go; history stays in the audit log.
delete from public.staff_roles s where not exists (select 1 from internal.console_users c where c.user_id = s.user_id);
delete from internal.staff_preferences s where not exists (select 1 from internal.console_users c where c.user_id = s.user_id);
delete from internal.saved_queries q where not exists (select 1 from internal.console_users c where c.user_id = q.owner_id);

alter table public.staff_roles add constraint staff_roles_user_id_fkey foreign key (user_id) references internal.console_users (user_id) on delete cascade;
alter table public.staff_roles add constraint staff_roles_granted_by_fkey foreign key (granted_by) references auth.users (id) on delete set null;
alter table internal.staff_preferences add constraint staff_preferences_user_id_fkey foreign key (user_id) references internal.console_users (user_id) on delete cascade;
alter table internal.saved_queries add constraint saved_queries_owner_id_fkey foreign key (owner_id) references internal.console_users (user_id) on delete cascade;

-- An account is a runner or a console user, never both.
create or replace function internal.guard_account_kind() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
begin
  if tg_table_name = 'console_users' then
    if exists (select 1 from public.profiles where id = new.user_id) then
      raise exception 'a runner account cannot be a console user' using errcode = '23514';
    end if;
  elsif exists (select 1 from internal.console_users where user_id = new.id) then
    raise exception 'a console account cannot have a runner profile' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger console_users_not_runner before insert on internal.console_users for each row execute function internal.guard_account_kind();
create trigger profiles_not_console before insert on public.profiles for each row execute function internal.guard_account_kind();

-- ---------------------------------------------------------------------------------------------
-- New auth users: a console user added on the Users page, otherwise a runner
-- ---------------------------------------------------------------------------------------------
create or replace function internal.handle_new_user() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_handle text := 'runner_' || substr(replace(new.id::text, '-', ''), 1, 10);
  v_token text := new.raw_user_meta_data ->> 'console_invite';
  v_invite internal.console_invites;
begin
  -- The console-users function passes a one-time token that internal.console_invite issued for this exact
  -- address moments earlier. Anything else, a forged or stale token included, signs up a runner.
  if v_token is not null and new.email is not null then
    select * into v_invite from internal.console_invites i
     where i.token = v_token and i.email = new.email::extensions.citext and i.used_at is null and i.expires_at > now()
       for update;
    if found then
      update internal.console_invites set used_at = now(), used_by = new.id where token = v_token;
      update auth.users set raw_user_meta_data = raw_user_meta_data - 'console_invite' where id = new.id;
      perform internal.create_console_account(new.id, v_invite.name, v_invite.roles, v_invite.invited_by);
      return new;
    end if;
  end if;
  insert into public.profiles (id, handle, display_name) values (new.id, v_handle, 'New runner')
    on conflict (id) do nothing;
  insert into public.user_settings (user_id) values (new.id) on conflict do nothing;
  insert into public.notification_prefs (user_id) values (new.id) on conflict do nothing;
  return new;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Who is signed in
-- ---------------------------------------------------------------------------------------------
-- Console users get their name, email, status, roles and permissions; runners (the app reads its account
-- status here) get their profile and no roles. The keys older console and app builds read stay.
create or replace function public.ops_whoami() returns jsonb
language sql stable security definer set search_path = pg_catalog, public, internal, authz as $$
  select case when c.user_id is not null then jsonb_build_object(
      'user_id', c.user_id, 'kind', 'console', 'name', c.name, 'display_name', c.name, 'handle', null,
      'email', (select u.email from auth.users u where u.id = c.user_id), 'status', c.status,
      'roles', coalesce((select jsonb_agg(s.role order by s.role) from public.staff_roles s where s.user_id = c.user_id and s.revoked_at is null), '[]'::jsonb),
      'role_labels', coalesce((select jsonb_agg(d.label order by d.label) from public.staff_roles s join internal.staff_role_defs d on d.key = s.role
                                where s.user_id = c.user_id and s.revoked_at is null), '[]'::jsonb),
      'permissions', to_jsonb(authz.staff_permissions(c.user_id)),
      'require_mfa', coalesce((select a.value = 'true'::jsonb from public.app_config a where a.key = 'ops_require_mfa'), false))
    else jsonb_build_object(
      'user_id', p.id, 'kind', 'runner', 'handle', p.handle, 'display_name', p.display_name, 'avatar_path', p.avatar_path, 'status', p.status,
      'roles', '[]'::jsonb, 'role_labels', '[]'::jsonb, 'permissions', '[]'::jsonb,
      'require_mfa', coalesce((select a.value = 'true'::jsonb from public.app_config a where a.key = 'ops_require_mfa'), false))
    end
    from (select auth.uid() as uid) me
    left join internal.console_users c on c.user_id = me.uid
    left join public.profiles p on p.id = me.uid
   where c.user_id is not null or p.id is not null;
$$;

-- ---------------------------------------------------------------------------------------------
-- Users page
-- ---------------------------------------------------------------------------------------------
create or replace function public.ops_grant_role(p_user uuid, p_role text, p_grant boolean) returns void
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v_actor uuid := internal.require_role('staff');
begin
  perform internal.assert_console_manager(v_actor, auth.jwt() ->> 'aal');
  perform internal.assert_can_grant(v_actor, p_role);
  perform internal.assert_can_manage(v_actor, p_user);
  if p_grant then
    insert into public.staff_roles (user_id, role, granted_by) values (p_user, p_role, v_actor)
    on conflict (user_id, role) do update set revoked_at = null, granted_by = v_actor, granted_at = now();
  else
    if p_role = 'admin' and not exists (
      select 1 from public.staff_roles s join internal.console_users c on c.user_id = s.user_id and c.status = 'active'
       where s.role = 'admin' and s.revoked_at is null and s.user_id <> p_user) then
      raise exception 'keep at least one admin' using errcode = '42501';
    end if;
    update public.staff_roles set revoked_at = now() where user_id = p_user and role = p_role and revoked_at is null;
  end if;
  perform internal.audit(v_actor, 'staff', case when p_grant then 'role_granted' else 'role_revoked' end, 'console_user', p_user::text,
                         jsonb_build_object('role', p_role));
end $$;

/** Everyone who can sign in to the console, with their roles, two-step sign-in and what the caller may change. */
create or replace function public.ops_console_users() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v uuid := internal.require_role('staff');
  v_admin boolean := authz.has_role(v, 'admin');
  v_mine text[] := authz.staff_permissions(v);
begin
  return coalesce((select jsonb_agg(jsonb_build_object(
      'user_id', c.user_id, 'name', c.name, 'email', u.email, 'status', c.status, 'status_changed_at', c.status_changed_at,
      'created_at', c.created_at, 'created_by', internal.person_label(c.created_by),
      'roles', coalesce((select jsonb_agg(s.role order by s.role) from public.staff_roles s where s.user_id = c.user_id and s.revoked_at is null), '[]'::jsonb),
      'mfa_enabled', exists (select 1 from auth.mfa_factors f where f.user_id = c.user_id and f.status::text = 'verified'),
      'last_sign_in_at', u.last_sign_in_at,
      'password_email_at', c.password_email_at,
      'is_self', c.user_id = v,
      'can_manage', v_admin or (not exists (select 1 from public.staff_roles s where s.user_id = c.user_id and s.role = 'admin' and s.revoked_at is null)
                                and internal.granted_permissions(c.user_id) <@ v_mine))
    order by (c.status <> 'active'), lower(c.name))
    from internal.console_users c left join auth.users u on u.id = c.user_id), '[]'::jsonb);
end $$;

/** Renames, disables or re-enables a console user. Disabling ends their sessions and needs a reason. */
create or replace function public.ops_console_user_update(p_user uuid, p_name text default null, p_status text default null, p_reason text default null)
returns void language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v uuid := internal.require_role('staff');
  c internal.console_users;
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_reason text := left(btrim(coalesce(p_reason, '')), 500);
  v_ended integer := 0;
begin
  perform internal.assert_console_manager(v, auth.jwt() ->> 'aal');
  c := internal.assert_can_manage(v, p_user);
  if v_name is null and p_status is null then raise exception 'nothing to change' using errcode = '22023'; end if;
  if char_length(v_name) > 60 then raise exception 'names can be at most 60 characters' using errcode = '22023'; end if;
  if p_status is not null and p_status not in ('active', 'disabled') then raise exception 'unknown status' using errcode = '22023'; end if;
  if p_status = 'disabled' and c.status <> 'disabled' then
    if p_user = v then raise exception 'you cannot disable your own account' using errcode = '22023'; end if;
    if char_length(v_reason) < 5 then raise exception 'write a reason of at least 5 characters' using errcode = '22023'; end if;
    if exists (select 1 from public.staff_roles s where s.user_id = p_user and s.role = 'admin' and s.revoked_at is null)
       and not exists (select 1 from public.staff_roles s join internal.console_users o on o.user_id = s.user_id and o.status = 'active'
                        where s.role = 'admin' and s.revoked_at is null and s.user_id <> p_user) then
      raise exception 'keep at least one admin' using errcode = '42501';
    end if;
  end if;
  update internal.console_users
     set name = coalesce(v_name, name),
         status = coalesce(p_status, status),
         status_changed_at = case when p_status is not null and p_status <> status then now() else status_changed_at end
   where user_id = p_user;
  if p_status = 'disabled' and c.status <> 'disabled' then v_ended := internal.sign_out_everywhere(p_user); end if;
  perform internal.audit(v, 'staff', 'console_user_updated', 'console_user', p_user::text, jsonb_strip_nulls(jsonb_build_object(
    'old_name', case when v_name is not null and v_name <> c.name then c.name end,
    'name', case when v_name is not null and v_name <> c.name then v_name end,
    'status', case when p_status is not null and p_status <> c.status then p_status end,
    'reason', nullif(v_reason, ''),
    'sessions_ended', nullif(v_ended, 0))));
end $$;

-- ---------------------------------------------------------------------------------------------
-- Called by the console-users edge function (service connection; the caller's verified id and MFA level)
-- ---------------------------------------------------------------------------------------------
/** Checks an invitation and issues the one-time token the new auth user is created with. */
create or replace function internal.console_invite(p_actor uuid, p_aal text, p_email text, p_name text, p_roles text[]) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal, authz, extensions as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_name text := btrim(coalesce(p_name, ''));
  v_roles text[] := array(select distinct r from unnest(coalesce(p_roles, '{}'::text[])) r where r is not null order by r);
  v_role text;
  v_token text := encode(extensions.gen_random_bytes(24), 'hex');
begin
  perform internal.assert_console_manager(p_actor, p_aal);
  if char_length(v_email) > 254 or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'enter a valid email address' using errcode = '22023';
  end if;
  if char_length(v_name) not between 1 and 60 then raise exception 'enter a name of 1 to 60 characters' using errcode = '22023'; end if;
  if cardinality(v_roles) = 0 then raise exception 'choose at least one role' using errcode = '22023'; end if;
  foreach v_role in array v_roles loop perform internal.assert_can_grant(p_actor, v_role); end loop;
  if exists (select 1 from auth.users u where lower(u.email) = v_email) then
    raise exception 'that email address already has a Loopfield account; a console user needs an address of their own' using errcode = '23505';
  end if;
  delete from internal.console_invites where email = v_email::extensions.citext or created_at < now() - interval '1 day';
  insert into internal.console_invites (token, email, name, roles, invited_by, expires_at)
  values (v_token, v_email, v_name, v_roles, p_actor, now() + interval '10 minutes');
  return jsonb_build_object('token', v_token, 'email', v_email, 'name', v_name,
    'role_labels', (select jsonb_agg(d.label order by d.label) from internal.staff_role_defs d where d.key = any (v_roles)),
    'invited_by', internal.person_label(p_actor));
end $$;

/** A set-password or reset email for a console user, sent by someone allowed to manage them. */
create or replace function internal.console_password_target(p_actor uuid, p_aal text, p_user uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  c internal.console_users;
  u record;
begin
  perform internal.assert_console_manager(p_actor, p_aal);
  c := internal.assert_can_manage(p_actor, p_user);
  if c.status <> 'active' then raise exception 'enable this console user first' using errcode = '22023'; end if;
  if c.password_email_at > now() - interval '1 minute' then raise exception 'a password email went out less than a minute ago' using errcode = 'P0429'; end if;
  select x.email, x.last_sign_in_at into u from auth.users x where x.id = p_user;
  if u.email is null then raise exception 'this account has no email address' using errcode = '22023'; end if;
  update internal.console_users set password_email_at = now() where user_id = p_user;
  perform internal.audit(p_actor, 'staff', 'console_password_email', 'console_user', p_user::text, '{}'::jsonb);
  return jsonb_build_object('email', u.email, 'name', c.name, 'first', u.last_sign_in_at is null);
end $$;

/**
 * "Forgot password" on the console's sign-in page (no session). Answers only for an active console user and at
 * most once a minute and ten times a day per account; the caller never learns whether the address exists.
 */
create or replace function internal.console_forgot_target(p_email text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
declare
  v_user uuid;
  v_email text;
  c internal.console_users;
begin
  select u.id, u.email into v_user, v_email from auth.users u where lower(u.email) = lower(btrim(coalesce(p_email, ''))) limit 1;
  if v_user is null then return null; end if;
  select * into c from internal.console_users where user_id = v_user;
  if not found or c.status <> 'active' or c.password_email_at > now() - interval '1 minute' then return null; end if;
  if (select count(*) from internal.audit_log a where a.object_type = 'console_user' and a.object_id = v_user::text
         and a.action in ('console_password_email', 'console_password_reset_requested') and a.created_at > now() - interval '1 day') >= 10 then
    return null;
  end if;
  update internal.console_users set password_email_at = now() where user_id = v_user;
  perform internal.audit(null, 'system', 'console_password_reset_requested', 'console_user', v_user::text, '{}'::jsonb);
  return jsonb_build_object('email', v_email, 'name', c.name, 'first', false);
end $$;
-- ---------------------------------------------------------------------------------------------
-- Names of console users wherever the console shows who did something (an older runner account by @handle)
-- ---------------------------------------------------------------------------------------------

drop function public.ops_audit_log(uuid, text, text, text, timestamptz, timestamptz, bigint, integer);

create function public.ops_audit_log(p_actor uuid DEFAULT NULL::uuid, p_action text DEFAULT NULL::text, p_object_type text DEFAULT NULL::text, p_object_id text DEFAULT NULL::text, p_from timestamp with time zone DEFAULT NULL::timestamp with time zone, p_to timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before bigint DEFAULT NULL::bigint, p_limit integer DEFAULT 50)
 RETURNS TABLE(id bigint, created_at timestamp with time zone, actor_id uuid, actor_name text, actor_kind text, action text, object_type text, object_id text, details jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'internal'
AS $function$
#variable_conflict use_column
declare
  v uuid := internal.require_role('audit');
begin
  return query
  select a.id, a.created_at, a.actor_id, internal.person_label(a.actor_id), a.actor_kind, a.action, a.object_type, a.object_id, a.details
    from internal.audit_log a
   where (p_actor is null or a.actor_id = p_actor)
     and (p_action is null or a.action like replace(replace(p_action, '%', ''), '_', '\_') || '%')
     and (p_object_type is null or a.object_type = p_object_type)
     and (p_object_id is null or a.object_id = p_object_id)
     and (p_from is null or a.created_at >= p_from)
     and (p_to is null or a.created_at < p_to)
     and (p_before is null or a.id < p_before)
   order by a.id desc
   limit least(greatest(coalesce(p_limit, 50), 1), 200);
end $function$;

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
      select internal.person_label(ch.actor_id) as handle, ch.reason, ch.created_at
        from internal.config_history ch
       where ch.key = c.key order by ch.created_at desc, ch.id desc limit 1) h on true
   where not coalesce(r.hidden, false)
   order by coalesce(r.sort, 999), c.key;
end $$;

drop function public.ops_config_history(text, integer);

create function public.ops_config_history(p_key text default null, p_limit integer default 50)
returns table (id bigint, key text, old_value jsonb, new_value jsonb, reason text, actor_name text, created_at timestamptz)
language plpgsql stable security definer set search_path = pg_catalog, public, internal as $$
#variable_conflict use_column
declare
  v uuid := internal.require_any_staff();
begin
  return query
  select h.id, h.key, h.old_value, h.new_value, h.reason, internal.person_label(h.actor_id), h.created_at
    from internal.config_history h
   where p_key is null or h.key = p_key
   order by h.id desc
   limit least(greatest(coalesce(p_limit, 50), 1), 200);
end $$;

create or replace function public.ops_rules() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal, authz as $$
declare
  v uuid := internal.require_any_staff();
begin
  return jsonb_build_object(
    'catalog', (select jsonb_agg(jsonb_build_object('family', family, 'key', key, 'label', label, 'help', help, 'unit', unit,
                  'default', default_value, 'min', min_value, 'max', max_value, 'step', step, 'group', grp) order by family, sort)
                  from internal.rule_catalog),
    'versions', (select jsonb_agg(jsonb_build_object('version', rv.version, 'family', rv.family, 'overrides', rv.overrides, 'note', rv.note,
                   'is_builtin', rv.is_builtin, 'created_at', rv.created_at, 'created_by', internal.person_label(rv.created_by),
                   'values', internal.effective_rules(rv.family, rv.version),
                   'seasons', (select count(*) from public.seasons s where (rv.family = 'territory' and s.territory_rules_version = rv.version)
                                                                       or (rv.family = 'speed' and s.speed_rules_version = rv.version)))
                   order by rv.family, rv.created_at desc)
                   from internal.rule_versions rv),
    'next', (select jsonb_object_agg(f.family, coalesce(n.version,
               (select case f.family when 'territory' then s.territory_rules_version else s.speed_rules_version end
                  from public.seasons s join public.competitions c on c.id = s.competition_id
                 where c.kind = 'public' order by s.starts_at desc limit 1),
               (select version from internal.rule_versions where family = f.family and is_builtin order by created_at limit 1)))
               from (values ('territory'), ('speed')) f(family) left join internal.rule_next n on n.family = f.family),
    'next_explicit', (select coalesce(jsonb_object_agg(family, version), '{}'::jsonb) from internal.rule_next),
    'running', (select coalesce(jsonb_agg(jsonb_build_object('season_id', s.id, 'number', s.number, 'status', s.status, 'starts_at', s.starts_at,
                   'ends_at', s.ends_at, 'competition', c.name, 'kind', c.kind,
                   'territory_rules_version', s.territory_rules_version, 'speed_rules_version', s.speed_rules_version)
                   order by (c.kind <> 'public'), s.starts_at), '[]'::jsonb)
                  from public.seasons s join public.competitions c on c.id = s.competition_id where s.status in ('active', 'scheduled')),
    'rate_limits', (select jsonb_agg(jsonb_build_object('action', action, 'label', label, 'default', default_limit, 'window_seconds', window_seconds)
                     order by sort) from internal.rate_limit_catalog),
    'can_edit', authz.has_role(v, 'rules.edit'),
    'can_apply', authz.has_role(v, 'rules.apply'));
end $$;

create or replace function public.ops_sql_saved() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal as $$
declare
  v uuid := internal.require_role('sql');
begin
  return jsonb_build_object(
    'queries', coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'name', q.name, 'sql', q.sql, 'shared', q.shared, 'mine', q.owner_id = v,
                     'owner', internal.person_label(q.owner_id), 'updated_at', q.updated_at) order by (q.owner_id <> v), q.name)
                   from internal.saved_queries q
                  where q.owner_id = v or q.shared), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(jsonb_build_object('sql', a.details ->> 'sql', 'rows', a.details -> 'rows', 'ms', a.details -> 'ms',
                     'error', a.details ->> 'error', 'at', a.created_at) order by a.created_at desc)
                   from (select * from internal.audit_log where actor_id = v and action = 'sql_query' order by created_at desc limit 25) a), '[]'::jsonb));
end $$;

create or replace function public.ops_support_queue(p_view text default 'open', p_query text default null, p_limit integer default 50,
                                                    p_before timestamptz default null) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal as $$
declare
  v uuid := internal.require_role('support');
  v_q text := nullif(btrim(coalesce(p_query, '')), '');
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  return jsonb_build_object(
    'counts', (select jsonb_build_object(
                 'open', count(*) filter (where status = 'open'),
                 'mine', count(*) filter (where status in ('open', 'pending') and assigned_to = v),
                 'unassigned', count(*) filter (where status = 'open' and assigned_to is null),
                 'pending', count(*) filter (where status = 'pending'),
                 'solved', count(*) filter (where status in ('solved', 'closed')),
                 'all', count(*),
                 'urgent', count(*) filter (where status = 'open' and priority in ('high', 'urgent')),
                 'oldest_open', min(last_runner_message_at) filter (where status = 'open'))
               from public.support_tickets),
    'items', coalesce((select jsonb_agg(row_to_json(x)::jsonb order by x.last_message_at desc) from (
      select t.id, t.subject, t.category, t.status, t.priority, t.staff_unread, t.created_at, t.last_message_at, t.last_runner_message_at,
             t.first_response_at, t.platform, t.app_version,
             jsonb_build_object('id', p.id, 'handle', p.handle, 'display_name', p.display_name, 'status', p.status) as runner,
             case when t.assigned_to is not null then jsonb_build_object('id', t.assigned_to, 'name', internal.person_label(t.assigned_to)) end as assignee,
             (select jsonb_build_object('body', left(m.body, 160), 'from', m.author_kind, 'internal', m.internal, 'at', m.created_at)
                from public.support_messages m where m.ticket_id = t.id order by m.created_at desc limit 1) as last_message,
             (select count(*) from public.support_messages m where m.ticket_id = t.id and not m.internal) as messages
        from public.support_tickets t join public.profiles p on p.id = t.user_id
       where case coalesce(p_view, 'open')
               when 'open' then t.status = 'open'
               when 'mine' then t.status in ('open', 'pending') and t.assigned_to = v
               when 'unassigned' then t.status = 'open' and t.assigned_to is null
               when 'pending' then t.status = 'pending'
               when 'solved' then t.status in ('solved', 'closed')
               else true end
         and (v_q is null or t.subject ilike '%' || v_q || '%' or p.handle ilike v_q || '%' or p.display_name ilike '%' || v_q || '%')
         and (p_before is null or t.last_message_at < p_before)
       order by t.last_message_at desc
       limit v_limit) x), '[]'::jsonb));
end $$;

create or replace function public.ops_support_ticket(p_ticket uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, internal, authz as $$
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
    'assignee', case when t.assigned_to is not null then jsonb_build_object('id', t.assigned_to, 'name', internal.person_label(t.assigned_to)) end,
    'messages', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'from', m.author_kind, 'body', m.body, 'internal', m.internal,
                   'at', m.created_at, 'author', case when m.author_kind = 'staff' then internal.person_label(m.author_id) end)
                   order by m.created_at) from public.support_messages m where m.ticket_id = t.id), '[]'::jsonb),
    'other_tickets', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'subject', o.subject, 'status', o.status, 'created_at', o.created_at)
                   order by o.created_at desc) from (select * from public.support_tickets o where o.user_id = t.user_id and o.id <> t.id
                   order by o.created_at desc limit 10) o), '[]'::jsonb),
    'agents', coalesce((select jsonb_agg(jsonb_build_object('id', c.user_id, 'name', c.name) order by lower(c.name))
                   from internal.console_users c where c.status = 'active' and authz.has_role(c.user_id, 'support')), '[]'::jsonb),
    'me', v);
end $$;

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
    'staff_actions', coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (
        select al.id, al.action, al.object_type, al.created_at, al.details ->> 'reason' as reason, internal.person_label(al.actor_id) as actor
          from internal.audit_log al
         where al.object_id = p.id::text and al.actor_kind = 'staff' order by al.created_at desc limit 20) x), '[]'::jsonb),
    'sharing', internal.live_sharing_status(p.id),
    -- Chat: whether it works and the runner's own choices, then counts only (never whom they write to, or what).
    'chat', internal.chat_status(p.id) || internal.chat_activity(p.id),
    'can_manage', authz.has_role(v, 'users.manage'),
    'is_self', v = p.id);
end $$;

create or replace function public.ops_users_list(p_query text default null, p_status text default null, p_sort text default 'recent',
                                                 p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, internal as $$
declare
  v uuid := internal.require_role('users.view');
  v_q text := nullif(btrim(coalesce(p_query, '')), '');
  v_id uuid;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
begin
  if v_q ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then v_id := v_q::uuid; v_q := null; end if;
  v_q := ltrim(v_q, '@');
  return (
    with base as (
      select p.* from public.profiles p
       where (p_status is null or p.status = p_status)
         and (v_id is null or p.id = v_id)
         and (v_q is null or p.handle ilike v_q || '%' or p.display_name ilike '%' || v_q || '%')
    ), agg as (
      select a.user_id, count(*) as runs, coalesce(sum(a.distance_m), 0) as distance_m, max(a.started_at) as last_run_at
        from public.activities a where a.deleted_at is null and a.user_id in (select id from base) group by a.user_id
    ), rows as (
      select b.id, b.handle, b.display_name, b.status, b.created_at, b.onboarding_completed_at, b.avatar_kind, b.city_label,
             coalesce(g.runs, 0) as runs, coalesce(g.distance_m, 0) as distance_m, g.last_run_at,
             (select count(*) from public.loop_claims lc where lc.user_id = b.id and lc.status = 'eligible' and lc.parent_claim_id is null) as loops
        from base b left join agg g on g.user_id = b.id
    )
    select jsonb_build_object(
      'total', (select count(*) from base),
      'counts', (select jsonb_build_object('active', count(*) filter (where status = 'active'), 'suspended', count(*) filter (where status = 'suspended'),
                                           'all', count(*)) from public.profiles),
      'items', coalesce((select jsonb_agg(to_jsonb(r)) from (
        select * from rows
         order by case when p_sort = 'active' then extract(epoch from coalesce(last_run_at, 'epoch'::timestamptz)) end desc nulls last,
                  case when p_sort = 'runs' then runs end desc nulls last,
                  case when p_sort = 'distance' then distance_m end desc nulls last,
                  case when p_sort = 'handle' then handle end asc,
                  created_at desc
         limit v_limit offset v_offset) r), '[]'::jsonb))
  );
end $$;

drop function public.ops_users_search(text, integer);

create function public.ops_users_search(p_query text, p_limit integer default 20)
returns table (user_id uuid, handle text, display_name text, status text, city_label text, created_at timestamptz,
               matched_by text)
language plpgsql security definer set search_path = pg_catalog, public, internal as $$
#variable_conflict use_column
declare
  v_actor uuid := internal.require_role('support');
  q text := btrim(coalesce(p_query, ''));
  v_pattern text;
  v_id uuid;
  v_by text := 'name';
begin
  if char_length(q) < 2 then return; end if;
  if q ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_id := q::uuid; v_by := 'id';
  elsif position('@' in q) > 1 then
    select u.id into v_id from auth.users u join public.profiles p on p.id = u.id where lower(u.email) = lower(q) limit 1;
    v_by := 'email';
    perform internal.audit(v_actor, 'staff', 'user_email_lookup', 'profile', coalesce(v_id::text, 'none'), jsonb_build_object('found', v_id is not null));
  end if;
  if v_by in ('id', 'email') then
    return query
    select p.id, p.handle::text, p.display_name, p.status, p.city_label, p.created_at, v_by
      from public.profiles p where p.id = v_id;
    return;
  end if;
  v_pattern := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  return query
  select p.id, p.handle::text, p.display_name, p.status, p.city_label, p.created_at,
         case when p.handle::text ilike v_pattern then 'handle' else 'name' end
    from public.profiles p
   where p.status <> 'deleted' and (p.handle::text ilike v_pattern or p.display_name ilike v_pattern)
   order by (lower(p.handle::text) = lower(q)) desc, p.handle
   limit least(greatest(coalesce(p_limit, 20), 1), 50);
end $$;

-- The Users page lists console users with ops_console_users.

drop function public.ops_staff_list();
-- ---------------------------------------------------------------------------------------------
-- The console calls the section "Users"
-- ---------------------------------------------------------------------------------------------
update internal.staff_permissions
   set label = 'Users',
       help = 'Add console users, change their roles (never beyond your own permissions), send password emails and disable accounts.'
 where key = 'staff';

-- ---------------------------------------------------------------------------------------------
-- Privileges: console RPCs for signed-in users only; the rest is reached through them, triggers and the
-- console-users edge function's service connection.
-- ---------------------------------------------------------------------------------------------
revoke execute on function public.ops_console_users(), public.ops_console_user_update(uuid, text, text, text),
                           public.ops_audit_log(uuid, text, text, text, timestamptz, timestamptz, bigint, integer),
                           public.ops_config_history(text, integer), public.ops_users_search(text, integer)
  from public, anon;
grant execute on function public.ops_console_users(), public.ops_console_user_update(uuid, text, text, text),
                          public.ops_audit_log(uuid, text, text, text, timestamptz, timestamptz, bigint, integer),
                          public.ops_config_history(text, integer), public.ops_users_search(text, integer)
  to authenticated, service_role;

revoke execute on function authz.is_console_user(uuid) from public, anon;
grant execute on function authz.is_console_user(uuid) to authenticated, service_role;

revoke execute on function internal.person_label(uuid), internal.granted_permissions(uuid), internal.assert_can_grant(uuid, text),
                           internal.assert_can_manage(uuid, uuid), internal.assert_console_manager(uuid, text),
                           internal.create_console_account(uuid, text, text[], uuid, text), internal.make_console_user(uuid, text, text[], uuid),
                           internal.guard_account_kind(), internal.console_invite(uuid, text, text, text, text[]),
                           internal.console_password_target(uuid, text, uuid), internal.console_forgot_target(text)
  from public, anon, authenticated;
grant execute on function internal.person_label(uuid), internal.granted_permissions(uuid), internal.assert_can_grant(uuid, text),
                          internal.assert_can_manage(uuid, uuid), internal.assert_console_manager(uuid, text),
                          internal.create_console_account(uuid, text, text[], uuid, text), internal.make_console_user(uuid, text, text[], uuid),
                          internal.guard_account_kind(), internal.console_invite(uuid, text, text, text, text[]),
                          internal.console_password_target(uuid, text, uuid), internal.console_forgot_target(text)
  to service_role;

comment on function internal.make_console_user(uuid, text, text[], uuid) is
  'Turns a fresh auth user (no finished onboarding, no runs) into a console user with the given roles. Used for the first admin of a new project.';
comment on function public.ops_console_users() is 'Console users with their roles, two-step sign-in, last sign-in and whether the caller may manage them.';
