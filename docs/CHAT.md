# Loopfield chat (in-house) — plan and design

Written 2 Dec 2026 against `enhancements` at `234c1e1` and the live `loopfield-dev` database (36 migrations, identical to the repo). Owner's decision the same day: remove Stream Chat completely and build chat on Supabase, with every common chat feature. Work happens on `feat/in-house-chat` and comes back as a pull request into `enhancements`.

## 1. Decisions (defaults taken; each can be changed later)

| Topic | Decision |
|---|---|
| Who chats | Direct messages between two runners, with the existing rule: by default mutual followers only (`user_settings.messages_from`: mutual, followers or nobody), and blocks always win. Group chat for *groups* (private crews of up to 100, invitation only). *Communities* keep posts and announcements and get no chat in this release. |
| Features | Text and emoji; emoji reactions (one per person per message, any emoji); replies that quote a message; threads; @mentions in groups; editing for 15 minutes (moderators keep the earlier text for 90 days); deleting your own messages for everyone; photos (up to 10 per message); short videos (up to 60 s and 50 MB, from the library); voice notes (up to 2 minutes); read receipts; typing indicators; unread counts and badges; mute per chat; search within a chat; copy text; report a message; block (a DM closes); unsent text kept on the phone and retried. |
| Presence | No "online" or "last seen". Runs are published with a delay so nobody can follow a runner live; presence would undo that. |
| Read receipts and typing | Each has a personal switch in Privacy (on by default). Read receipts are reciprocal: turning them off also hides other people's. The PRD's earlier default (off) changes here at the owner's request. |
| Push previews | Unchanged rule: no message text in pushes. "Ali sent you a photo", "3 new messages in Morning Crew". Mentions reach you even in a muted group. |
| Media privacy | Photos are re-encoded on the phone (location removed) and again on the server before anyone else sees them. Videos have location metadata blanked on the server before they are shown. Voice notes are recorded in the app. All media sit in a private bucket and are reached only through short-lived signed links by people in the chat. No link previews. |
| History | Stream history is not migrated (the dev database has 1 DM and no group chats). The existing DM row is kept, so it reopens empty; since 3 Dec it is not listed until someone writes in it (section 14). New group members see the group's earlier messages. |
| Switches | `messaging_enabled` becomes the master chat switch (DMs and groups; it used to cover DMs only). Conversations stay readable while it is off. New: `chat_media_enabled` (photos and videos) and `chat_voice_enabled`. Photos also follow `photo_uploads_enabled`. |
| Retention | Messages stay until deleted. Media of deleted messages is removed within minutes, unless held for a moderation case (held until 90 days after the case closes). Edit history: 90 days. |
| Account deletion | Removes the person's messages, reactions, media and their DM conversations (both sides), as Stream did. In groups, a deleted runner's message that others replied to in a thread becomes "Message deleted" so the thread survives. |
| Closing a group | Its chat is deleted with it by a job (unchanged rule). |

## 2. What Stream did today (removed by this work)

- App: `stream-chat` client and custom text-only screens (`src/chat/client.ts`, `app/(app)/inbox/[channel].tsx`, inbox list).
- Edge functions: `chat` (token minting, DM creation, group open, report) and `stream-webhook` (one notification per message); `_shared/stream.ts`, `_shared/api/chat.ts`, the Stream part of `_shared/api/webhooks.ts`, `STREAM_API_KEY`/`STREAM_API_SECRET`.
- Jobs: `sync_group_chat`, `sync_block` (freeze), `deactivate_user`, `moderate_message`, `configure_stream`, Stream deletion in `close_club` and in the account-deletion `chat` step.
- Database: `conversations.channel_id`, triggers that queue Stream syncs (group membership, blocks), `ops_moderate` queuing Stream deletions, export note "held by our messaging provider".
- Scripts and tests: `scripts/setup-stream.ts`, Stream parts of `smoke-functions.mjs`, `services/worker/test/stream.test.ts`, Stream cases in `integrations.test.ts`, the Stream webhook verifier in core.

## 3. Architecture

```
Phone (Expo)                                   Supabase (ap-south-1)
  chat screens ── RPCs (security definer) ───► Postgres: conversations, chat_messages, chat_attachments,
  local cache + outbox                          chat_reactions, conversation_prefs (read state, mute)
  Realtime (private Broadcast) ◄── signals ─── triggers/RPCs: realtime.send(...) topics chat:<id>, inbox:<user>
  Storage (signed URLs) ◄──── chat-media bucket (members-only policies)
                                               jobs: push_pending, process_chat_media, delete_chat_media
                                               ─► Expo push (generic previews)
```

- **Postgres is the only store.** Every write goes through an RPC that re-checks the account, membership, blocks, switches and rate limits. Tables are readable only through RPCs that apply the viewer's rules (blocked senders, deletions).
- **Realtime carries signals, never content.** Private Broadcast topics: `chat:<conversation>` (events `change` with a version, `read` with a user and seq, `typing` sent by phones) and `inbox:<user>` (`inbox` with a conversation id). Phones then fetch through RPCs. Policies on `realtime.messages` allow a topic only to members. The dashboard switch "Allow public access" in Realtime settings should be turned off (owner step).
- **Sync by version.** Each conversation keeps `last_seq` (message order) and `last_version` (every change: new message, edit, delete, reaction, thread reply count, media ready, moderation). Changes take the conversation row lock and bump `last_version`, so versions commit in order. A phone keeps a cursor per chat and calls `chat_sync(conversation, since)`; after any reconnect or return to the foreground it syncs, so nothing is missed.
- **Push in seconds.** Sending queues `push_pending` for each recipient with no delay and kicks the job runner through `pg_net` (at most once every 2 seconds), instead of waiting for the once-a-minute cron.

## 4. Data model

**`public.conversations`** (existing, extended): `kind` ('dm', 'group'), `club_id` (groups, unique), `member_a`/`member_b` (DMs only), `frozen` (block, closed group), `last_seq`, `last_version`, `last_message_at`, `updated_at`. `channel_id` becomes nullable and is dropped after rollout. One conversation per group is created with the group (and backfilled).

**`public.conversation_prefs`** (existing, extended): `muted`, `hidden`, plus `last_read_seq`, `last_read_at`. Rows exist per member as needed.

**`public.chat_messages`**: `id`, `conversation_id`, `seq`, `version`, `sender_id`, `client_id` (idempotency from the phone), `kind` ('user', 'system'), `body` (≤ 2,000 characters by default), `system_event` (joined, left, removed, renamed, created), `reply_to_id`, `thread_root_id`, `reply_count`, `last_reply_at`, `mentions uuid[]`, `edited_at`, `deleted_at`, `deleted_by` ('sender', 'moderator', 'system'), `created_at`. Unique `(conversation_id, seq)` and `(sender_id, client_id)`.

**`public.chat_attachments`**: `id`, `conversation_id`, `message_id`, `uploader_id`, `kind` ('image', 'video', 'voice'), `mime`, `bytes`, `width`, `height`, `duration_ms`, `waveform smallint[]` (voice), `path`, `thumb_path` (video poster), `status` ('pending', 'processing', 'ready', 'rejected', 'deleted'), `position`, `held_case_id` (moderation hold), `created_at`.

**`public.chat_reactions`**: `(message_id, user_id)` primary key, `emoji`, `created_at`.

**`internal.chat_message_edits`**: earlier text of edited messages, for moderators, kept 90 days.

**`public.user_settings`**: `chat_read_receipts`, `chat_typing` (both default true).

**Storage**: private bucket `chat-media` (50 MB limit; JPEG, MP4, QuickTime, AAC/M4A). Paths `<conversation>/<attachment>.<ext>` and `<conversation>/<attachment>.thumb.jpg`. Upload allowed only for a reservation made by the same person in the last hour; reading allowed to members of the chat once the attachment is ready (the uploader at any time), and to moderators for media held by a case.

## 5. Server API (RPCs)

| RPC | Purpose |
|---|---|
| `chat_inbox()` | Chats with title, picture, last message preview, unread count, unread mention, muted, archived, closed. A DM is listed only once it has a message after the runner's cleared point (3 Dec). |
| `chat_open_dm(target)` | Finds or creates the DM after the recipient rule; replaces `POST /chat/conversations`. |
| `chat_open_group(club)` | The group's conversation for an active member; replaces `POST /chat/group`. |
| `chat_conversation(id)` | Header and state: title, people (groups), permissions (can send, why not), mute, read state allowed by privacy. |
| `chat_messages(id, before_seq, limit)` | A page of the main timeline (newest first), with the people it mentions. |
| `chat_sync(id, since_version, limit)` | Everything that changed since a cursor, threads included. |
| `chat_thread(root)` | A thread's root and replies. |
| `chat_send(id, client_id, body, reply_to, thread_root, attachments, mentions)` | Sends (idempotent per `client_id`). |
| `chat_edit(message, body)`, `chat_delete(message)`, `chat_react(message, emoji)` | Own edits within the window, delete for everyone, set or clear a reaction. |
| `chat_mark_read(id, seq)` | Read state; also marks that chat's notifications read. |
| `chat_set_muted(id, muted)` | Mute a chat (mentions still come through). |
| `chat_set_archived(id, archived)` | Move a chat to or from Archived (3 Dec). |
| `chat_clear(id)` | "Delete chat" (DM) or "Clear messages" (group) for the caller only; returns the cleared point (3 Dec). |
| `chat_prepare_upload(id, kind, mime, bytes, duration_ms, width, height, waveform)` | Reserves an attachment and returns its path (and poster path for video). |
| `chat_report(message, category, details)` | Report with the message and 2 before and after as restricted evidence; holds its media. |
| `chat_search(id, query)` | Search text within one chat. |
| `chat_reactions_of(message)`, `chat_read_by(message)` | Who reacted; who has seen a group message (only people sharing read receipts). |
| `badge_counts()` (changed) | Adds `messages` (chats with unread messages); the bell count leaves out chat. |

Removed: the `chat` and `stream-webhook` edge functions.

## 6. Media and voice

- **Photos**: picked or taken on the phone, re-encoded to JPEG (longest edge 2,048 px), uploaded, then `process_chat_media` strips metadata again and records the size. Others see the photo once it is ready (seconds); the sender sees it at once.
- **Videos**: picked from the library (60 s, 50 MB by default), poster frame made on the phone (`expo-video-thumbnails`), uploaded; the job blanks ISO 6709 location strings inside the `moov` box in place (no offsets change) before the video is shown. Played with `expo-video`.
- **Voice notes**: recorded with `expo-audio` (AAC in M4A), level samples kept as a 40-bar waveform, up to 2 minutes. Ready at once. Played inline with speed 1x, 1.5x, 2x.
- New native modules (they need a new build): `expo-audio`, `expo-video`, `expo-video-thumbnails`, `expo-clipboard`. Android `RECORD_AUDIO` leaves the blocked list; iOS gets a microphone text. Video and photo picking use the system picker, so no media-library permission is added on Android.

## 7. Notifications and push

- One notification row per recipient per message (`category = 'message'`; kinds `message`, `group_message`, `chat_mention`, `thread_reply`) with `object_type = 'conversation'` and `data.conversation_id`; pushes follow the runner's message setting, quiet hours and the chat's mute (mentions excepted).
- `push_pending` folds several messages from one chat into one push.
- The in-app notifications list and the bell leave out chat; the chat inbox shows unread counts, and reading a chat marks its notifications read.
- A push for the chat already open on screen is not shown.

## 8. Safety, moderation and privacy

- Rate limits (editable in the back office): `chat_message` 30 a minute, `chat_media` 60 a day, `chat_reaction` 120 an hour, `conversation_start` 20 a day; reports keep `report`.
- Blocking freezes the DM at once (no job). In groups, messages from someone you blocked are folded away for you.
- Reports go to the existing moderation queue; removing a message empties it for everyone ("Removed by a moderator") and keeps the evidence. Suspension needs no extra step: suspended accounts cannot use any chat RPC.
- Message text never reaches analytics, logs or pushes. Exports include the runner's own messages (text and times; media listed, not attached).

## 9. Back office

- Moderation case page shows a reported message: sender, text, the context and the media (signed links for staff with moderation).
- Switches `messaging_enabled` (renamed "Chat"), `chat_media_enabled`, `chat_voice_enabled`; limits for message length, edit window, attachments per message, video length and size, voice length; the new rate limits.
- Added 3 Dec (`20261203100000_backoffice_chat`, `docs/BACK_OFFICE.md` "Chat"): a *Chat* card on the runner page (whether chat works for them, their own choices, and counts: messages lately, media, DMs and groups, reported and removed messages, blocks) and on support conversations (status only); twelve daily metrics in Analytics → Chat; *Messages sent today* and *Messages reported today* on the default Overview; the PostHog dashboard *Chat*. The SQL editor cannot read any chat table.

## 10. Rollout (owner steps)

1. Merge into `enhancements`; deploy the backend (migrations, then functions). From that moment builds before this one have no chat.
2. Supabase dashboard → Realtime → Settings: turn off "Allow public access" (private channels only).
3. New app build (native modules and the microphone permission), to testers.
4. Remove Stream: delete `STREAM_API_KEY`/`STREAM_API_SECRET` from the function secrets and the worker, then delete the Stream app; drop Stream from the processor list.
5. Follow-up migration once no old build is left: drop `conversations.channel_id`.

## 11. Testing

- pgTAP: grants and RLS on every new table; membership, DM rule, blocks, frozen chats; switches; rate limits; edit window; delete; reactions; read-receipt privacy; thread counts; version ordering; realtime topic policies; storage policies; reports and moderation; account deletion.
- Worker (vitest): push folding and previews, media processing (JPEG, video location blanking), media deletion, account deletion step, export.
- App (jest): store merge and ordering, optimistic sends and retries, emoji validation, waveform sampling, formatting.
- On phones (owner): sending and receiving in the background and foreground, voice recording with calls and Bluetooth, video from both platforms, push taps.

## 12. Build phases

| Phase | Scope |
|---|---|
| 1 Database | Schema, RPCs, triggers, realtime and storage policies, config, moderation and lifecycle changes; pgTAP. |
| 2 Server | Jobs (push, media, deletion), Stream removal from functions, worker, scripts and env; core changes; vitest. |
| 3 App data layer | RPC client, conversation store with cache and outbox, realtime, media upload, voice. |
| 4 App screens | Inbox, chat, thread, media viewer, details and search, privacy switches, entry points; Stream SDK removed. |
| 5 Back office | Message evidence with media; settings appear from the registry. |
| 6 Wrap-up | Types regenerated, docs (DECISIONS, MANUAL_STEPS, TRACEABILITY), verify, pull request. |

## 13. Status (2 Dec 2026)

Built on `feat/in-house-chat` (database, server, app, console, docs, then fixes from a visual check of the screens) and opened as PR #13 into `enhancements` (https://github.com/BilalZaidi1/loopfield/pull/13). Every phase in section 12 is done; what is left is the review and merge, the owner's rollout (section 10, `docs/MANUAL_STEPS.md` A6) and the checks on phones (B17).

**Where it lives.** Migration `supabase/migrations/20261202120000_in_house_chat.sql`; jobs in `supabase/functions/_shared/jobs/chat.ts` and `social.ts`; core helpers `packages/core/src/media/video.ts` and `chatPushPreview` in `notifications/policy.ts`; app data layer `apps/mobile/src/chat/` (api, store, merge, realtime, media, voice, waveform, format, emoji, inbox); screens `apps/mobile/app/(app)/inbox/` (list, `[id]`, `thread/[id]`, `media`, `details/[id]`) and components `apps/mobile/src/features/chat/`; console `apps/admin/src/app/(console)/moderation/[id]/message.tsx`.

**Decided while building** (each can be changed):

- Voice notes are tap to start, then send or discard (easier with a screen reader than press and hold). At the length limit the note stops and is sent.
- Typing is reciprocal on the phone: with your typing switch off you neither send nor see "typing…". Read receipts are reciprocal on the server.
- One voice note plays at a time, and a note's player and link are only created when it is first played, so long chats stay light.
- Unsent text survives closing the app (outbox). Photos, videos and voice notes that did not finish stay in the chat as "not sent" until retried or deleted, but not across a restart.
- Search lists matching messages with their time; a reply in a thread opens the thread. Jumping to an old message in the main timeline is not built.
- The notifications list and the bell leave chat out; the Messages button carries its own count of chats with unread messages.
- Exports include the runner's own messages (text and times; media listed, not attached).

**Merged and deployed** (2 Dec): PR #13 merged into `enhancements` (`49f029c`); Deploy backend applied the migration to loopfield-dev and deployed the functions. On 3 Dec the deploy step's fix (PR #14) and the chat back office (PR #15) were merged, and Deploy backend run 47029347788 applied `20261203100000_backoffice_chat` and deleted the retired `chat` and `stream-webhook` functions; every check passed. The owner reports Realtime's public access off and Stream's keys and app removed (A6 steps 2 and 4). Build 6 finished on 2 Dec (0.1.0 (6), runtime `0b91a2c…`). On 3 Dec the server side ran end to end on loopfield-dev in a rolled-back transaction (`MANUAL_STEPS.md` B17); database signals wait for the first Realtime client, which makes `realtime.messages`' daily partitions. **Back office** (3 Dec): see section 9. **Privacy text and store labels:** `docs/PRIVACY_DISCLOSURES.md`.

**Verified here** (after merging `enhancements` with PR #12): pgTAP `21_chat.sql` (93 assertions) with the whole database suite (851 in 21 files), worker 60, core 175, app jest 279 (14 for chat), console tests and `next build`, edge `deno check` and smoke, lint, generated types and client queries, and a visual check of the screens on the web build with sample data (`docs/VERIFICATION.md`, 2 Dec). **Not verified:** the migration on `loopfield-dev`, real Realtime private channels, anything on a phone, the console's media player with real held files.

## 14. Archiving and deleting chats (3 Dec)

Asked on 3 Dec: the DM kept from the Stream days showed the other runner in Messages although it had no messages (history was not moved), and there was no way to delete or archive a chat. Migration `20261203120000_chat_list_actions.sql`, branch `feat/chat-list-actions`, PR #17.

- **Empty DMs are not listed.** A DM shows in Messages once it has a message after the runner's cleared point; opening a DM from a profile no longer adds it to the list. Groups are listed for their members as before.
- **Archive.** `conversation_prefs.archived`. Archived chats sit behind an *Archived* row at the top of Messages (with how many have new messages) and stay there when new messages arrive, until moved back. They still count in the Messages badge and still notify unless muted. Search in Messages looks through archived chats too.
- **Delete chat (DM) and Clear messages (group).** `conversation_prefs.cleared_seq`: everything up to the chat's newest message is hidden for that runner only, in the list, the chat, thread replies (a thread's first message stays as its heading) and search; the chat's notifications are marked read and it leaves the unread count. The other runner, or the rest of the group, keeps every message. A deleted DM leaves the list (and Archived) and comes back with the next message, showing only what came after. A group can only be cleared: the runner stays in the group, and leaving it is how it goes away. Quotes in new replies to old messages still show, as part of the new message.
- **On the phone.** Swipe a chat left for *Archive* and *Delete* (*Clear* in a group); press and hold it for *Mark as read*, *Archive* or *Move out of Archived*, *Mute*/*Unmute*, *Chat details*, and *Delete chat* or *Clear messages*; the same choices are actions for screen readers. Chat details has *Archive chat* and *Delete chat*/*Clear messages* too. Deleting and clearing ask first. The list changes at once and is put back if the server refuses. Deleting removes the chat's cached messages and unsent text from the phone; another phone drops them the next time the chat is opened (its header carries the cleared point), and a sync that started before the delete cannot bring them back.
- **Older builds** keep working: the server hides the messages and the empty DM, and the new keys are extra. The actions themselves need the app update.
- **Tests.** pgTAP `23_chat_list.sql` (33); jest in `chat.test.ts`: dropping messages up to a point, the list's rules (Archived, options by kind, the list after each action) and the store (memory, cache and outbox emptied, a late sync kept out, a chat deleted while closed).

## 15. Story replies, message requests and admins-only chats (3 Dec)

Part of the navigation change (project doc *navigation-plan* §4.4 and §5.4; migration `20261203160000_navigation_stories_groups`; `docs/STORIES.md`).

- **Story replies.** `story_reply(story, client_id, body)` sends the story's author a DM carrying `chat_messages.story_id`. The message shows the story as a small preview while it lasts and "Story no longer available" after; the chat list's last line says "Replied to your story: …" (or "You replied to their story: …"). Emoji in the viewer's row are sent as replies too. The push says only "Ali replied to your story" (`chatPushPreview` kind `story_reply`), never the text. Idempotent per `client_id`; rate limits `story_reply` (60 an hour), `chat_message` and, for a new chat, `conversation_start`.
- **Message requests.** When `messaging_eligibility` would refuse the DM (mutual followers by default), the reply creates the chat with `conversations.request_from` set to the replier. The author sees it under *Requests*, above *Archived*, with *Accept*, *Delete* and *Block*; replying also accepts (`chat_send` clears `request_from`), as does `chat_accept_request`. Until then the replier's composer is closed (`request_pending`) and read positions are hidden both ways: `chat_mark_read` sends no read signal and `chat_conversation` lists no reads while a request waits, so the replier isn't told whether it was seen. `chat_inbox` and `chat_conversation` say `request: incoming | outgoing`. Older builds ignore the key and simply show the chat.
- **Replies off.** When the author takes no messages (`messages_from` = nobody) and the two have no chat yet, the viewer shows that replies are off instead of a field. An existing chat follows the chat's own rules (blocks, a frozen chat, a request waiting).
- **Admins-only group chats.** `clubs.chat_policy` (`everyone`, `organizers`). With `organizers`, `chat_send` refuses non-admins (`admins_only`) and the composer says "Only admins can send messages"; members still read, react and open threads. Admins change it in Manage group (`set_club_chat_policy`), which posts no note in the chat (older builds have no text for new note kinds). Converted communities start admins-only.
- **Every group has a chat**, created with the group (converted communities got one in the migration), and big groups' pushes go out in batches: past 200 active members a `chat_fanout` job sends them 500 at a time.
- **Two fixes found on the way.** `internal.chat_object_size` returned null instead of 0 for a missing upload, so `upload_missing` never fired; it does now (the same check guards story uploads).
- **Tests.** pgTAP `25_stories.sql` (replies, requests, hidden reads, accept, delete, block) and `24_groups.sql` (admins-only chat); jest in `chat.test.ts` for Requests in the list and the story reply lines.
