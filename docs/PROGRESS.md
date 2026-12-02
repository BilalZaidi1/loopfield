# Progress log

Working file kept current so work survives context limits. Newest first.

## 2 Dec 2026: in-house chat (Stream removed)

* Owner's decision: remove Stream Chat completely and build chat on Supabase with every common feature. Plan and design in `docs/CHAT.md` (also the project doc *chat-plan*); branch `feat/in-house-chat`, pull request into `enhancements`.
* Database (`20261202120000_in_house_chat.sql`): conversations extended for groups and versions; `chat_messages`, `chat_attachments`, `chat_reactions`, edit history and held media; 18 chat RPCs for everything the app does; private Realtime topics with members-only policies, signals without content; the `chat-media` bucket with reservation-based uploads; notifications folded per chat with pushes sent within seconds; blocks, group membership notes, threads, reports with context and held media, moderation removal, account deletion and group closing; switches and limits in the back-office registry. pgTAP `21_chat.sql` (93).
* Server: media checks (JPEG metadata stripped, video locations blanked in place), media deletion, chat-aware pushes (no text, mute with mentions excepted, nothing for chats already read); the `chat` and `stream-webhook` functions, Stream jobs, scripts and secrets removed.
* App: chat list, chat, thread, full-screen media, details with search; replies, reactions, edits, delete for everyone, photos, videos, voice notes with waveform and speed, mentions, read receipts and typing with privacy switches (both ways), mute, block and report. A store per chat with a cache, sync by version, an outbox for text written offline, and retries that upload only what is missing. The Stream SDK is gone; new native modules need a new build.
* Console: a reported message shows as captured, with context and its media from short-lived links.
* Found on the way: removing `stream-chat` also removed the Node types its declarations had pulled into the app's type check, so the mobile project now names them; the scripts type-check step went with the last TypeScript script.
* Verification, after merging `enhancements` (PR #12, errors in PostHog): 13 of 14 steps pass (core 175, worker 60, pgTAP 851 in 21 suites with 37 migrations, edge smoke 47, jest 279 in 28 suites, lint 0 errors); the CLI push rehearsal was skipped (no Supabase CLI here). Console: tests 28, lint, type check and `next build`. Visual check of the chat screens on the web build with sample data. Not applied to `loopfield-dev`; nothing has run on a phone (A6, B17, B18). PR #13.

## 2 Dec 2026: errors move from Sentry to PostHog

* The owner's decision: PostHog error tracking replaces Sentry everywhere, so analytics and errors are one service (`DECISIONS.md`, "Errors in PostHog"). Branch `chore/posthog-errors` from `enhancements`.
* Removed: `@sentry/react-native` with its config plugin, Metro config and `src/lib/sentry.ts`; `@sentry/node` in the worker; `@sentry/deno` in the edge functions (import map and lock); the Sentry settings in `eas.json` and the three EAS workflows; `EXPO_PUBLIC_SENTRY_DSN`, `SENTRY_DSN_BACKEND` and `SENTRY_ENVIRONMENT`; Sentry's hosts in the console's CSP; Sentry's token shape in the secret scan (it now looks for PostHog personal keys).
* Core: `observability/exceptions.ts` builds `$exception` events (V8 frames, causes, scrubbed messages) for the servers and scrubs the app SDK's reports (`scrubExceptionEvent`); `scrubSentryEvent` and `scrubBreadcrumb` are gone.
* App: the PostHog client captures uncaught errors and unhandled rejections for every runner; analytics consent now works in `before_send` (only `$exception` until the runner opts in, no runner id without consent, a withdrawal forgets the id). The Metro config comes from `posthog-react-native/metro` (debug IDs for source maps). New test `analytics.test.ts`.
* Edge functions and worker: `_shared/posthog.ts`, one POST per error with no SDK (`EdgeRuntime.waitUntil` in functions; the worker waits for reports still being sent when it stops). New settings `POSTHOG_KEY`, `POSTHOG_HOST`, `ENVIRONMENT`.
* Console: `src/instrumentation.ts` reports the server errors Next.js catches; `rpc()` reports database faults (not permission, rate-limit or validation messages) after the response, with the function's name; the "check Sentry" sentence now points to PostHog. New server settings `POSTHOG_KEY` and `POSTHOG_HOST`.
* Checks: `npm run verify`, 14 of 15 steps (core 171, worker 62, pgTAP 758 in 20 suites with 36 migrations, edge smoke 55, jest 263 in 27 suites, lint 0 errors); the Supabase CLI push rehearsal was skipped (no CLI here; no migrations changed). Console tests 27 and a production `next build`. `expo export` for Android and iOS and `expo prebuild` for both platforms (no Sentry left in the native projects; folders deleted).
* Removing Sentry's native module changes the app's native fingerprint: the app part needs a new build (build 6), and updates published after this reach only that build. What's left in the dashboards is manual step A7.
* Same day, owner's request (no build made): readable app stack traces and native crashes. Release builds upload their Hermes source maps through the `posthog-react-native/expo` config plugin; *Publish pilot update* uploads each update's maps after publishing (`eas/posthog_upload_sourcemaps`). `eas.json` gives every profile `POSTHOG_CLI_PROJECT_ID` and `POSTHOG_CLI_HOST` (the three workflow env blocks match, and `check-pilot-env.mjs` now follows `extends`); the personal API key is a secret Expo variable (A7). `@posthog/cli` 0.20.2 is an optional dependency, since its install downloads a binary. `@posthog/react-native-plugin` 2.13.3 reports native crashes (NDK crashes on Android 12+) with its push features off (client options, `Info.plist`, no MainActivity patch). Decisions in `DECISIONS.md` ("Errors in PostHog").
* PostHog: *Exception autocapture* switched on through the connector. Not done: `POSTHOG_KEY` in loopfield-dev's function secrets (the Supabase connector asks the owner to type the value, and that question got no answer) and in the console's Vercel environment (the Vercel connector can't reach the team's projects).
* Checks: `npm run verify`, 12 steps passed (core 171, worker 62, pgTAP, jest 264 in 27 suites, lint 0 errors); Deno and the Supabase CLI aren't installed here, so the edge-function steps and the push rehearsal ran in CI only. `expo export` for Android, iOS and web, an Android export with source maps (each map carries its debug ID), and `expo prebuild` for both platforms: Gradle applies PostHog's upload script, Xcode's bundle phase runs through PostHog's, the plugin is autolinked on both, MainActivity is unchanged and `Info.plist` has the push switch off (folders deleted). The pilot update workflow passed Expo's validator.

## 27 Nov 2026: app icon and start-up colours

* Reported on build 4: the Android app opened with a green logo that turned purple, and the launcher showed a green icon. The icon, adaptive icon and native splash were still the first placeholder (green ring, yellow dot on `#0E1A14`); the redesign on 6 Nov recoloured the in-app mark and its start-up animation (`BrandSplash`, violet and orange on `#101114`) but not those images, so the native splash showed green until the app's own start-up took over. Notifications were also tinted the old green (`#1F6F4A`), with no notification icon.
* `scripts/make-brand-assets.mjs` draws every one from the mark: `icon.png` (opaque, for iOS and older Android), `adaptive-icon.png` and a new `adaptive-icon-monochrome.png` (Android 13 themed icons), `splash.png` (the mark the same size as `BrandSplash`'s) and a new `notification-icon.png`. `app.config.ts` uses `#101114` for the splash and the adaptive icon's background, adds the themed icon and the notification icon, and tints notifications `#6762F0`.
* Checked with a local `expo prebuild` for Android and iOS (then deleted): the launcher icon layers (with the themed layer), `#101114` for the splash and icon backgrounds on both platforms, the opaque 1,024 px iOS icon, and the notification icon and colour in the Android manifest. The images are native, so they show only with a new build (build 5); the change also changes the native fingerprint, so updates published after it reach only build 5.

## 26 Nov 2026: running features, stage 4 (R4)

* Features 7, 8 and 9 of the plan, traced as RF7, RF8 and RF9 in `TRACEABILITY.md`; decisions in `DECISIONS.md` ("Running features, stage 4"). Branch `feat/running-r4`, started from `feat/running-r3` before that stage was merged; one pull request for the stage, to be merged after stage 3's. This is the last app stage: the back-office pass comes next.
* The two open questions for this stage were taken at the plan's recommendation: start-to-finish speed routes off (`route_proposals_a_to_b`) and 700 km for new shoes' reminders (`gear_reminder_default_km`).
* A speed route from part of a run: *Whole run* or *Part of this run* with two sliders and live checks (length, loop or start to finish, protected areas through the new `my_protected_areas()`, parts already proposed). `propose_route` takes the part's ends as two optional arguments (older apps unchanged); the proposal job finds the ends in the run's fixes and checks just that part; a founding run times only the part. A whole private run, which the old path could never accept, is sent as a part from start to finish. Core `speed/stretch.ts`.
* Shoes: `public.gear` (private, changed only through its functions), `activities.gear_id`, new runs counting towards the pair for new runs, totals and runs, reminders at 90% and 100% (no name in the notification), retiring and deleting, photos in the private `gear-photos` bucket, the export and account deletion. Me → Shoes, a pair's screen, the pair on the run summary and the run page, the shoe highlight with the run's pair (never shareable). Switch `gear_enabled`, settings `gear_max_items` and `gear_reminder_default_km`.
* Replay: core `recording/replay.ts` (about 20 seconds whatever the length, smoothed headings, zoom by length, pace shades from splits, kilometre or mile markers); the replay screen with play, pause, drag and double speed; a flat map with Reduce Motion or under 30 frames a second. Switch `replay_enabled`. A one-thumb accessible slider (`components/Slider.tsx`) serves the replay and the part of a run.
* Analytics: `route_proposed.from_stretch`/`shape`, `gear`, `replay`, `run_saved.gear`; no names, distances, lengths or places.
* Checks: `npm run verify`, all 15 steps (core 166, worker 59, pgTAP 683 in 19 suites with 35 migrations, edge smoke 55, jest 259 in 26 suites, lint 0 errors), including the payload check extended to stage 4. Worker tests run a part of a run end to end, and the export and deletion with shoes. Visual check on the web build with sample data (Shoes, a pair, the run's shoes sheet, the sliders, the replay controls); maps aren't drawn on the web.

## 26 Nov 2026: running features, stage 3 (R3)

* Features 4 and 6 of the plan, traced as RF4 and RF6 in `TRACEABILITY.md`; decisions in `DECISIONS.md` ("Running features, stage 3"). Branch `feat/running-r3`, started from `feat/running-r2` before that stage was merged; one pull request for the stage, to be merged after stage 2's.
* Heart-rate straps: `react-native-ble-manager` 13.0.2 rather than `react-native-ble-plx`, because React Native 0.88 runs only the New Architecture and ble-plx is still an old-style module (the plan's named fallback). Core reads the standard heart-rate and battery packets (8 new tests). Settings → Sensors pairs a strap (only in builds that have Bluetooth); during a run the strap connects by itself, the recorder shows heart rate and zone, a drop says so and reconnects; readings go into the phone's health cache as the app's own source, which outranks a watch for the same minutes everywhere heart rate is read; a discarded run's readings are deleted. `run_saved` says where heart rate came from. Switch `ble_sensors_enabled` (migration `20261125210000_running_r3`, pgTAP `18_running_r3`).
* Maps of imported runs: imported runs get their own page; *Show maps for imported runs* in Health connections; a route is read from Health Connect only when the runner taps *Show map* (Android asks once per route), kept in the health cache and deleted when maps are turned off, the health app is disconnected or the cache's retention ends. `READ_EXERCISE_ROUTES` declared. Health card `imported_routes` hides it.
* Help: two lines on where strap readings and imported maps are kept.
* Test runs no longer wait five minutes before Jest exits: the recorder's first read of the app settings now keeps them like the app's hooks do, instead of leaving a five-minute clean-up timer behind.
* Checks: `npm run verify`, all 15 steps (core 150, worker 55, pgTAP 606 in 18 suites, edge smoke 55, jest 234 in 25 suites, lint 0 errors), including the payload check extended to stage 3: no heart rate, strap name or id, or route point in anything sent. `npx expo prebuild` for Android and iOS to check the manifest and the iPhone settings (folders deleted). The Sensors screen and the imported run page were not checked visually: on the web there is no Bluetooth or Health Connect, so both show their "not available" states.
* Not deployed and nothing published; the new Android build comes at the end.

## 25 Nov 2026: running features, stage 2 (R2)

* Features 3, 5, 12 and 13 of the plan, traced as RF3, RF5, RF12 and RF13 in `TRACEABILITY.md`; decisions in `DECISIONS.md` ("Running features, stage 2"), where the stage's four open decisions were taken at the plan's recommendation. Branch `feat/running-r2`, started from `feat/running-r1` before that stage was merged; one pull request for the stage, to be merged after stage 1's.
* Core: `health/training.ts` (effort from heart-rate zones, feel or the moderate estimate; 6-week and 7-day loads and balance; comparison with the eight weeks before; Riegel race predictions) and `recording/highlights.ts` (eight fixed rules, at most three lines, with memory so lines don't repeat), 18 new tests.
* Database: migration `20261125200000_running_r2`: three switches and four settings with their registry rows; the `running_now` and `friends_live` request limits; runners out right now (check-ins with only the run's id, counts by profile city and country never under 5, stale runs dropped, the day's peak kept, the opt-out); live runs with friends (mutual follows checked on every call, chosen friends or all, a `friends` kind of live link that the public page refuses, positions in protected areas always held back, the last few minutes of path, one push for up to three links, turning sharing off ends a share); the friends a runner chose in the account export. pgTAP `17_running_r2` (55); 602 assertions in 17 suites.
* App: Training (Progress card, a screen with the loads, a twelve-week chart with a table view, and race predictions; the effort line on the run summary and the run page), highlights at the top of the run summary and the run page (Hide; optional on share cards, never the effort line), runners out right now on the Map tab and Home with the three counts, friends running on the Map tab (picture markers with heading and recent path, the list, each friend's card), Privacy → *Live runs with friends* (who sees runs, the choice of friends, the plain-words note that friends see runs that take land, *Count me in runners out right now*), and the Record tab's reminder with *Not this run*. Training and highlights are worked out on the phone and never uploaded.
* Checks: `npm run verify`, all 15 steps (core 142, worker 55, pgTAP 602, edge smoke 55, jest 209 in 24 suites, lint 0 errors), including the payload check extended to stage 2: no effort, load, prediction or heart rate in anything sent, and check-ins and choosing friends carry no position. Web screenshots of the new screens, light and dark (the temporary preview route is deleted); fixed from them: a friend without a display name showed "@" as their initial and their handle twice, and the friend picker showed a navigation arrow instead of a choice mark.
* Not deployed and nothing published.

## 25 Nov 2026: running features, stage 1 (R1)

* Planned 20–25 Nov in two Claude Docs (the implementation plan and the back-office changes); on 25 Nov the owner asked for the app work of all four stages before the back office, and nothing goes to testers until the end. Traced as RF1a–RF11 in `TRACEABILITY.md`; decisions in `DECISIONS.md` ("Running features, stage 1"), where the stage's three open decisions were taken at the plan's recommendation. Branch `feat/running-r1` from `enhancements`, one pull request for the stage.
* Database: migration `20261125100000_running_r1`: planned routes (private, measured and checked by the database, a per-runner limit), the path-following counter, live links with their runs and positions (positions only in `internal`, protected areas held back, the every-minute tick in `run_maintenance`, 24-hour deletion, a daily clean-up job), four switches and nine settings with their registry rows, the `live_link` request limit, and planned routes and live links in the account export. pgTAP `16_running_r1` (50); 547 assertions in 16 suites.
* Edge function `route-snap`: Mapbox walking directions with a server-side token (`MAPBOX_DIRECTIONS_TOKEN`, not set yet: A14) within a daily budget per runner; straight legs with a note otherwise. Worker tests 5, HTTP smoke checks, and the deploy workflow's 401 check.
* App: the route builder (Map tab → Planned routes, and the Record tab), planned routes with offline maps and an estimated size, following a planned route or the raced speed route's line (dashed line, distance done and left, off-route and back-on-route cues from the background task), live links (before GO and during a run, the Live badge with opens, Stop sharing, the standing link's reminder, Privacy → Live location), the public page `/l/<token>` (no analytics, not indexed), the picture as the position dot (run map and Map tab; Settings → During runs), and sign-out removing the phone copies. Run rows for following and live links are deleted with the run's other local data.
* Checks: `npm run verify`, all 15 steps (core 124, worker 55, pgTAP 547, edge smoke 55, jest 189 in 23 suites, lint 0 errors), including a payload check: no analytics event or log line carries a position; web screenshots of the live page in ten states and of the app pieces (the temporary preview route is deleted).
* Not deployed and nothing published: no app update goes to testers before every stage and the back office are done (owner, 25 Nov).

## 19 Nov 2026: CI green again

* CI's `verify` job used the `postgis/postgis:16-3.4` container, built on Debian 11 "bullseye"; bullseye's PostgreSQL packages left apt.postgresql.org at the end of September, so installing pgTAP there failed and the job stopped before any check (PR #1 and PR #2). The job now installs PostgreSQL 16, PostGIS and pgTAP from Ubuntu 24.04's packages, like the local checks; a type error that had been hidden behind it (two samples without `seq` in `packages/core/test/rule-overrides.test.ts`) is fixed. Commit `7f90e7e`: `verify` (all 15 steps executed) and `mobile-bundle` pass on GitHub.

## 18 Nov 2026 (later): location for a global app, and the three server gaps fixed

* Owner's decisions (traced as BS13–BS16; reasons in `DECISIONS.md`, "Location and review fixes"): Loopfield is global, so a runner's place is a city and a country found by the phone's own geocoder (not Mapbox, whose stored results need paid permanent geocoding), with the neighbourhood private unless shown; and fix drawn avatars, suspension reviews and the paused-reclaim reason. These change the server, with the owner's approval.
* Database: migration `20261118120000_location_and_review_fixes` (country and status date on profiles, area in the runner's own settings, community country, place-based Discover and rankings with the district parameters kept for older app versions, the drawn-avatar storage exception, `submit_appeal` for suspended accounts, `reclaim_paused`). pgTAP: new suite `15_location_and_reviews` (48) and a paused-reclaim case; 497 assertions in 15 suites. The test runner now also fails a wrong plan count.
* App: *Where you run* in the profile editor (one tap fills city, country and area; everything editable; country search; *Show my area on my profile*), with Dev North/Dev South gone from it; place text on profiles; Discover, the Home feed and the Clubs tab by city, country or everywhere; the City ranking; *Avatar* while photos are paused; *Ask for a review* on the suspended state; paused-reclaim texts. jest 161 in 21 suites.
* Merged the back office's safeupdate fix (`e3d54e6`) into the branch first; its migration was already on loopfield-dev, so this one is dated after it.
* Deployed: backend through the Deploy backend workflow on the branch (run 44281010842, migrations only), checked on the hosted database (and read-only calls as the project's one account); then pilot update `b5f482bf…` from `2ee821c`, runtime `219bb6f…`, the installed APK's, so it arrives on the next two launches. Not yet tried on a phone.

## 18 Nov 2026: the app follows the back office

* Requested 18 Nov (traced as BS1–BS12 in `TRACEABILITY.md`; decisions in `DECISIONS.md`, "Back-office sync"). Branch `app/backoffice-sync` from `feat/back-office`, PR into `feat/back-office`. JavaScript only: no database object or edge function changed.
* One settings source; maintenance screen; update prompt and forced update; kill switches, limits and season rules in the UI; share card explanations; support badge and Contact support links; operator screens by permission behind an authenticator code; suspended state; city picker with location detection.
* Checks: typecheck, lint (0 errors), jest 153 tests in 20 suites (34 new), client queries, generated types; web screenshots of the new screens in light and dark.
* Found on the server and left unchanged (see `BACK_OFFICE.md`, "Known server gaps"): drawn avatars are blocked with photo uploads; suspended runners cannot file appeals; paused reclaiming is reported as a closed season.
* Published from `3d9cb50` (PR #2): pilot update `a453fbf4…` (update `01a1eda5…`), runtime `219bb6f…`, the installed APK's; the app's installed version stays 0.1.0, shown in Settings with the update id. CI: `mobile-bundle` passes; `verify` stops at installing pgTAP, as on PR #1.

## 12 Nov 2026: owner feedback on the pilot APK

* Reported with screenshots from the pilot APK (version code 3); traced as FB1–FB8 in `TRACEABILITY.md`, decisions in `DECISIONS.md` ("Owner feedback round").
* Recorder: one full-screen map from choosing the run type to finishing (the separate GO screen is gone); the live numbers are measured to fit their columns (the panel showed "0...." with "km" over the Time label).
* Share card: the runner's picture; a Mapbox street map under the shared route, falling back to the drawing; the loop mark and an explanation when a run is too short to share its route. The black area came from the only run on the server being 494 m, under the 600 m below which no route is shared.
* Communities: "Avatar" instead of "Cartoon avatar"; each create button starts only its own kind; owners and admins pick the colour (five) and a cover design (Plain or an artwork); the logo keeps its ring in Manage. Migration `20261112000100`.
* Health: a form per metric instead of one template with a list of every day; weeks beyond 31 days; numbers on request; explained empty periods.
* Refactors that came with it: the recorder's panels (`features/run/RecorderParts.tsx`), the Look editor (`features/clubs/BrandingEditor.tsx`) and the metric screen (`features/health/MetricView.tsx`) moved out of route files.
* Verified: `npm run verify` passed (pgTAP 339, jest 119); web screenshots of every changed screen; the share card's projection checked against real Mapbox static images (within one image pixel).
* Deployed from `c51eb4a`: backend through the Deploy backend workflow (run 43153297077, migration `20261112000100`, hosted grants checked); pilot update `7d064538…` (runtime `219bb6f…`, the pilot APK's, so the installed APK takes it), web deployment `m4ssqmtzeb` and Expo Go preview `56b77eed…`. No new APK needed.

## 11 Nov 2026 (evening): enhancement release

* Requested 11 Nov as a 15-section brief (traced as EN1–EN15 in `TRACEABILITY.md`; rules and numbers in `DECISIONS.md`, "Enhancement release"). Built on branch `enhancements` in six stages, each verified and committed (`7dcab99` … `d0b4018`).
* Stage 1 (run map, integrity, spacing): full-screen live map that follows the runner with recenter and auto-resume, 3D; record-envelope and step-cadence checks with live warnings and auto-pause; held loops, integrity trail, appeals and credit-back on the server; Android last-card spacing; compact actions after a run.
* Stage 2 (layers): permanent all-time map per region, separate season race, events (territory or distance, individual or club) and club races, from one evaluation per run; layer picker, events screens, standings, results.
* Stage 3 (shares): route (ends and private areas left out) and land on feed cards with an interactive map; share images in three formats with optional on-device heart rate; revocable public run pages with a QR code.
* Stage 4 (communities and groups): two products, group chat, branding, admins, ownership offers, hand-over before leaving, succession, deletion; logos across the app.
* Stage 5 (notifications and email): land items after publication (own captures pushed; losses in-app only), contested land, friends' runs, members, announcements, season results; centre tabs; push policy; branded email with an outbox, preferences, suppressions, failure handling, one-click unsubscribe and security notices. Fixed the email invitation link (it did not match the app route).
* Stage 6 (avatars): cartoon avatar builder and photo choice; runners' pictures on their land with grouping and a runner card; a stacked-buttons pass.
* Deployed: backend through the Deploy backend workflow (`deploy/dev` at `d0b4018`, run 43041994519): migrations `20261111000100`–`…000300` applied, 11 functions deployed (new: `email`), every post-deploy check passed. Review fixes followed as migrations `…000400` (friends told only once a shared post is visible; layers counted once) and `…000500` (internal function grants), deployed the same way.
* Published: Android pilot APK `de44b4c3…` (version code 3; new runtime `219bb6f…` because of the new native modules), web deployment `ssf9lick8v` and Expo Go preview `88549c4c…` from `e676b38`; pilot update `edb08ff8…` from `5a476fc`, whose runtime matches the APK (see `VERIFICATION.md`, Hosted resources). Final `npm run verify` on `5a476fc`: all 15 steps passed.
* Completion report for the owner: the Claude doc "Loopfield enhancement release: completion report" (audit, what was built, heart rate, bugs, database changes, evidence, limitations and manual steps).

## 11 Nov 2026: movement points, reclaiming, challenges and global ranking

* Requested 6 Nov, outside PRD v1.2 (traced as MP1–MP3, RC1–RC4, AC1–AC3, UI1 in `TRACEABILITY.md`; rules and numbers in `DECISIONS.md`).
* Backend (migration `20261106000100`): points ledger and balances from server-verified distance of every run (public or private), daily cap, revocation and reinstatement with run outcomes, self-healing sweep; lost-cell queries and `reclaim_cells` (one transaction, request ids, rate limit, eligibility re-checked, reclaims applied as one-cell claims so newest-wins and replay still hold, published at once, refunds and withdrawals on invalidation); 24 challenges in six categories with automatic tiered badges, score and ranking with everyone, country, region, friends and club scopes and privacy rules.
* App: points pill, lost-cell layer, reclaim mode and list flow with a receipt and confirmation on the Map; points screen; challenges and badges; global ranking; profile achievements; points on run summaries; badge and refund notifications; Help sections.
* Also fixed: native maps drew no cells at all, because server cell ids are decimal text (see `VERIFICATION.md`).
* Visual review in a browser found eleven layout and wording defects, all fixed (`VERIFICATION.md`).
* Deployed 11 Nov from `116add2`: backend to `loopfield-dev` through the Deploy backend workflow (`deploy/dev`), then the pilot update (group `c890905a…`, runtime `d0d57d9…`, reaches the replacement APK), the Expo Go preview (group `2908f0c4…`) and the web preview (`loopfield.expo.app`, deployment `q63gw1nq33`).

## 6 Nov 2026: frontend redesign

* New design system (`docs/DESIGN.md`): semantic light and dark tokens, module colours, Figtree type scale loaded as JS assets, motion that respects Reduce Motion, new icon set, rebuilt component library, one stack header with a real "Back" label, a tab bar with a raised Record button and a sidebar on wide screens, animated splash.
* Theme: System / Light / Dark in Settings, saved per device; native pieces follow the choice.
* Map: full-bleed game board with theme base maps, glowing own land, rival hues, dashed unavailable areas, a faint cell grid, route casings, pulsing location, floating controls, a bottom sheet with the text summary and panels for tapped cells and routes, and a map key. Ownership, scoring, speed and validation code unchanged.
* Every screen redesigned (auth, onboarding, Home dashboard, Map, Record, live run, summary, history, progress, health, clubs, social, profile, settings, help, reports, operator tools) plus a first-run tour; social sign-in buttons appear only for providers enabled in Supabase.
* Review fixes folded in: welcome actions pinned on screen, "Resend verification" only after an unverified sign-in, show-password toggle, Back label, real map summary without a drawable map, readable chart dates (and a time-zone fix for week keys), health type toggles hidden where health cannot connect, speed routes listed without a map, browser-specific goals copy.
* No backend contract or schema change; no new native module (local fingerprint unchanged), so the redesign ships as an update to the existing pilot build and to Expo Go.

## Status snapshot (5 Nov 2026)

| Area | State | Evidence |
|---|---|---|
| Rules engine `packages/core` | Done | 67 unit tests |
| Database (14 migrations) | Done locally; dev project has `…000100`–`…000600` + seed | 114 pgTAP assertions; `supabase db push` rehearsal passes |
| Edge functions (10) and worker | Done; not deployed | 21 integration tests; `deno check`; 24 Deno HTTP smoke checks |
| Mobile app (49 screens + subscription, club creation, operator tools) | Done; Android APK built in the cloud; no device run yet | typecheck, lint, 21 jest tests, Android/iOS bundles, prebuild, Expo Android build |
| Generated DB types + query checks | Done | `gen-types --check`, `check:queries` |
| Connectors | Supabase dev project, PostHog dashboard done; Sentry blocked (403); Resend, Stream, RevenueCat, Mapbox, EAS need the owner | `docs/VERIFICATION.md` §Hosted resources |
| Docs, CI, setup scripts | Done | `docs/*`, `.github/workflows/*`, `scripts/*` |

## 5 Nov 2026 (afternoon)

* Code pushed to GitHub `BilalZaidi1/loopfield` (`main` and `verification-and-docs`); Expo project `@bilalzaidi95/loopfield` linked to it.
* Android `pilot` profile added (standalone internal APK, development backend values, no signing credentials). First cloud build failed (compileSdk 36 → needs 37); second build succeeded: build `3905eb83-c70c-4439-b343-02c7e6230053`.
* Jest 30 / Testing Library 14 alignment after the build server's `expo doctor` check.
* Still open before useful testing: database migrations `…000700`+, edge functions and secrets, Auth URL settings (`docs/MANUAL_STEPS.md` A1–A4).

## 5 Nov 2026

* Added generated Supabase types (postgres-meta over the migrations) and typed the app's client; RPC names are now compile-checked and `scripts/check-client-queries.mjs` checks select columns and RPC arguments.
* Installed Deno 2.9.6 and Supabase CLI 3.0.0 in the workspace: all edge functions type-check; a Deno smoke test exercises every function over HTTP; `supabase db push` applies all migrations to a fresh database and the pgTAP suite passes on it.
* Fixed two runtime defects found that way (postgres.js array parameters on cold start; `ConfigError` reported as 500) with regression tests; fixed a protected-area insert guard and a deprecated config key; added the missing data-export (FR09) and exploration (FR19) tests.
* Wrote `scripts/verify.sh`, `setup-supabase.sh`, `setup-stream.ts`, `gen-types.sh`, `test-cli-push.sh`, `smoke-functions.mjs`, CI and staging workflows, `supabase/functions/.env.example`, and the docs.
* Remote migrations `…000700`+ were left for the owner (`scripts/setup-supabase.sh migrate`): the connector's confirmation for statements containing `DELETE` had been cancelled by the client and was not retried.

## 4 Nov 2026

* Rules engine, schema, RLS, territory and speed engines, social and ops APIs, jobs, storage, schedules; pgTAP suite with a Supabase shim.
* Edge functions, shared job handlers, Node worker, integration tests.
* Mobile app: all screens, recording and upload queue, maps, chat, billing, push, on-device health.
* Supabase `loopfield-dev` created (ap-south-1); first six migrations and the seed applied; advisors reviewed; performance fixes written as migration `…001400`. PostHog dashboard and five insights created. Sentry project creation refused for the member account.

## Next steps

1. Owner: `docs/MANUAL_STEPS.md` section A (migrations, secrets, functions, auth hook, Resend, the chat rollout in A6, Sentry, Mapbox, EAS).
2. First development builds on one iPhone and one mid-range Android; run the device checks in `docs/MANUAL_STEPS.md` B5.
3. Field calibration of the proposed thresholds before any public competition.
