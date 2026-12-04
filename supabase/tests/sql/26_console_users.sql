-- Console users: back-office accounts of their own, never runner accounts. Roles only for console users,
-- the invitation path through internal.handle_new_user, managing users without escalation, disabled
-- accounts, password emails and the names the console shows.
begin;
select plan(60);

insert into auth.users (id, email) values
  ('e1000000-0000-4000-8000-000000000001', 'admin@console.test'),
  ('e2000000-0000-4000-8000-000000000002', 'lead@console.test'),
  ('e3000000-0000-4000-8000-000000000003', 'second-admin@console.test'),
  ('e4000000-0000-4000-8000-000000000004', 'runner@console.test'),
  ('e5000000-0000-4000-8000-000000000005', 'fresh@console.test');
update public.profiles set handle = 'console_runner', onboarding_completed_at = now() where id = 'e4000000-0000-4000-8000-000000000004';
insert into internal.staff_role_defs (key, label, permissions) values ('team_lead', 'Team lead', '{staff,support,users.view}');
-- Other test files may have left admins behind; this file needs to know who the admins are.
update public.staff_roles set revoked_at = now() where role = 'admin' and revoked_at is null and user_id is not null;

create function pg_temp.as_user(p uuid, aal text default 'aal2') returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated', 'aal', aal)::text, true);
$$;

-- Converting accounts ---------------------------------------------------------------------------
select lives_ok($$select internal.make_console_user('e1000000-0000-4000-8000-000000000001', 'Ayesha Admin', array['admin'])$$,
                'a fresh account becomes a console user');
select ok(not exists (select 1 from public.profiles where id = 'e1000000-0000-4000-8000-000000000001'), 'and loses its empty runner profile');
select is((select raw_app_meta_data ->> 'loopfield_account' from auth.users where id = 'e1000000-0000-4000-8000-000000000001'), 'console',
          'the account is marked as a console account');
select throws_ok($$select internal.make_console_user('e4000000-0000-4000-8000-000000000004', 'Runner', array['support'])$$, '22023', null,
                 'an account used as a runner cannot become a console user');
select throws_ok($$insert into internal.console_users (user_id, name) values ('e4000000-0000-4000-8000-000000000004', 'Sneaky')$$, '23514', null,
                 'the database refuses a console user with a runner profile');
select throws_ok($$insert into public.profiles (id, handle, display_name) values ('e1000000-0000-4000-8000-000000000001', 'admin_runner', 'Admin')$$, '23514', null,
                 'and a runner profile for a console user');
select internal.make_console_user('e2000000-0000-4000-8000-000000000002', 'Lee Lead', array['team_lead'], 'e1000000-0000-4000-8000-000000000001');
select internal.make_console_user('e3000000-0000-4000-8000-000000000003', 'Sam Second', array['admin'], 'e1000000-0000-4000-8000-000000000001');

-- Roles only for console users ------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('e1000000-0000-4000-8000-000000000001');
select throws_ok($$select public.ops_grant_role('e4000000-0000-4000-8000-000000000004', 'support', true)$$, 'P0002', null,
                 'a runner account cannot be given a role');
select throws_ok($$insert into public.staff_roles (user_id, role) values ('e4000000-0000-4000-8000-000000000004', 'support')$$, '42501', null,
                 'nor through the Data API');
reset role;
select throws_ok($$insert into public.staff_roles (user_id, role) values ('e4000000-0000-4000-8000-000000000004', 'support')$$, '23503', null,
                 'and the table itself only takes console users');
select ok(not authz.has_role('e4000000-0000-4000-8000-000000000004', 'support'), 'a runner passes no role check');
set local role authenticated;
select lives_ok($$select public.ops_grant_role('e2000000-0000-4000-8000-000000000002', 'analyst', true)$$, 'an admin gives a console user a role');
select pg_temp.as_user('e1000000-0000-4000-8000-000000000001', 'aal1');
select throws_ok($$select public.ops_grant_role('e2000000-0000-4000-8000-000000000002', 'moderator', true)$$, '42501', null, 'but only in an MFA-verified session');
select pg_temp.as_user('e2000000-0000-4000-8000-000000000002');
select throws_ok($$select public.ops_grant_role('e3000000-0000-4000-8000-000000000003', 'support', false)$$, '42501', null,
                 'someone with the users permission cannot change the roles of an admin');

-- Who is signed in --------------------------------------------------------------------------------
select pg_temp.as_user('e1000000-0000-4000-8000-000000000001');
select is(public.ops_whoami() ->> 'kind', 'console', 'whoami says a console user is one');
select is(public.ops_whoami() ->> 'name', 'Ayesha Admin', 'with their name');
select is(public.ops_whoami() ->> 'email', 'admin@console.test', 'and their email');
select pg_temp.as_user('e4000000-0000-4000-8000-000000000004');
select is(public.ops_whoami() ->> 'kind', 'runner', 'a runner is a runner');
select is(public.ops_whoami() -> 'permissions', '[]'::jsonb, 'with no permissions');
select pg_temp.as_user('e1000000-0000-4000-8000-000000000001');
select throws_ok($$select public.follow('e4000000-0000-4000-8000-000000000004')$$, '42501', null, 'a console account cannot act as a runner');

-- Inviting ----------------------------------------------------------------------------------------
reset role;
create temp table inv (label text primary key, token text);
select throws_ok($$select internal.console_invite('e4000000-0000-4000-8000-000000000004', 'aal2', 'x@console.test', 'X', array['support'])$$, '42501', null,
                 'a runner cannot invite anyone');
select throws_ok($$select internal.console_invite('e1000000-0000-4000-8000-000000000001', 'aal1', 'x@console.test', 'X', array['support'])$$, '42501', null,
                 'inviting needs an MFA-verified session');
select throws_ok($$select internal.console_invite('e2000000-0000-4000-8000-000000000002', 'aal2', 'x@console.test', 'X', array['admin'])$$, '42501', null,
                 'only admins invite admins');
select throws_ok($$select internal.console_invite('e2000000-0000-4000-8000-000000000002', 'aal2', 'x@console.test', 'X', array['moderator'])$$, '42501', null,
                 'nobody invites someone with permissions they do not hold');
select throws_ok($$select internal.console_invite('e1000000-0000-4000-8000-000000000001', 'aal2', 'Runner@Console.test', 'X', array['support'])$$, '23505', null,
                 'an address that already has an account is refused, runner accounts included');
select throws_ok($$select internal.console_invite('e1000000-0000-4000-8000-000000000001', 'aal2', 'not-an-email', 'X', array['support'])$$, '22023', null,
                 'addresses are checked');
select throws_ok($$select internal.console_invite('e1000000-0000-4000-8000-000000000001', 'aal2', 'x@console.test', 'X', '{}')$$, '22023', null,
                 'at least one role is needed');
insert into inv select 'nadia', internal.console_invite('e2000000-0000-4000-8000-000000000002', 'aal2', 'New.Support@Console.test', 'Nadia New', array['support']) ->> 'token';
select ok((select char_length(token) = 48 from inv where label = 'nadia'), 'an invitation gives a one-time token');
insert into auth.users (id, email, raw_user_meta_data) select 'e6000000-0000-4000-8000-000000000006', 'new.support@console.test',
  jsonb_build_object('console_invite', token, 'locale', 'en') from inv where label = 'nadia';
select is((select name from internal.console_users where user_id = 'e6000000-0000-4000-8000-000000000006'), 'Nadia New',
          'the account created with it is a console user');
select ok(not exists (select 1 from public.profiles where id = 'e6000000-0000-4000-8000-000000000006'), 'with no runner profile');
select is((select array_agg(role order by role) from public.staff_roles where user_id = 'e6000000-0000-4000-8000-000000000006' and revoked_at is null),
          array['support'], 'holding the roles they were invited with');
select is((select granted_by from public.staff_roles where user_id = 'e6000000-0000-4000-8000-000000000006'), 'e2000000-0000-4000-8000-000000000002'::uuid,
          'granted by whoever invited them');
select is((select raw_user_meta_data from auth.users where id = 'e6000000-0000-4000-8000-000000000006'), '{"locale": "en"}'::jsonb,
          'the token is removed from the account');
select ok(exists (select 1 from internal.audit_log where action = 'console_user_created' and object_id = 'e6000000-0000-4000-8000-000000000006'
                    and actor_id = 'e2000000-0000-4000-8000-000000000002'), 'and the creation is audited');
insert into auth.users (id, email, raw_user_meta_data) select 'e7000000-0000-4000-8000-000000000007', 'new.support2@console.test',
  jsonb_build_object('console_invite', token) from inv where label = 'nadia';
select ok(exists (select 1 from public.profiles where id = 'e7000000-0000-4000-8000-000000000007')
          and not exists (select 1 from internal.console_users where user_id = 'e7000000-0000-4000-8000-000000000007'),
          'a used token signs up a runner');
insert into inv select 'later', internal.console_invite('e1000000-0000-4000-8000-000000000001', 'aal2', 'later@console.test', 'Late', array['support']) ->> 'token';
insert into auth.users (id, email, raw_user_meta_data) select 'e8000000-0000-4000-8000-000000000008', 'someone.else@console.test',
  jsonb_build_object('console_invite', token) from inv where label = 'later';
select ok(exists (select 1 from public.profiles where id = 'e8000000-0000-4000-8000-000000000008'), 'so does a token for another address');
update internal.console_invites set expires_at = now() - interval '1 second' where email = 'later@console.test';
insert into auth.users (id, email, raw_user_meta_data) select 'e9000000-0000-4000-8000-000000000009', 'later@console.test',
  jsonb_build_object('console_invite', token) from inv where label = 'later';
select ok(exists (select 1 from public.profiles where id = 'e9000000-0000-4000-8000-000000000009'), 'and an expired one');
insert into auth.users (id, email, raw_user_meta_data) values ('ea000000-0000-4000-8000-00000000000a', 'forged@console.test',
  '{"console_invite": "000000000000000000000000000000000000000000000000"}');
select ok(exists (select 1 from public.profiles where id = 'ea000000-0000-4000-8000-00000000000a'), 'and a forged one');

-- Managing users ----------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('e2000000-0000-4000-8000-000000000002');
select is((select (u ->> 'can_manage')::boolean from jsonb_array_elements(public.ops_console_users()) u where u ->> 'name' = 'Sam Second'), false,
          'the users list says who the caller may manage');
select is((select (u ->> 'can_manage')::boolean from jsonb_array_elements(public.ops_console_users()) u where u ->> 'name' = 'Nadia New'), true,
          'someone with fewer permissions can be managed');
select throws_ok($$select public.ops_console_user_update('e3000000-0000-4000-8000-000000000003', p_status => 'disabled', p_reason => 'Left the team')$$, '42501', null,
                 'a non-admin cannot disable an admin');
select pg_temp.as_user('e1000000-0000-4000-8000-000000000001');
select throws_ok($$select public.ops_console_user_update('e1000000-0000-4000-8000-000000000001', p_status => 'disabled', p_reason => 'Testing myself')$$, '22023', null,
                 'nobody disables their own account');
select throws_ok($$select public.ops_console_user_update('e6000000-0000-4000-8000-000000000006', p_status => 'disabled')$$, '22023', null,
                 'disabling needs a reason');
select lives_ok($$select public.ops_console_user_update('e6000000-0000-4000-8000-000000000006', p_name => 'Nadia Noor', p_status => 'disabled', p_reason => 'On leave this month')$$,
                'an admin renames and disables a console user');
select ok(not authz.has_role('e6000000-0000-4000-8000-000000000006', 'support'), 'a disabled console user passes no role check');
select pg_temp.as_user('e6000000-0000-4000-8000-000000000006');
select is(public.ops_whoami() ->> 'status', 'disabled', 'and whoami tells the console so');
select throws_ok($$select public.ops_overview()$$, '42501', null, 'and the console refuses them');
select pg_temp.as_user('e1000000-0000-4000-8000-000000000001');
select lives_ok($$select public.ops_console_user_update('e6000000-0000-4000-8000-000000000006', p_status => 'active')$$, 'enabling restores access');
select lives_ok($$select public.ops_console_user_update('e3000000-0000-4000-8000-000000000003', p_status => 'disabled', p_reason => 'Second admin leaves')$$,
                'one of two admins can be disabled');
select throws_ok($$select public.ops_grant_role('e1000000-0000-4000-8000-000000000001', 'admin', false)$$, '42501', null,
                 'the last active admin keeps the role');

-- Password emails ---------------------------------------------------------------------------------
reset role;
select is(internal.console_password_target('e1000000-0000-4000-8000-000000000001', 'aal2', 'e6000000-0000-4000-8000-000000000006') ->> 'email',
          'new.support@console.test', 'a manager can send a console user a password email');
select throws_ok($$select internal.console_password_target('e1000000-0000-4000-8000-000000000001', 'aal2', 'e6000000-0000-4000-8000-000000000006')$$, 'P0429', null,
                 'at most once a minute');
select is(internal.console_forgot_target('runner@console.test'), null, '"Forgot password" never answers for a runner');
select is(internal.console_forgot_target('Lead@Console.test') ->> 'name', 'Lee Lead', 'it finds a console user');
select is(internal.console_forgot_target('lead@console.test'), null, 'at most once a minute');

-- Names in the console ----------------------------------------------------------------------------
create temp table tk (id uuid);
grant select, insert on tk to authenticated;
set local role authenticated;
select pg_temp.as_user('e4000000-0000-4000-8000-000000000004');
insert into tk select public.support_create('bug', 'Map is blank', 'The map stays grey after the update.');
select pg_temp.as_user('e1000000-0000-4000-8000-000000000001');
select is((select actor_name from public.ops_audit_log(p_action => 'console_user_updated') limit 1), 'Ayesha Admin',
          'the audit log names console users');
select is((select count(*)::int from public.ops_users_search('lead@console.test')), 0, 'console users never appear among runners');
select is((select handle from public.ops_users_search('runner@console.test')), 'console_runner', 'while runners are found by exact email');
select ok((select bool_or(a ->> 'name' = 'Nadia Noor') and not bool_or(a ->> 'name' = '@console_runner')
             from jsonb_array_elements((select public.ops_support_ticket(id) -> 'agents' from tk)) a),
          'support offers console users, by name, as assignees');
select public.ops_support_update((select id from tk), p_assignee => 'e6000000-0000-4000-8000-000000000006');
select is((select public.ops_support_ticket(id) #>> '{assignee,name}' from tk), 'Nadia Noor', 'and names the assignee');
select is((select i #>> '{assignee,name}' from jsonb_array_elements(public.ops_support_queue('all') -> 'items') i
            where i ->> 'id' = (select id::text from tk)), 'Nadia Noor', 'in the inbox too');

select * from finish();
rollback;
