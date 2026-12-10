import { count } from '@/lib/format';
import type { ChatActivity, ChatStatus } from '@/lib/types';

/**
 * The in-house chat as the console shows it (docs/BACK_OFFICE.md, Chat): the switches for everyone, a runner's
 * own choices and counts. Message text and media reach staff only as reported evidence on a moderation case.
 */

/** The PostHog dashboard for chat (docs/BACK_OFFICE.md, Chat). Opening it needs a PostHog login. */
export const CHAT_DASHBOARD_URL: string | null = 'https://eu.posthog.com/project/333912/dashboard/1173863';

/** The app's own words for "Who can message you" (Privacy → Messages), said about the runner. */
export const MESSAGES_FROM_LABEL: Record<ChatStatus['messages_from'], string> = {
  mutual: 'Mutual followers',
  followers: 'Their followers',
  nobody: 'Nobody'
};

export interface ChatLines {
  /** Whether chat works for this runner right now. */
  chat: string;
  works: boolean;
  from: string;
  receipts: string;
  typing: string;
  /** What App control has switched off for everyone, if anything. */
  note: string | null;
}

/** A runner's chat in plain words, from the switches, their account state and their own choices. */
export function chatLines(s: ChatStatus | undefined, runnerStatus?: string): ChatLines {
  if (!s) return { chat: 'Not available', works: false, from: 'Not available', receipts: 'Not available', typing: 'Not available', note: null };
  const account = runnerStatus ?? 'active';
  const chat = !s.enabled ? 'Paused for everyone'
    : account === 'suspended' ? 'Not while suspended'
    : account !== 'active' ? 'Closed with the account'
    : 'Works';
  const off = [!s.media_enabled && 'photos and videos', !s.voice_enabled && 'voice notes'].filter((x): x is string => Boolean(x));
  const note = !s.enabled
    ? 'Chat is switched off in App control: nobody can open a chat or send a message until it is back on.'
    : off.length ? `Switched off in App control for everyone: ${off.join(' and ')}.` : null;
  return {
    chat,
    works: s.enabled && account === 'active',
    from: MESSAGES_FROM_LABEL[s.messages_from] ?? s.messages_from,
    receipts: s.read_receipts ? 'On' : 'Off, both ways',
    typing: s.typing ? 'Shown' : 'Off, both ways',
    note
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

/** The runner page's counts, each with whether it deserves a second look. */
export function activityLines(a: ChatActivity): { label: string; value: string; flag: boolean }[] {
  return [
    { label: 'Chats', value: `${plural(a.dms, 'DM')} · ${plural(a.groups, 'group')}`, flag: false },
    { label: 'Messages sent', value: `${count(a.messages_24h)} in 24 hours · ${count(a.messages_7d)} in 7 days`, flag: false },
    { label: 'Media sent', value: `${count(a.media_30d)} in 30 days`, flag: false },
    { label: 'Reported messages', value: a.messages_removed ? `${count(a.messages_reported)} · ${count(a.messages_removed)} removed` : count(a.messages_reported), flag: a.messages_reported > 0 },
    { label: 'Blocked by', value: plural(a.blocked_by, 'runner'), flag: a.blocked_by > 0 }
  ];
}
