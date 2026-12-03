# Privacy disclosures for chat (manual step B18)

Drafted 3 Dec 2026 for the owner and counsel. Loopfield has no published privacy policy yet (manual step B2), so this file holds the chat section to add to it, the processor change, and the answers for the two store forms (B8). It describes what the code does on `enhancements` after PR #13 (`docs/CHAT.md`); it is not legal advice, and the final wording is counsel's.

## What chat collects, and what happens to it

| What | Kept where | Who can see it | How long |
|---|---|---|---|
| Messages: text (up to 4,000 characters), replies, threads, @mentions, reactions | Our database (Supabase) | The people in that chat: both runners in a DM, the members of a group | Until the sender deletes it for everyone, the account is deleted or the group is closed |
| Earlier text of an edited message | Our database, not visible in the app | Moderators, only for a reported message | 90 days after the edit |
| Photos (location and other metadata removed), videos (location blanked), voice notes (up to 2 minutes, with a waveform) | A private file store (Supabase Storage); opened only through links that expire after a short time | The people in that chat | As the message; files of a deleted message are removed by a background job within minutes |
| Read receipts and "typing…" | Read position in our database; typing goes live to the chat and is not kept | The other people in the chat | Each has a switch in Privacy → Messages, on by default; off works both ways |
| A reported message | A copy of the message, the two messages either side and its media, kept with the moderation case | Moderators | Until 90 days after the case is closed |
| Chat counts (messages per day, media, reports, blocks) | Our database | Loopfield staff, as totals and per-runner counts; never the text, the media or whom someone writes to | As the source data |

Also true, and worth saying in the policy:

* Messages are **not end-to-end encrypted**. They are encrypted in transit; our servers can read them, which is what lets a moderator review a reported message. Staff do not read chats otherwise, and the back office cannot show a chat that was not reported.
* **Push notifications never contain message text**, only who wrote and in which chat. Live updates in the app carry no content either.
* **Online status and last seen are never collected or shown.**
* **The microphone** is used only while the runner records a voice note.
* **Analytics** (only if the runner agreed): events say that a message, photo or voice note was sent, never what, to whom, or in which chat.
* **Deleting the account** removes the runner's DMs for both people, empties the runner's messages in groups (so the rest of the conversation still reads in order), and removes their reactions and read positions. Closing a group deletes its chat.
* **Blocking** someone closes the DM at once and hides their messages in groups for the person who blocked.
* **Exports** (Settings → Account and data → Export your data) include the runner's own messages with their times; media are listed, not attached.

## Draft text for the privacy policy

> **Messages and group chats.** If you use Messages, we store what you send (text, reactions, photos, videos and voice notes) so that the people in the chat can see it. Photos have their location and other metadata removed, and video locations are blanked, before anyone else sees them. Messages are encrypted in transit but are not end-to-end encrypted, so Loopfield can access them. We do not read your chats, except a message someone reports to us: then a moderator sees that message, the two messages before and after it, and its photos, video or voice note, to decide whether it breaks our rules. We keep a reported message with its case until 90 days after the case is closed. If you edit a message, we keep its earlier text for 90 days, visible only to moderators if the message is reported.
>
> You choose who can start a direct message with you (mutual followers, your followers or nobody) and whether others see read receipts and when you are typing. We never show when you are online or when you were last seen. Notifications about messages never include their text. We use your microphone only while you record a voice note.
>
> When you delete a message for everyone, its text is removed at once and its photos, videos and voice notes within minutes. When you delete your account, your direct messages are deleted for both people, and your messages in groups are emptied. Your data export includes the messages you sent.

## Processors

* **Remove Stream (Stream.io, Inc.)**: chat no longer uses it. Its keys and app are deleted (manual step A6, done by the owner).
* **No new processor**: chat runs on Supabase (database, file storage and realtime), which already hosts the rest of Loopfield. Expo sends push notifications (no message text). PostHog receives analytics events only with consent, and error reports.

## App Store: App Privacy

Add these under **User Content**, each **collected**, **linked to the user**, **not used for tracking**, purpose **App Functionality**:

| Data type | Why |
|---|---|
| Emails or Text Messages | Chat messages: sender, recipients and contents |
| Photos or Videos | Photos and videos sent in chats (photos may already be declared for posts and profile pictures; add videos) |
| Audio Data | Voice notes |

Unchanged: Usage Data → Product Interaction (analytics, with consent) already covers the `message_action` event if it is declared for the app; if it is not, declare it there with purpose **Analytics**.

## Google Play: Data safety

| Category → data type | Collected | Shared | Processed ephemerally | Required or optional | Purposes |
|---|---|---|---|---|---|
| Messages → Other in-app messages | Yes | No | No | Optional | App functionality; Fraud prevention, security and compliance (reported messages) |
| Photos and videos → Photos | Yes | No | No | Optional | App functionality; Fraud prevention, security and compliance |
| Photos and videos → Videos | Yes | No | No | Optional | App functionality; Fraud prevention, security and compliance |
| Audio files → Voice or sound recordings | Yes | No | No | Optional | App functionality; Fraud prevention, security and compliance |

"Shared: No" because the two exceptions in Google's definition cover chat: data sent to a service provider that processes it for us (Supabase, Expo), and data a runner chooses to send to another runner. Security practices: data is encrypted in transit (yes); people can ask for their data to be deleted (yes: delete a message for everyone, or delete the account in the app).

## Before the next store submission

1. Counsel adds the chat section to the privacy policy (B2), with Stream removed from the processors.
2. Update App Privacy (App Store Connect) and Data safety (Play Console) as above when submitting a build with in-house chat (build 6 or later).
3. Check the microphone text in a build: "Record voice notes to send in chats. Recording only happens while you record a note." (`app.config.ts`).

# Stories, story replies and public groups (3 Dec 2026)

Drafted with the navigation change (`docs/STORIES.md`, `DECISIONS.md` "Navigation, stories and groups") for the same owner steps (B2 and B8; `MANUAL_STEPS.md` B20). It describes the code on `feat/navigation-stories-groups`; the final wording is counsel's.

## What stories collect, and what happens to it

| What | Kept where | Who can see it | How long |
|---|---|---|---|
| The story picture: the runner's photo with an optional run sticker and caption drawn in, re-checked by us with its metadata removed | A private file store (Supabase Storage, bucket `story-media`), opened only through links that expire after a short time | All the runner's followers, or only the people on their list, as chosen for each story; never people they blocked or who blocked them, never in Discover, on public pages or in search | Until the story ends (24 hours by default) or the runner deletes it; then the picture is deleted |
| The caption, audience, times and whether it carries a run sticker or a heart rate (yes or no, never the value) | Our database | The same people as the picture (the caption is in the picture) | The row is deleted 30 days after the story ends |
| Who viewed a story | Our database | Only the story's author | Until the story's row is deleted |
| My list (the followers chosen to see list stories) and muted stories | Our database | Only the runner | Until changed or the account is deleted |
| Average heart rate on the sticker, when the runner switches it on for that story | Read from Apple Health or Health Connect on the phone and drawn into the picture there; never stored or sent as a number | Whoever can see that story | As the picture |
| The route on the sticker | The server's shared route (first and last 200 m and private areas left out), drawn into the picture | Whoever can see that story | As the picture |
| A reported story | The picture is kept with the moderation case | Moderators | Until 90 days after the case is closed |
| Story replies | Messages in Messages (see the chat section above); a reply that the author's message settings would refuse arrives as a message request | The author and the replier | As messages |

Also true, and worth saying:

* **Stories are posted only by hand.** Nothing is posted automatically from a run.
* **Heart rate leaves the phone only inside a picture the runner chose to post**, and only when they switched it on for that story. It is never stored as a value, never shown anywhere else and never sent to analytics.
* **Posts in public groups** made since this change can be seen by anyone signed in and appear in Discover for runners in the group's city or country (from authors who appear in Discover). If the group turns private, those posts go back to members only. Posts in private groups stay members-only.
* **Analytics** (only with consent): that a story was posted (with or without a run, with or without a heart rate, for followers or a list), viewed, replied to or reported, and group posts approved or declined; never the picture, caption, viewers or reply text.
* **Deleting the account** deletes the runner's stories and their pictures, their views of others' stories, My list and story mutes. **Exports** list the runner's own stories still kept (times, audience, caption); pictures are not attached.

## Draft text for the privacy policy

> **Stories.** If you post a story, we store its picture (your photo, with any run sticker and caption drawn in) so that your followers, or only the people on your list, can see it for a day. We remove the photo's location and other metadata before anyone else sees it, and we delete the picture when the story ends. You see who viewed your story; nobody else does. People you block never see your stories. A run sticker shows your route without its first and last 200 metres and any private areas you set, and, only if you switch it on for that story, your average heart rate for that run, read from Apple Health or Health Connect on your phone. The heart rate becomes part of the picture: we never store it or use it for anything else. If someone reports a story, we keep its picture with the report until 90 days after we close it. Replies to stories are messages and follow the Messages section; a reply from someone who can't message you arrives as a request you can accept, delete or block.
>
> **Groups.** Posts in a public group can be seen by anyone signed in to Loopfield and may appear in Discover for runners nearby. Posts in a private group are seen only by its members.

## App Store: App Privacy

* **User Content → Photos or Videos** (already declared for posts and chat): add stories to the description of its use; collected, linked to the user, not used for tracking, purpose **App Functionality**.
* **Health & Fitness → Health:** answer as before if heart rate was declared for share images; if it was not, Apple's definition covers data that leaves the device, so declare it as **collected**, **linked to the user**, purpose **App Functionality**, and explain in the review notes that it is drawn into a story picture only when the user turns it on for that story.
* **Usage Data → Product Interaction:** already covers the new events if declared.

## Google Play: Data safety and Health apps

| Category → data type | Collected | Shared | Ephemeral | Required or optional | Purposes |
|---|---|---|---|---|---|
| Photos and videos → Photos | Yes (already) | No | No | Optional | App functionality; Fraud prevention, security and compliance (reported stories) |
| Health and fitness → Health info | Yes, if the heart rate in a story picture counts as collection (counsel to confirm) | No | No | Optional | App functionality |

Health Connect: the app already declares its read permissions; the **Health apps declaration** in the Play Console should say that heart rate may be shown, at the user's choice, inside a story picture they post, and is otherwise never transferred off the device.

## Before the next store submission

1. Counsel adds the stories and groups sections to the privacy policy (B2).
2. Update App Privacy and Data safety as above, and the Play Console's Health apps declaration, when submitting the build with stories.
3. Check the camera and photo texts in that build (`app.config.ts`): "Take a photo to add to a post, a story or a chat." and "Choose photos and videos to add to a post, a story or a chat. Location metadata is removed before anyone else sees them."
