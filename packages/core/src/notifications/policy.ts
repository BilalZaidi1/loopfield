/**
 * Notification delivery policy (FR25, FR45): categories, quiet hours across time zones,
 * daily digests and safe push previews (no message text, health readings or private route details).
 */

export type NotificationCategory = 'social' | 'message' | 'club' | 'competitive' | 'system';

export interface NotificationPrefs {
  social: boolean;
  messages: boolean;
  clubs: boolean;
  competitiveDigest: boolean;
  territoryLoss: boolean;
  marketing: boolean;
  /** Your own runs: land results once published, badges and points refunds. */
  runResults: boolean;
  /** Runs your friends (mutual follows) share with you. Off by default. */
  friendRuns: boolean;
  /** Events and challenges you joined: reminders, starts, cancellations and results. */
  events: boolean;
  quietStart: string | null; // "22:00"
  quietEnd: string | null; // "07:00"
  timezone: string; // IANA
}

export const DEFAULT_PREFS: NotificationPrefs = {
  social: true,
  messages: true,
  clubs: true,
  competitiveDigest: true,
  territoryLoss: true,
  marketing: false,
  runResults: true,
  friendRuns: false,
  events: true,
  quietStart: '22:00',
  quietEnd: '07:00',
  timezone: 'UTC'
};

/**
 * Land changes caused by other runners appear in the in-app list one by one, but they are never pushed
 * one by one: the push is the daily digest (PRD: at most one aggregated territory update per day, no
 * live invasion alerts).
 */
export const IN_APP_ONLY_KINDS = new Set(['territory_lost', 'territory_contested']);

const EVENT_KINDS = new Set(['event_starting', 'event_finished', 'event_cancelled', 'club_challenge', 'season_finished']);
const PROGRESS_KINDS = new Set(['territory_captured', 'badge_earned', 'points_refunded']);

/** Whether a notification is also sent as a push (every notification appears in the in-app list). */
export function pushAllowed(prefs: NotificationPrefs, category: NotificationCategory, kind: string): boolean {
  if (IN_APP_ONLY_KINDS.has(kind)) return false;
  if (kind === 'friend_run') return prefs.social && prefs.friendRuns;
  if (EVENT_KINDS.has(kind)) return prefs.events;
  if (PROGRESS_KINDS.has(kind)) return prefs.runResults;
  if (kind === 'territory_digest' || kind === 'title_digest') return prefs.competitiveDigest;
  return categoryEnabled(prefs, category, kind);
}

/** Email categories: account and security email is always sent; everything else follows the runner's choice. */
export type EmailCategory = 'account' | 'runs' | 'territory' | 'clubs' | 'events';
export type EmailTemplate =
  | 'welcome'
  | 'run_summary'
  | 'territory_daily'
  | 'club_invite'
  | 'club_approved'
  | 'club_ownership'
  | 'club_closed'
  | 'event_registered'
  | 'event_reminder'
  | 'event_results'
  | 'season_results';

export const EMAIL_CATEGORY: Record<EmailTemplate, EmailCategory> = {
  welcome: 'account',
  run_summary: 'runs',
  territory_daily: 'territory',
  club_invite: 'clubs',
  club_approved: 'clubs',
  club_ownership: 'clubs',
  club_closed: 'clubs',
  event_registered: 'events',
  event_reminder: 'events',
  event_results: 'events',
  season_results: 'events'
};

export interface EmailPrefs {
  runs: boolean;
  territory: boolean;
  clubs: boolean;
  events: boolean;
}

/** Proposed defaults: one-off and requested emails on; frequent ones (every run, daily land) off. */
export const DEFAULT_EMAIL_PREFS: EmailPrefs = { runs: false, territory: false, clubs: true, events: true };

export function emailAllowed(prefs: EmailPrefs, template: EmailTemplate): boolean {
  const category = EMAIL_CATEGORY[template];
  return category === 'account' ? true : prefs[category];
}

export function categoryEnabled(prefs: NotificationPrefs, category: NotificationCategory, kind?: string): boolean {
  switch (category) {
    case 'social':
      return prefs.social;
    case 'message':
      return prefs.messages;
    case 'club':
      return prefs.clubs;
    case 'competitive':
      return prefs.competitiveDigest && (kind !== 'territory_lost' || prefs.territoryLoss);
    case 'system':
      return true;
  }
}

/** Minutes since local midnight in an IANA zone. */
export function localMinutes(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return h * 60 + m;
}

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

export function inQuietHours(prefs: NotificationPrefs, now: Date): boolean {
  if (!prefs.quietStart || !prefs.quietEnd) return false;
  const start = toMinutes(prefs.quietStart);
  const end = toMinutes(prefs.quietEnd);
  if (start === end) return false;
  const local = localMinutes(now, prefs.timezone);
  return start < end ? local >= start && local < end : local >= start || local < end;
}

/** Push text never includes message bodies, health values, exact times or route details. */
export interface ChatPushData {
  /** Messages in this unread burst (one notification row per chat while unread). */
  count?: number | null;
  media?: 'photo' | 'video' | 'voice' | null;
  /** The group's name for group chats. */
  group?: string | null;
}

/**
 * Chat pushes say who and what kind of message, never its text (FR45). Several unread messages from one
 * chat fold into one line; mentions and thread replies say so.
 */
export function chatPushPreview(kind: string, actorName: string | null, data: ChatPushData = {}): { title: string; body: string } {
  const who = actorName ?? 'Someone';
  const count = Math.max(1, Math.floor(Number(data.count) || 1));
  const group = data.group ? (data.group.length > 40 ? `${data.group.slice(0, 39)}…` : data.group) : null;
  const what = data.media === 'photo' ? 'a photo' : data.media === 'video' ? 'a video' : data.media === 'voice' ? 'a voice note' : 'a message';
  switch (kind) {
    case 'chat_mention':
      return { title: group ?? 'Mention', body: `${who} mentioned you` };
    case 'thread_reply':
      return { title: group ?? 'New reply', body: `${who} replied in a thread` };
    case 'story_reply':
      // A reply to your story is a message too: never its text, even when it is only an emoji.
      return count > 1 ? { title: 'New messages', body: `${who} sent you ${count} messages` } : { title: 'Story reply', body: `${who} replied to your story` };
    case 'group_message':
      return count > 1 ? { title: group ?? 'Group chat', body: `${count} new messages` } : { title: group ?? 'Group chat', body: `${who} sent ${what}` };
    default:
      return count > 1 ? { title: 'New messages', body: `${who} sent you ${count} messages` } : { title: 'New message', body: `${who} sent you ${what}` };
  }
}

export function safePushPreview(kind: string, actorName: string | null): { title: string; body: string } {
  const who = actorName ?? 'Someone';
  switch (kind) {
    case 'message':
      return { title: 'New message', body: `${who} sent you a message` };
    case 'follow_request':
      return { title: 'Follow request', body: `${who} asked to follow you` };
    case 'follow_accepted':
      return { title: 'New follower', body: `${who} accepted your request` };
    case 'comment':
      return { title: 'New comment', body: `${who} commented on your post` };
    case 'mention':
      return { title: 'Mention', body: `${who} mentioned you` };
    case 'reaction':
      return { title: 'Cheer', body: `${who} cheered your post` };
    case 'new_follower':
      return { title: 'New follower', body: `${who} started following you` };
    case 'friend_run':
      return { title: 'New run', body: `${who} shared a run` };
    case 'club_invite':
      return { title: 'Invitation', body: 'You were invited to a group' };
    case 'club_request_approved':
      return { title: 'Request approved', body: 'You are in. Your request to join was approved' };
    case 'club_join_request':
      return { title: 'Join request', body: 'Someone asked to join a group you manage' };
    case 'club_member_joined':
      return { title: 'New member', body: `${who} joined a group you manage` };
    case 'club_announcement':
      return { title: 'Announcement', body: 'A group you belong to posted an announcement' };
    case 'club_ownership_offer':
      return { title: 'Ownership offer', body: 'You were asked to take over a group' };
    case 'club_ownership_received':
      return { title: 'You are the owner now', body: 'You took over a group' };
    case 'club_ownership_accepted':
      return { title: 'Ownership accepted', body: 'The member you chose is now the owner' };
    case 'club_ownership_declined':
      return { title: 'Ownership declined', body: 'The member you chose said no. You are still the owner' };
    case 'club_deleted':
      return { title: 'Closed', body: 'A group you belonged to was deleted' };
    case 'club_post_pending':
      return { title: 'Waiting for approval', body: 'New posts are waiting for your approval in a group you manage' };
    case 'club_post_declined':
      return { title: 'Post not approved', body: 'The admins of a group did not approve your post. Open to see why' };
    case 'territory_captured':
      return { title: 'Your land is on the map', body: 'Your run is scored. Open to see the land you captured.' };
    case 'territory_lost':
      return { title: 'Land changed hands', body: 'Another runner took some of your cells.' };
    case 'territory_contested':
      return { title: 'Your land is contested', body: 'Several runners have taken cells from your land this week.' };
    case 'season_finished':
      return { title: 'Season results', body: 'A season race you took part in has ended. See where you placed.' };
    case 'support_reply':
      return { title: 'Support replied', body: 'Loopfield support answered your message.' };
    case 'route_decided':
      return { title: 'Route review', body: 'A decision on your route proposal is ready.' };
    case 'moderation_decision':
      return { title: 'Moderation decision', body: 'A decision about your content is ready.' };
    case 'territory_digest':
      return { title: 'Daily territory update', body: 'Your land changed today. Open to see the details.' };
    case 'title_digest':
      return { title: 'Route title update', body: 'A route title you hold or chased changed.' };
    case 'badge_earned':
      return { title: 'Badge earned', body: 'You completed a challenge. Open to see your new badge.' };
    case 'points_refunded':
      return { title: 'Points refunded', body: 'A run that took your ground was ruled invalid, so your points are back.' };
    case 'appeal_decided':
      return { title: 'Review complete', body: 'A decision on your request is ready.' };
    case 'export_ready':
      return { title: 'Export ready', body: 'Your data export is ready to download.' };
    case 'event_starting':
      return { title: 'Event starts soon', body: 'An event you joined starts within a day.' };
    case 'event_finished':
      return { title: 'Event results', body: 'An event you took part in has finished. See where you placed.' };
    case 'event_cancelled':
      return { title: 'Event cancelled', body: 'An event you joined was cancelled.' };
    case 'gear_reminder':
      // Never the shoes' name: a lock screen shows it to anyone.
      return { title: 'Shoe reminder', body: 'A pair of your shoes is nearly at, or past, its reminder distance. Open to see how far.' };
    case 'live_links_ended':
      // Support ended the runner's live sharing (a safety action). Never who asked, or where the runner was.
      return { title: 'Live sharing ended', body: 'Loopfield support ended your live links. Open to see your sharing settings.' };
    case 'club_challenge':
      return { title: 'New group challenge', body: `${who} set a challenge for your group` };
    default:
      return { title: 'Loopfield', body: 'You have a new update' };
  }
}
