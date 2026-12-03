# Stories

Pictures that last a day, posted by hand from Home. Built with the navigation change of 3 Dec 2026 (project doc *navigation-plan*, sections 4 and 9; migration `20261203160000_navigation_stories_groups`). Decisions in `DECISIONS.md` ("Navigation, stories and groups").

## 1. What a runner sees

- **Home** starts with the stories row: *Your story* first (the plus adds one; the picture opens yours), then people you follow whose stories you may see, unseen first, then the newest. A coloured ring means unseen, grey means seen. A profile with live stories gets the same ring around its picture.
- **Making one** (`app/(app)/stories/new.tsx`): take a photo or choose one (expo-image-picker; no new native module). The photo fills a 9:16 frame; pinch and drag to place it. *Add run sticker* picks one of your runs from the last 60 days. The sticker is built like the share card: the server's trimmed route (first and last 200 m and private areas left out, `share_preview`) on a street map, distance and time, and switches for the map (*Map and numbers* or *Numbers only*), pace, cells claimed (published land only) and average heart rate. Drag and pinch the sticker (gesture handler and Reanimated on the UI thread; a quarter of it always stays on the picture). Optional caption, up to `story_caption_max` characters. Audience: *All followers* or *My list*.
- **Posting**: the phone draws photo, sticker and caption into one 1080 × 1920 JPEG with react-native-view-shot and uploads it. The server strips its metadata and checks its size (`process_story_media`, as for post photos) before anyone else sees it; the author sees *Getting it ready* until then. Stories don't wait for the publication delay.
- **Viewing** (`app/(app)/stories/[author].tsx`): full screen with a bar per story (5 seconds each); tap right or left for next or previous, hold to pause, swipe down to close, swipe left or right for the next or previous person. Someone else's story has a reply field and a row of emoji that send that emoji as a reply. Your own shows *Seen by N* (the list of viewers) and a menu with *Delete* and *Edit My list*; someone else's menu has *Mute their stories* and *Report*.
- **My list** (Settings → Privacy → Stories → My list, or from the editor): followers only. Someone who stops following stays listed but sees nothing until they follow again. People are not told when they are added or removed.

## 2. Heart rate

The run's average, read from Apple Health or Health Connect on the phone when the story is made (`heartRateSummary` over the run's time window, at least half of it covered, as on the share card). The switch appears only when the phone has heart rate for that run, and is off for each new story. The number is drawn into the picture on the phone; it is never sent anywhere as a value, never stored and never sent to analytics (`stories.has_heart_rate` and `story_posted.with_heart_rate` say only whether the picture shows one). The picture is deleted when the story ends, unless a moderation case holds it.

## 3. Who sees what (`authz.story_visible`)

- The author, while the story is live (including while it is being checked).
- Accepted followers when the audience is *All followers* (pending follow requests don't count); with *My list*, only listed people who also follow.
- Never across a block (either way), never after it ends or is deleted or removed, and never while the author is suspended or deleted.
- Muting someone (`user_mutes`), or muting only their stories (`story_mutes`), keeps them out of your row.
- Stories never appear in Discover, on public pages or in search.

Pictures live in the private bucket `story-media` (JPEG, 10 MB) at `<author>/<story>.jpg` and are read through short-lived signed links by people who may see the story; moderators can read a held picture.

## 4. Replies

`story_reply` sends the author a DM with the story attached as a small preview while it lasts ("Story no longer available" after). If the DM rule (`messages_from`, mutual followers by default) would allow the message, it is a normal one. If not, the chat is created as a **message request** (`conversations.request_from`): it is listed under *Requests* above *Archived* in Messages; the replier cannot send more until the author replies or accepts (`request_pending`), and is not told whether it was read (no read receipts while it waits). The author can *Accept*, *Delete* or *Block*. When the author takes no messages at all (`messages_from` = nobody) and there is no chat yet, replies are off. Blocks always win. Pushes carry no text: "Ali replied to your story". Rate limits: `story_reply` (60 an hour) plus the chat limits.

## 5. Data model

| Table | Holds |
|---|---|
| `public.stories` | `id`, `author_id`, `audience` (followers, list), `media_path`, `width`, `height`, `caption`, `activity_id` (the run on the sticker), `has_heart_rate`, `status` (processing, published, removed, deleted, expired), `uploaded_at`, `published_at`, `view_count`, `created_at`, `expires_at`, `held_case_id` |
| `public.story_views` | One row per viewer and story (`viewed_at`); the author's own views are not counted |
| `public.story_list_members` | My list: `(owner_id, member_id)` |
| `public.story_mutes` | Stories muted without muting the person |
| `internal.story_held_media` | Pictures kept for a moderation case |
| `public.conversations.request_from` | Who sent a message request (null for ordinary chats) |
| `public.chat_messages.story_id` | The story a reply answers |

Clients never touch these tables directly; everything goes through the functions below.

## 6. Server API

| Function | Purpose |
|---|---|
| `stories_row()` | People with stories the caller may see: counts, unseen, newest; the caller first |
| `stories_of(author)` | That author's live stories the caller may see, oldest first, whether replies are possible and why not |
| `story_prepare_upload(audience, activity_id, caption, has_heart_rate, width, height)` | Reserves a story and its upload path; checks the switches, the caption, the run and `stories_per_day` |
| `story_publish(story)` | Marks the upload done and queues the check; the story's day starts now |
| `story_view(story)` | Records a view, once per person |
| `story_viewers(story)` | The author only: who viewed |
| `story_delete(story)` | The author ends it now |
| `story_reply(story, client_id, body)` | Reply as a DM or a request; idempotent per `client_id` |
| `story_report(story, category, details)` | Report; holds the picture for the case |
| `story_list()`, `story_list_set(user, on)` | Read or change My list (followers only, at most 1,000) |
| `story_mute_set(user, muted)` | Mute or unmute someone's stories |
| `chat_accept_request(conversation)` | Accept a message request (replying also accepts) |

Every write checks the account (suspended accounts can't post or reply), the switches and the rate limits.

## 7. Jobs, retention, export and deletion

- `process_story_media` strips metadata and checks the picture, then publishes; `delete_story_media` deletes pictures nothing holds.
- `internal.expire_stories()` (pg_cron job `loopfield-stories`, every 5 minutes) ends stories past `expires_at`, removes their views and queues their pictures for deletion unless a case holds them. The `purge_expired` job runs `internal.story_purge()`.
- Story rows are purged 30 days after they end; held pictures are released 90 days after their case closes.
- Account deletion removes stories, views, list entries, mutes and pictures (held pictures stay with their case until released). The export lists the runner's own stories still kept (times, audience and captions; pictures are not attached), My list and the people whose stories they muted.

## 8. Moderation and the back office

`reports.object_type` and moderation cases accept `story`. The case page shows the picture through a short-lived signed link, the author, audience, caption, views and times; *Remove content* ends the story for everyone (the picture stays with the case) and *Restore* brings it back only while it would still be up. The queue can be filtered to stories. Settings: `stories_enabled` (also off while `photo_uploads_enabled` is off), `story_hours` (24, at most 48), `stories_per_day` (20), `story_caption_max` (200) and the `story_reply` rate limit. Analytics → Stories and groups: stories posted, views, replies and reports per day. PostHog events (allowlisted, no values): `story_posted` (with run, with heart rate, audience), `story_viewed` (own), `story_replied` (text or emoji, request), `story_reported`.

## 9. Tests

pgTAP `25_stories.sql` (visibility for followers, My list, pending follows, blocks, mutes, private accounts, suspension, expiry and deletion; uploads and limits; replies and requests; reports and holds; storage policies; purge) and `24_groups.sql`; worker `stories.test.ts` (media check, deletion keeping held and live pictures); jest `navigation-stories.test.ts` (row order, sticker layout and switches, heart rate hidden without data). On phones: camera and library, sticker gestures, heart rate on iPhone and Android (`MANUAL_STEPS.md` B20).
