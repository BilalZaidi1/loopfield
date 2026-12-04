-- Stale objects removed (owner's request, 4 Dec 2026). Nothing in the repository, the console or the app
-- builds testers have (6 and 7) uses any of them:
--
--   public.conversations.channel_id      Stream Chat's channel id, unused since chat moved in house on 2 Dec
--                                         (docs/CHAT.md, rollout step 5).
--   public.ops_set_switch(text, jsonb)   replaced by ops_set_config on 18 Nov; the app has no operator screens.
--   public.my_staff_roles()              replaced by ops_whoami on 18 Nov.
--   public.my_claim_cells(uuid)          never called by any app version.
--   public.live_link_push(...)           replaced by live_push (one push for up to three links) on 25 Nov.
--   internal.guard_group_size()          its trigger went when groups lost their member limit on 3 Dec.
--   authz.can_view_story(uuid, uuid)     never called; stories use authz.story_visible.
--   group_max_members                    not enforced since 3 Dec; the setting and its registry row go.
--
-- Builds 4 and 5, made before the in-house chat, read conversations.channel_id on their Messages tab, which has
-- not worked for them since Stream was removed. Help texts that promised app support still to come, or named
-- the app's operator screens, now say what is true. Every UPDATE and DELETE has a WHERE clause.

alter table public.conversations drop column channel_id;

drop function public.ops_set_switch(text, jsonb);
drop function public.my_staff_roles();
drop function public.my_claim_cells(uuid);
drop function public.live_link_push(text, uuid, text, jsonb);
drop function internal.guard_group_size();
drop function authz.can_view_story(uuid, uuid);

delete from internal.config_registry where key = 'group_max_members';
delete from public.app_config where key = 'group_max_members';

update internal.config_registry
   set help = 'When on, every operator action needs an MFA-verified session. The console always asks for the authenticator code at sign-in.'
 where key = 'ops_require_mfa';
update public.app_config
   set description = 'When true, every ops_* function requires an MFA-verified (aal2) session.'
 where key = 'ops_require_mfa';
update internal.config_registry set help = 'Blocks the app behind a maintenance screen with your message.' where key = 'maintenance_mode';
update public.app_config set description = 'Blocking maintenance screen in the app while enabled.' where key = 'maintenance_mode';
update internal.config_registry set help = 'Older builds see a soft update prompt.' where key = 'latest_app_version';
update public.app_config
   set description = 'Newest store version per platform; older builds see a soft update prompt.'
 where key = 'latest_app_version';
