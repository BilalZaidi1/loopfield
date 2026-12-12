# Back office (apps/admin)

Web console for running Loopfield: a customizable Overview, Analytics, runners and support, trust and safety queues, game rules and app settings, a read-only SQL editor, users (console accounts), roles and permissions, jobs and the audit log. Next.js 16 on Vercel, in the app's November redesign (`docs/DESIGN.md`): the same tokens (`apps/mobile/src/theme/tokens.ts`, mirrored in `apps/admin/src/app/globals.css`), Figtree, the loop mark, pill buttons, flat cards and block colours, in light and dark.

## How it works

* **Console users are not runners.** Everyone who signs in to the console has a console account of their own (`internal.console_users`), added on **Users**. Runner accounts from the app never hold a role, cannot sign in to the console, and the app has no operator screens (see [Console users](#console-users)).
* **No backdoor.** The console signs console users in with Supabase Auth and calls the `ops_*` RPCs with their own session. Permission checks, validation and the audit trail all live in Postgres.
* **No secret key on Vercel.** The deployment only holds the project URL, the publishable key and a public Mapbox token.
* **Two-step sign-in.** Every console session must be MFA-verified (TOTP). The first sign-in enrols an authenticator app.
* **MFA in the database.** `app_config.ops_require_mfa` (default off) makes every `ops_*` function refuse sessions that are not `aal2`. The SQL editor always requires `aal2`.

## Console users

Owner's decision, 4 Dec 2026: console users are accounts of their own with separate IDs, never runner accounts. The section that used to be **Staff** is **Users**.

* **Separate accounts.** A console user is a row in `internal.console_users` (name, status) for an auth user that has no runner profile. Roles (`public.staff_roles`) can only belong to console users (foreign key), the database refuses a runner profile for a console account and a console account for a runner (`internal.guard_account_kind`), and `ops_grant_role` refuses runner accounts. An email address with a Loopfield app account cannot become a console user: console users use an address of their own (a work address).
* **Adding someone.** **Users → Add a user** (the `staff` permission, shown as *Users*): name, email and roles, never beyond your own permissions, and only admins add admins. The console's server calls the `console-users` edge function with the console user's own session. The function asks `internal.console_invite` (permission, MFA level, address, roles) for a one-time token, creates the auth user with that token in its user metadata and `app_metadata.loopfield_account = 'console'`, and `internal.handle_new_user` turns that new account into a console user instead of a runner (a forged, used, expired or mismatched token signs up a runner as before). The function then emails a link and a code to set a password (Resend, `consoleInviteEmail`).
* **Setting and resetting a password.** The link opens the console's `/welcome` page, which checks the token only when the person presses *Continue* (mail scanners use nothing up); the code works there too (*I have a code*). Then `/welcome/password`, and someone new sets up their authenticator app. *Forgot password?* on the sign-in page sends a code to an active console user only, at most once a minute and ten times a day, and answers the same for any address. **Users → Send password email** sends a new link and code. An account with an authenticator app confirms its code before choosing a new password (Supabase Auth requires it). Links point at the `CONSOLE_URL` function secret when it is set, otherwise at the console that asked (code only for *Forgot password?*).
* **Managing.** Rename, give or remove roles, send a password email, disable or enable. Disabling needs a reason, ends the person's sessions, keeps their roles for when they are enabled again, and makes every role check fail at once (`authz.has_role` only counts active console users). Nobody manages someone with more access than themselves (admins manage everyone), nobody disables their own account, and the last active admin keeps the role. Every change needs an MFA-verified session (`aal2`), whatever `ops_require_mfa` says, and is audited (`object_type = 'console_user'`).
* **Sign-in.** The console signs in only accounts marked as console accounts; a runner who tries is signed straight out with an explanation. `ops_whoami()` returns `kind` (`console` or `runner`), and the console shows *No access* for a runner, a disabled account or one without a role. The header shows the console user's name.
* **Names.** Wherever the console says who did something (audit log, setting history, game rule versions, saved queries, support assignees and replies, console actions on a runner) it shows the console user's name (`internal.person_label`); older entries made by runner accounts still show their @handle.
* **In the app.** A console account signed in to the app sees *This is a console account* and can only sign out. Runners never see operator screens: they were removed with this change (owner's choice). Seasons, events, regions, exclusion zones and season replay therefore have no screen until Phase 2 brings them to the console; until then their `ops_*` functions are called from SQL by an admin (they still check roles and audit).

## Roles and permissions

Access is granted through permissions (`internal.staff_permissions`); roles bundle them (`internal.staff_role_defs`) and are edited on **Roles & permissions**. Admin holds every permission. Admins can change what the built-in roles may do and create custom roles. Console users with the *Users* permission (key `staff`) can give roles, but never a role with permissions they don't hold themselves, and only admins grant admin. The last active admin cannot be removed.

| Built-in role | Permissions |
|---|---|
| admin | everything |
| territory_operator | kill switches and seasons |
| moderator | moderation, view runners |
| integrity_reviewer | integrity cases, view runners |
| route_reviewer | route proposals |
| support | view runners, support inbox |
| analyst | analytics, SQL editor |

Other permissions: edit game rules, apply rules to running seasons, suspend and sign out runners, app settings, monetization, jobs, audit log, users. `authz.has_role(user, name)` resolves role names to permissions, so every existing function and RLS policy follows the same model.

### First admin

A new project has nobody to add the first console user, so the first admin is made once in SQL:

1. Supabase dashboard → Authentication → Users → *Add user* → *Create new user*: a work email (not one with a Loopfield app account), a password, *Auto Confirm User* on. Sign-up makes it an empty runner profile for a moment.
2. SQL editor: `select internal.make_console_user(id, 'Your name', array['admin']) from auth.users where email = '<that email>';` This removes the empty runner profile, marks the account as a console account and gives it the admin role (audited as `console_user_converted`). It refuses an account already used as a runner.
3. Sign in to the console with that email and password and set up the authenticator app. Add everyone else on **Users**.

On loopfield-dev the migration did this for the existing `bilal@loopfield.live` account (handle @admin, named "Admin"; rename it on Users). The revoked admin role on the runner account @bzaidi was removed; its earlier actions keep their @handle in the history.

## Screens

* **Overview:** what needs a person now, alerts, and widgets each staff member picks and orders (Customize). Saved per person.
* **Analytics:** headline numbers against the previous period, daily trends, when and how far people run, loop outcomes and why loops fail, sign-up funnel, weekly retention, social, stories and groups, chat, running tools, trust and support, platform. CSV export. Each source loads on its own: one that fails shows *Not loaded* where its charts would be and names the error at the top, and the rest of the page still loads (Overview does the same and never shows a failed figure as zero).
* **Runners:** directory with search, filters and sorting; runner profile with stats, runs, cases, support, account state and staff actions; suspend, reinstate, sign out everywhere, reset profile fields. Exact-email lookup is audited.
* **Support inbox:** conversations from Help and feedback in the app; assign, prioritise, reply (the runner is notified), internal notes, saved replies.
* **Game rules:** loop, GPS, vehicle and speed-route thresholds as versioned rule sets. A change starts with the next season; *apply now* moves running seasons. Shows what stays in code.
* **App control:** kill switches (now also comments, profile photos, group creation, route proposals, stories), tunables, sharing (share-card map minimum, hidden start and finish, privacy-zone margin, publication delay, street map), season timings, post limits and anti-spam limits, releases, monetization, system.
* **SQL editor:** read-only SQL over curated views (`ops_sql` schema) with schema browser, autocomplete, saved and shared queries, history and CSV export. Routes, places, notes, messages, health data, privacy zones and emails are not in the views.
* **Route proposals:** oldest first, with *Part of a run* or *Whole run* and *Loop* or *Start to finish* badges, how long each has waited (past the review target is highlighted), the course with its gates, and what the server already checked (length, region, protected areas passed, existing routes within 100 m). Approving a start-to-finish route asks for a three-point checklist; declining offers common reasons.
* **Live sharing** (support ticket and runner page): whether the runner's live links work and whether sharing with friends is on, never where they are or who they share with. *End live links* (support permission, with a reason) ends them all at once and can turn off sharing with friends; the runner is told in the app.
* **Chat** (runner page, support conversation, Analytics → Chat, two Overview tiles, a reported message on its moderation case): whether chat works for the runner and their own chat choices, counts that help judge a report, daily totals. Never what anyone wrote or whom they write to, except a reported message as evidence. See [Chat](#chat).
* **Stories and groups** (a reported story or group on its moderation case, the queue's *What was reported* filter, App control, Analytics → Stories and groups): see [Stories and groups](#stories-and-groups).
* **Users:** console users (accounts of their own, never runner accounts): add, rename, roles, password emails, disable and enable. See [Console users](#console-users).
* **Board data** (Game, permission *Kill switches and seasons*): the world board's data. See [Board data](#board-data).
* Moderation, Integrity, Appeals, Jobs, Roles & permissions, Audit log.

## Run locally

```
cp apps/admin/.env.example apps/admin/.env.local   # fill in the publishable key
npm install
npm run dev -w @loopfield/admin                    # http://localhost:3100
npm run dev:fixtures -w @loopfield/admin           # sample data, no database or sign-in (dev only)
CONSOLE_FIXTURES_FAIL=ops_metrics npm run dev:fixtures -w @loopfield/admin   # make chosen calls fail, to see how pages degrade
npm run typecheck -w @loopfield/admin && npm run lint -w @loopfield/admin && npm run test -w @loopfield/admin
npm run test:db                                    # includes 12_backoffice.sql, 13_backoffice_controls.sql, 14_api_guards.sql and 26_console_users.sql
```

## Deploy

* **Console (Vercel):** project root directory `apps/admin`, framework Next.js, Node 22.x, function region `bom1` (beside Supabase ap-south-1). Environment variables: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_MAPBOX_TOKEN`, `NEXT_PUBLIC_APP_ENV` (`preview` / `production`). Keep Deployment Protection on for production.
* **Database and edge functions:** the *Deploy backend* workflow (`.github/workflows/deploy-staging.yml`) applies migrations and deploys every function, `console-users` included. Set the function secret `CONSOLE_URL` to the console's production address so set-password and reset emails carry a button (without it they carry the code only). Game rule versions and season timings are read by the edge functions (`session-ticket`, `activity-upload`, `jobs`), so deploy them with the migrations.
* **App:** JavaScript only, so it ships as an over-the-air update to the pilot build (`apps/mobile/.eas/workflows/publish-pilot-update.yml`); see [App](#app) for what it reads. The server enforces every rule either way.

## App

The mobile app follows the back office through the database, without copies of server rules. Every value below is still enforced on the server; the app uses it to show the right thing instead of letting an action fail, and falls back to its built-in defaults when it cannot read it (a missing value never switches a check off).

### What it reads, and from where

| What | Read from | Where the app uses it |
|---|---|---|
| All readable settings | One query of `public.app_config` (row-level security returns the `is_public` rows): `src/lib/appConfig.ts`. Read on launch, whenever the app returns to the foreground, and every five minutes while it is open (`useAppConfigSync`, mounted once at the root); screens share the cached copy (`useAppConfig`) | Everything in this table that says "settings" |
| `maintenance_mode` | settings | Full-screen maintenance screen with the message and the "Back by" time (`src/features/system/SystemGate.tsx`). It waits while a run is recording or paused, then shows; the finished run stays queued and uploads as soon as maintenance ends (`src/state/services.ts`). Nobody gets past it in the app (the operations team works in the back office) |
| `min_supported_app_version` | settings | Hard block: an *Update Loopfield* screen with a store button (never over a recording run) |
| `latest_app_version` (`ios`, `android`) | settings | *Update available* sheet with *Update* (opens the store) and *Not now*; shown once per version, remembered on the phone |
| Kill switches | settings | `comments_enabled`: comment box replaced by a paused note; `avatar_uploads_enabled`: the photo button hidden with a note, drawn avatars still saved (the storage policy lets `<user>/avatar-cartoon-*.jpg` through); `club_creation_enabled`: *New group* hidden, create form disabled; `route_proposals_enabled`: *Propose* disabled with a note, propose form disabled; `territory_capture_enabled` and `speed_titles_enabled`: run types marked paused before a run, GO blocked with *Record privately instead*; `reclaim_enabled` (and capture): reclaiming shown as paused on the Map, and lost cells give `reclaim_paused` as their reason; `messaging_enabled`: Messages, conversations and *Message* on profiles show a paused note; `photo_uploads_enabled`: *Add photos* replaced by a note; `public_publication_enabled`: a note on the Map that results are held back. The server's `feature_paused` error stays as a fallback |
| `post_max_chars`, `post_max_photos`, `comment_max_chars` | settings | New post, sharing a run, comment box |
| `share_map_min_distance_m`, `share_route_trim_m`, `share_street_map_enabled` | settings | Share card: runs shorter than the larger of the minimum and 3 × the hidden distance share without a route, and the card says so; it also says when the street map is switched off |
| `disabled_health_cards` | settings | Health dashboard |
| `paywall_enabled`, `premium_features` | settings | Settings → Subscription and the premium gate |
| `achievement_tier_points`, `achievement_category_bonus` | settings | Ranking explainer |
| `movement_points_per_km`, `movement_points_daily_cap`, `rules_status` | settings | Help |
| `integrity_overrides` | settings, read when a run starts | Live movement check |
| Game rules | `game_rules()`: `useTerritoryRules`, `useSpeedRules` in `src/lib/gameRules.ts`, read again when a screen opens and the copy is over a minute old | Live loop hint and GPS indicators, Help, the tour, the onboarding territory consent, propose-route validation, the route title margin, cell detail, and the "not counted" explanations on run results (with numbers only when the result was judged under the same rule version, or the built-in one) |
| Account status and kind | `ops_whoami()`: the account's status, read at sign-in and again on returning to the foreground (at most once a minute); `app_metadata.loopfield_account` in the session | The suspended state; a console account (`isConsoleAccount` in `src/state/session.tsx`) sees *This is a console account* and can only sign out (`app/_layout.tsx`) |
| Support | `support_unread_count()`, `support_inbox()`, `support_thread()`, `support_create()`, `support_reply()` | Badge on Settings → Message support (refreshed on focus and after any push); *Contact support* links that prefill `/support/new`: a run whose loop or route time did not count (`competition`, `run:<id>`), the suspended state (`account`, `account:suspended`) and error states (`bug`, `error:<message>`) |
| Where you run | `profiles.city_label` and `profiles.country_code` (ISO code, shown with the profile); the neighbourhood in `user_settings.area_label` and `show_area` (readable only by its owner; `profile_card` returns it only when shown) | Profile editor (`src/features/profile/LocationPicker.tsx`): *Use my location* asks the phone once and the phone's own geocoder names the city, country and neighbourhood anywhere in the world; everything stays editable, with a country search. City and country rankings (`achievement_leaderboard` scopes `city` and `country`), Discover (`search_profiles`, `discover_clubs` and `feed_discover` with `p_country` and `p_city`), the Groups page's list and a new group's home city use them |
| Playing areas | `districts` with their `regions` (shapes only when the runner taps *Use my location*) | Never chosen by hand. The phone checks whether its position lies in one and saves it as the profile's district, which gives a new group its members' race; the land leaderboard still filters by district |

### Suspended accounts

A runner whose profile status is `suspended` sees a clear state where the server blocks them: Home (once), before a competitive run, New post and sharing a run, comments, Messages and conversations, creating groups and proposing routes. Each offers *Message support* (support accepts suspended accounts) and *Ask for a review*, which files an `account_action` appeal for the runner's own suspension: once per suspension (`profiles.status_changed_at` names it), decided in the console's Appeals, where accepting reinstates the account. Suspended runners can also appeal other decisions; deleted accounts cannot. Private recording, history and support keep working.

### Testing on loopfield-dev

| In the back office | In the app |
|---|---|
| App control → Comments off | Within five minutes, or on reopening the app, the comment box says comments are paused |
| Maintenance on with a message (and optionally a time) | On launch or foreground the maintenance screen shows the message and "Back by"; a run that is recording continues and the screen appears after it finishes |
| Latest version above the installed one (Settings shows the installed version) | *Update available* appears once; *Not now* or *Update* remembers that version |
| Game rules: a shorter minimum loop, *apply now* | Help (opened again after a minute) and the live loop hint use it |
| Support inbox: reply | A push arrives, Settings → Message support shows the badge, and the conversation opens |
| Users → a console user's email and password | Signing in to the app shows *This is a console account* and offers only to sign out |
| App control → Profile photo uploads off | Edit profile hides *Photo* with a note; *Avatar* still saves a drawn avatar |
| App control → Reclaim off | Lost cells on the Map say reclaiming is paused |
| Runners → suspend a runner | Their app shows the suspended state; *Ask for a review* puts an appeal in Appeals → Waiting, and accepting it reinstates the account |

### Server gaps found while wiring the app

Three were fixed on 18 Nov with the owner's approval (`*_location_and_review_fixes.sql`):

* **Drawn avatars were paused with photo uploads.** The avatar storage policies now let `<user>/avatar-cartoon-*.jpg` through while `avatar_uploads_enabled` is off, as the setting's help promises. Remaining risk: the server cannot tell a drawn picture from a photo, so a modified app could save a photo under that name while photos are paused; reports and moderation still apply.
* **Suspended runners could not file an appeal.** `submit_appeal` now accepts suspended accounts and `account_action` for the runner's own suspension (see Suspended accounts).
* **Paused reclaiming was reported as a closed season.** `my_lost_cells` (and so `territory_cell_detail`) now gives `reclaim_paused`; `season_closed` only when the season is not running.

Still open:

* **Regions and districts cannot be edited in the console yet** (Phase 2). loopfield-dev has one development region, "Development region (Karachi test area)", split into *Dev South* and *Dev North* at latitude 24.89 (seed data); real cities need new region and district rows.

## Database

* **Every UPDATE and DELETE needs a WHERE clause** (`where true` when every row is meant). Supabase's Data API preloads the `safeupdate` library, which rejects them otherwise ("UPDATE requires a WHERE clause", HTTP 400), while migrations, pg_cron and the SQL tests connect directly and never meet that check. `14_api_guards.sql` fails on any function that would trip it and, where the library is installed, runs the console's metrics through it. `*_api_safeupdate_fixes.sql` fixed the two that did: the metrics refresh behind Overview and Analytics, and the app's `reclaim_cells`.
* `*_backoffice.sql`: config registry and history, `ops_set_config`, overview, staff, users search, appeals, audit log, `ops_require_mfa`, `maintenance_mode`, `latest_app_version`.
* `*_backoffice_rbac.sql`: permissions, role definitions, `ops_rbac`, `ops_save_role`, `ops_delete_role`, `ops_grant_role` with escalation guards.
* `*_backoffice_rules.sql`: `internal.rule_catalog`, `internal.rule_versions`, `internal.rule_next`, season pinning trigger and season timing columns, `game_rules()` for the app, `ops_rules`, `ops_save_rules`, `ops_set_next_rules`, `ops_apply_rules_now`, rate-limit overrides and action kill switches in `internal.enforce_rate_limit`, post and comment length limits, sharing settings in `internal.share_route` and `internal.share_payload`.
* `*_backoffice_support.sql`: `support_tickets`, `support_messages`, runner RPCs (`support_create`, `support_reply`, `support_inbox`, `support_thread`) and staff RPCs (`ops_support_*`).
* `*_backoffice_users.sql`: `ops_users_list`, `ops_user_overview`, `ops_set_user_status`, `ops_sign_out_user`, `ops_reset_profile`.
* `*_backoffice_analytics.sql`: `internal.metrics_daily` (hourly via `loopfield-backoffice`), `ops_metrics`, `ops_analytics_breakdowns`, `ops_analytics_funnel`, `ops_analytics_retention`, staff preferences.
* `*_backoffice_sql.sql`: `ops_sql` views, the `loopfield_sql_reader` role, `ops_sql_run` (read-only, rolled back, row-capped, audited), saved queries.
* `*_backoffice_running_features.sql` (26 Nov, after the app's four running-feature stages): `ops_end_live_links`, live-sharing status in `ops_user_overview` and `ops_support_ticket`, the running figures in `ops_overview`, the extra columns of `ops_route_queue` (stretch, shape, hours waited, quick checks), twelve daily metrics in a *Running tools* group, the `max` total in `ops_metrics`, `route_review_target_hours`, health-card options checked by `validate_config_value`, start-to-finish routes behind `rules.edit`, and a fixed search path for `internal.metric_catalog`. See [Running features](#running-features-r1-to-r4).
* `*_in_house_chat.sql` (2 Dec, the in-house chat; `docs/CHAT.md`): a reported message's evidence (`chat_report`, `ops_moderation_case`), held media readable by moderators for the case, removal by a moderator, the chat switches, limits and rate limits in the registry.
* `*_backoffice_chat.sql` (3 Dec, after the chat): `internal.chat_status` and `internal.chat_activity` in `ops_user_overview` (and the status alone in `ops_support_ticket`), twelve daily metrics in a *Chat* group, `internal.period_distinct` so a "distinct" metric's range total counts each runner once, block-range indexes on message and reaction times, and the index on `internal.chat_held_media.case_id`. See [Chat](#chat).
* `*_console_users.sql` (4 Dec): `internal.console_users` and `internal.console_invites`; roles only for console users and the staff columns (`assigned_to`, `decided_by`, `reviewed_by`, `created_by`, `set_by`, `actor_id`, `author_id`) pointing at `auth.users`; `internal.handle_new_user` with the invitation path; `internal.make_console_user`, `internal.console_invite`, `internal.console_password_target`, `internal.console_forgot_target`; `ops_console_users`, `ops_console_user_update`; `ops_whoami` with `kind`; `ops_grant_role` for console users only and in `aal2`; names through `internal.person_label` in `ops_audit_log` and `ops_config_history` (`actor_name`), `ops_config`, `ops_rules`, `ops_sql_saved`, `ops_support_queue`, `ops_support_ticket` and `ops_user_overview`; no roles on runners in `ops_users_list`, `ops_users_search` and `ops_user_overview`; `ops_staff_list` dropped. Existing role holders converted as described under [First admin](#first-admin).
* `*_stale_cleanup.sql` (4 Dec): drops what nothing uses any more: `conversations.channel_id` (Stream), `ops_set_switch` (replaced by `ops_set_config`), `my_staff_roles` (replaced by `ops_whoami`), `my_claim_cells`, `live_link_push` (replaced by `live_push`), `internal.guard_group_size`, `authz.can_view_story` and the `group_max_members` setting; fixes the help of `ops_require_mfa`, `maintenance_mode` and `latest_app_version`.
* `*_board_data.sql` (12 Dec, world board phase 1): `internal.board_tiles`, `internal.board_releases`, `public.off_board_areas`, `internal.place_blocks`, `public.countries`; `internal.h3_resolution`, `internal.h3_parent` and `internal.parse_h3`; the worker's `internal.start_board_tile`, `internal.add_board_areas` (with `internal.board_area_shape`), `internal.points_in_geometry`, `internal.set_place_blocks`, `internal.finish_board_tile`, `internal.fail_board_tile`, `internal.clear_board_tile`; `internal.request_board_tiles` and `internal.land_tiles`; `ops_board_status`, `ops_retry_tile`, `ops_retry_failed_tiles`, `ops_prepare_land_tiles`; the `board` job queue. See [Board data](#board-data).
* `*_location_and_review_fixes.sql` (app, 18 Nov): `profiles.country_code`, `profiles.status_changed_at`, `user_settings.area_label` and `show_area`, `clubs.country_code`; city and country in `profile_card`, `search_profiles`, `feed_discover`, `discover_clubs` and `achievement_leaderboard`; the drawn-avatar storage exception; `submit_appeal` for suspended accounts; `reclaim_paused` in `my_lost_cells`. Back-office functions are unchanged: the user overview still shows the city and district, not the country or the private area.

## Running features (R1 to R4)

What the back office does for the route builder, live links, the picture dot, training, highlights, runners out right now, live runs with friends, heart-rate straps, maps of imported runs, proposals from part of a run, shoes and 3D replay. The rule for every new piece of data: if staff don't need it to run the service, the back office shows a count or nothing.

* **Never shown:** live positions, who has a live link or whom a runner shares with, planned routes, heart rate and training, routes of imported runs, shoe names and photos. The SQL editor cannot read `planned_routes`, `live_links`, `internal.live_positions`, `live_share_people`, `internal.running_now`, `gear` or `internal.route_snap_usage` (pgTAP `20_backoffice_running.sql`).
* **Overview tiles:** live links with a run being shared now (and runs shared with friends), path-following requests this month against `route_snap_monthly_alert` (a warning linking to the switch once passed; 0 means no alert), runners out right now as runners see it (blank below the smallest count shown), speed-route proposals waiting and how many are past `route_review_target_hours`.
* **Daily metrics** (Analytics → Running tools): planned routes saved, path-following requests, live links started and opened, the most runners out at once (its range total is the busiest day), runs shared with friends, proposals from part of a run, start-to-finish proposals, median review hours (reviewers' decisions only), pairs of shoes added, runs with shoes, shoe reminders sent. Path-following requests and the busiest moment are kept per UTC day, so those two metrics use UTC days. Their sources are purged (live links 30 days after they end, per-runner path-following counts after 90 days, peaks after about 13 months, notifications after 180 days), so a refresh keeps the value already counted for older days (`internal.metric_kept`).
* **PostHog:** the dashboard [Running tools](https://eu.posthog.com/project/333912/dashboard/1155435) holds the app events, grouped by stage, with the plan-to-run, offline, live-link, friends and shoes funnels and the recording-quality guardrail. It stays empty until the build with these features reaches testers. The person who runs the release owns it and checks the guardrails before the gate: runs saved with a gap, new crashes in PostHog error tracking, path following against the monthly alert, and safety tickets and live links ended by support (Audit log, action `end_live_links`).
* **Decisions** (open questions in the back-office changes doc, answered as proposed): support may end a runner's live links, audited with a reason; the monthly path-following alert stays at 0 until the Mapbox directions allowance is confirmed; per-runner path-following counts are kept 90 days, then only daily totals; support can also turn off sharing with friends, and the runner is told; staff see daily totals only, never per-runner counts of planned routes or shoes; route proposals have a 48-hour review target.

## Chat

What the back office does for the in-house chat (2 Dec; design in `docs/CHAT.md`). Same rule as for the running features: what staff don't need to run the service is a count or nothing.

* **Never shown:** what anyone wrote, their photos, videos and voice notes, whom they write to, their chats, read state, typing and reactions. The one exception is a reported message: its moderation case shows it as captured (the text and earlier versions, the two messages either side, and its media through five-minute links signed with the moderator's own session). The SQL editor cannot read `conversations`, `conversation_prefs`, `chat_messages`, `chat_attachments`, `chat_reactions`, `internal.chat_message_edits`, `internal.chat_held_media`, `blocks` or `user_mutes`, no curated view is built on them, and its `notifications` view has no column saying who wrote or in which chat (pgTAP `22_backoffice_chat.sql`).
* **Runner page** (users.view): *Chat* says whether chat works for them (paused for everyone, not while suspended), who may start a DM with them (the app's *Who can message you*), their read-receipt and typing choices (both work both ways), then counts: DMs with a message and group chats, messages in the last 24 hours and 7 days, media in 30 days, their messages reported (moderation cases) and removed by moderators, and how many runners block them. Reports and blocks are highlighted.
* **Support conversation** (support): the same status without the counts, and what App control has switched off for everyone, so "my photos stay grey" has its answer beside the ticket.
* **Daily metrics** (Analytics → Chat, `internal.metrics_daily`): messages sent (removed ones included, group notes left out), runners who sent a message (the range total counts each runner once), messages in group chats, DMs started (by their first message, not by opening the chat), photos, videos and voice notes sent, megabytes of media as stored, media the checks turned away, reactions, messages reported, messages removed by moderators. Nothing they count from is purged on a schedule, so `internal.metric_kept` needs no chat margins: a recount after an account is deleted or a group closed counts what is left, like runs.
* **Overview:** *Messages sent today* and *Messages reported today* are on the default Overview for staff with Analytics (10 tiles: two full rows and a row of two); *Messages sent, last 14 days* can be added in Customize. Each opens Analytics → Chat.
* **PostHog:** the dashboard [Chat](https://eu.posthog.com/project/333912/dashboard/1173863) shows the app's `message_action` events (no text, no ids): actions by type per day, runners using chat, and actions refused or failed by action and reason. It counts only runners on build 6 or later who allowed analytics; the daily metrics above count everyone.
* **Decisions** (3 Dec): per-runner chat counts are shown, unlike the running tools' (planned routes, shoes), because moderators need them to judge reports and spam, and they say how much someone wrote, never to whom or what; the support conversation shows the status only; staff cannot end or pause one runner's chat apart from suspending the account (a chat-only restriction would need an app change).

## Stories and groups

What the back office does for stories and the one kind of group (3 Dec; `docs/STORIES.md`, `DECISIONS.md` "Navigation, stories and groups"). Same rule again: staff see counts and switches, and content only as a report's evidence.

* **Moderation:** the queue filters by what was reported (stories, messages, posts, comments, profiles, groups, routes). A story's case shows its picture through a five-minute link signed with the moderator's own session (reporting holds the picture, so it outlives the story), the caption, who could see it (all followers or the author's list), views, whether it had a run sticker and its times. *Remove content* ends it for everyone and keeps the picture with the case; *Restore* brings it back only if it would still be up. A group's case shows its visibility, joining, posting and chat rules, members and posts waiting for approval.
* **App control:** *Stories* (kill switch; stories also stop while *Photo uploads* is off), *Story lifetime (hours)* (24, at most 48), *Stories per runner per day* (20), *Story caption length* (200) and the *Story replies* anti-spam limit (60 an hour). *Group creation* and the group invitation limits are renamed; groups have no member limit.
* **Analytics → Stories and groups:** stories posted, story views (each viewer once per story, authors' own views left out), story replies and stories reported per day; public and private groups and posts waiting for approval at the end of each day. Nothing shows what a story showed, who watched whom or what a reply said. The SQL editor's curated views include none of the story tables.
* **PostHog** (allowlisted, no values): `story_posted` (with run, with heart rate, audience), `story_viewed` (own), `story_replied` (text or emoji, request), `story_reported`, `group_post_decided` (approved or declined).

## Board data

The world board (project doc *world-map-plan*) replaces regions set up by hand: land will count anywhere, except on water and off-limits ground that the data marks. Phase 1 (12 Dec) prepares the data; claims still follow the old region rules until phase 2.

* **What it shows:** the pinned Overture release; how many board tiles (H3 resolution 5, about 250 km²) are ready, waiting and failing, and how many come from an older release; whether the tiles under land runners hold today are ready; the data's off-board areas by kind (water, military, airports, railways, motorways); and the tiles that need attention first, each with its place (the most common city and its countries), its areas, release, attempts and last error.
* **Retry** a tile (it is prepared again with fresh retries, or re-prepared if it is ready), **Retry failing tiles**, and **Prepare tiles under held land** (the first preparation; safe to repeat). Each is audited. A banner says when tiles have waited more than ten minutes, which means the job worker is not working the `board` queue.
* **Where the data comes from:** the job worker (`services/worker`, queue `board`) reads Overture Maps with DuckDB and writes the tile in one transaction; see `DECISIONS.md`, "World board, phase 1". *Board data check* (GitHub Actions, run by hand) prepares tiles from the real release into a throwaway database and prints what they hold, which is the way to look at real data before deploying the worker or adopting a release.
* **Coming:** adopting a newer release (phase 2 on the server, phase 4 on this screen), and the *Off-limits places*, *Reports* and *Countries* screens (phase 4).

## Next

* **Phase 2, game ops:** seasons and events; replay preview; challenges; movement ledger. Regions, districts and exclusion zones are replaced by the world board (project doc *world-map-plan*): *Off-limits places*, *Reports* and *Countries* come with its phase 4. Until then an admin calls the remaining `ops_*` functions from SQL.
* **Phase 3, growth:** push broadcasts, announcements, email.
* **`ops_require_mfa`** affects only the console, which always signs in with the authenticator code, so it can be switched on.
