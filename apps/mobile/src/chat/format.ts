import type { ChatMessage, ChatPerson, InboxItem, PreviewKind, SystemEvent } from './types';

const KIND_TEXT: Record<Exclude<PreviewKind, 'text' | 'system'>, string> = {
  photo: 'Photo',
  video: 'Video',
  voice: 'Voice note',
  deleted: 'Message deleted'
};

/** One line for a chat list or a reply quote. */
export function previewText(kind: PreviewKind, body: string | null, system?: SystemEvent | null, people?: Record<string, ChatPerson>, me?: string | null): string {
  if (kind === 'system') return systemText(system ?? null, people ?? {}, me ?? null);
  if (kind === 'text') return (body ?? '').replace(/\s+/g, ' ').trim();
  return body && kind !== 'deleted' ? `${KIND_TEXT[kind]} · ${body.replace(/\s+/g, ' ').trim()}` : KIND_TEXT[kind];
}

export function systemText(e: SystemEvent | null, people: Record<string, ChatPerson>, me: string | null): string {
  if (!e) return '';
  const who = (id: string | null | undefined) => (id && id === me ? 'You' : (id && people[id]?.name) || 'A runner');
  switch (e.event) {
    case 'created':
      return `${who(e.user_id)} started the group`;
    case 'joined':
      return `${who(e.user_id)} joined`;
    case 'left':
      return `${who(e.user_id)} left`;
    case 'removed':
      return `${who(e.user_id)} is no longer in the group`;
    case 'renamed':
      return e.name ? `The group is now called ${e.name}` : 'The group was renamed';
  }
}

export function inboxLine(item: InboxItem, me: string | null): string {
  const l = item.last;
  if (!l) return item.kind === 'group' ? 'Say hello to the group' : 'No messages yet';
  if (l.hidden) return 'Message from someone you blocked';
  const text = previewText(l.kind, l.body, l.system, {}, me);
  if (l.kind === 'system') return text || 'Group update';
  if (l.story_reply) return l.sender_id === me ? `You replied to their story: ${text}` : `Replied to your story: ${text}`;
  if (l.sender_id === me) return `You: ${text}`;
  return item.kind === 'group' && l.sender_name ? `${l.sender_name}: ${text}` : text;
}

/** "6:42 PM" or "18:42", as the phone's locale writes times (no leading zero on the hour). */
export function fmtClock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** Day separators: Today, Yesterday, weekday this week, then the date. */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(now) - start(d)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString([], { weekday: 'long' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}

export function fmtVoiceTime(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function canEdit(m: ChatMessage, me: string | null, editMinutes: number, now = Date.now()): boolean {
  return Boolean(
    me && m.sender_id === me && m.kind === 'user' && !m.deleted && !m.local && editMinutes > 0 &&
      now - Date.parse(m.created_at) < editMinutes * 60_000 && !m.attachments.some((a) => a.kind === 'voice')
  );
}

/** @handles in text that match people in this chat, for highlighting and mention ids. */
export function findMentions(text: string, members: { id: string; handle: string | null }[]): string[] {
  const handles = new Map(members.filter((m) => m.handle).map((m) => [m.handle!.toLowerCase(), m.id]));
  const out = new Set<string>();
  for (const m of text.matchAll(/@([a-z0-9_]{2,30})/gi)) {
    const id = handles.get(m[1]!.toLowerCase());
    if (id) out.add(id);
  }
  return [...out];
}
