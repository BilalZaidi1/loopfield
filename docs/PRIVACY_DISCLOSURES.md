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
