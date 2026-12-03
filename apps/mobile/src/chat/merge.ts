import type { ChatMessage, ChatPerson } from './types';

/**
 * Pure merging rules for one conversation's messages (tested in __tests__/chat-merge.test.ts).
 *
 * The server hands out a version with every change; a newer version always wins. Messages that are
 * still on their way (local, keyed `local:<client id>`) are replaced by the server's copy as soon as it
 * arrives with the same client id, so a message never shows twice.
 */
export interface MessageState {
  /** Server messages by id, and local ones by `local:<client id>`. */
  byId: Record<string, ChatMessage>;
  people: Record<string, ChatPerson>;
  /** Everything after this version is unknown to the phone; sync asks for it. */
  cursor: number;
  /** Lowest sequence loaded in the main timeline; older history is paged in on demand. */
  oldestSeq: number | null;
  hasOlder: boolean;
}

export const EMPTY_STATE: MessageState = { byId: {}, people: {}, cursor: 0, oldestSeq: null, hasOlder: true };

export const localKey = (clientId: string) => `local:${clientId}`;

/** Adds or updates server messages. `range` widens the loaded timeline (pages); sync never does. */
export function mergeMessages(
  state: MessageState,
  incoming: ChatMessage[],
  people: Record<string, ChatPerson> = {},
  opts: { range?: boolean } = {}
): MessageState {
  if (!incoming.length && !Object.keys(people).length) return state;
  const byId = { ...state.byId };
  let oldest = state.oldestSeq;
  for (const m of incoming) {
    if (m.client_id) delete byId[localKey(m.client_id)];
    const have = byId[m.id];
    if (have && have.v > m.v) continue;
    const isTimeline = m.thread_root_id === null;
    // Sync can return changes to messages older than what is loaded; keep them only if already shown
    // (or if they belong to a thread, which a thread screen reads by root).
    if (!opts.range && !have && isTimeline && oldest !== null && m.seq < oldest) continue;
    byId[m.id] = m;
    if (opts.range && isTimeline) oldest = oldest === null ? m.seq : Math.min(oldest, m.seq);
  }
  return { ...state, byId, people: { ...state.people, ...people }, oldestSeq: oldest };
}

/** Main timeline, oldest first: server messages by sequence, then messages still sending. */
export function timeline(state: MessageState): ChatMessage[] {
  return sortMessages(Object.values(state.byId).filter((m) => m.thread_root_id === null));
}

/** A thread's replies, oldest first (the root is read separately). */
export function threadReplies(state: MessageState, rootId: string): ChatMessage[] {
  return sortMessages(Object.values(state.byId).filter((m) => m.thread_root_id === rootId));
}

export function sortMessages(list: ChatMessage[]): ChatMessage[] {
  return [...list].sort((a, b) => {
    const al = a.local ? 1 : 0;
    const bl = b.local ? 1 : 0;
    if (al !== bl) return al - bl;
    if (al) return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0;
    return a.seq - b.seq;
  });
}

/** The newest sequence in the main timeline written by someone else (what reading marks up to). */
export function lastSeqFromOthers(state: MessageState, me: string | null): number {
  let max = 0;
  for (const m of Object.values(state.byId)) if (!m.local && m.seq > max && (m.sender_id !== me || m.kind === 'system')) max = m.seq;
  return max;
}

/** The newest sequence seen at all (own messages included). */
export function lastSeq(state: MessageState): number {
  let max = 0;
  for (const m of Object.values(state.byId)) if (!m.local && m.seq > max) max = m.seq;
  return max;
}

/**
 * The runner deleted or cleared the chat up to `seq` (on this phone or another): everything up to it
 * goes, timeline and thread replies alike, and once the loaded timeline reaches that point there is
 * nothing older to page in. Messages still on their way stay, unless `pending` (deleting a chat drops
 * those too). Returns the same state when nothing changes.
 */
export function dropThrough(state: MessageState, seq: number, opts: { pending?: boolean } = {}): MessageState {
  if (seq <= 0 && !opts.pending) return state;
  const byId: Record<string, ChatMessage> = {};
  let removed = false;
  for (const [k, m] of Object.entries(state.byId)) {
    if (m.local ? opts.pending : m.seq <= seq) removed = true;
    else byId[k] = m;
  }
  const reached = state.oldestSeq !== null && state.oldestSeq <= seq;
  if (!removed && !(reached && state.hasOlder)) return state;
  if (!reached) return { ...state, byId };
  let oldest: number | null = null;
  for (const m of Object.values(byId)) if (!m.local && m.thread_root_id === null && (oldest === null || m.seq < oldest)) oldest = m.seq;
  return { ...state, byId, oldestSeq: oldest, hasOlder: false };
}

/** Optimistic local message, shown at once while the server works. */
export function localMessage(p: {
  clientId: string;
  conversationId: string;
  senderId: string;
  body: string | null;
  replyTo?: ChatMessage | null;
  threadRoot?: string | null;
  mentions?: string[];
  attachments?: ChatMessage['attachments'];
  now?: Date;
}): ChatMessage {
  return {
    id: localKey(p.clientId),
    seq: Number.MAX_SAFE_INTEGER,
    v: 0,
    conversation_id: p.conversationId,
    sender_id: p.senderId,
    client_id: p.clientId,
    kind: 'user',
    system: null,
    body: p.body,
    created_at: (p.now ?? new Date()).toISOString(),
    edited_at: null,
    deleted: false,
    deleted_by: null,
    hidden: false,
    reply_to: p.replyTo
      ? { id: p.replyTo.id, sender_id: p.replyTo.sender_id, deleted: p.replyTo.deleted, kind: previewKindOf(p.replyTo), body: p.replyTo.body?.slice(0, 160) ?? null }
      : null,
    thread_root_id: p.threadRoot ?? null,
    reply_count: 0,
    last_reply_at: null,
    mentions: p.mentions ?? [],
    attachments: p.attachments ?? [],
    reactions: [],
    local: { state: 'sending' }
  };
}

export function previewKindOf(m: Pick<ChatMessage, 'kind' | 'deleted' | 'attachments'>): 'text' | 'photo' | 'video' | 'voice' | 'system' | 'deleted' {
  if (m.kind === 'system') return 'system';
  if (m.deleted) return 'deleted';
  if (m.attachments.some((a) => a.kind === 'voice')) return 'voice';
  if (m.attachments.some((a) => a.kind === 'video')) return 'video';
  if (m.attachments.length) return 'photo';
  return 'text';
}

/** Applies the reaction toggle locally (one reaction per person, choosing the same one again clears it). */
export function withReaction(m: ChatMessage, emoji: string | null): ChatMessage {
  const mine = m.reactions.find((r) => r.mine);
  let reactions = m.reactions.map((r) => (r.mine ? { ...r, count: r.count - 1, mine: false } : r)).filter((r) => r.count > 0);
  const next = emoji && mine?.emoji !== emoji ? emoji : null;
  if (next) {
    const at = reactions.findIndex((r) => r.emoji === next);
    reactions = at >= 0 ? reactions.map((r, i) => (i === at ? { ...r, count: r.count + 1, mine: true } : r)) : [...reactions, { emoji: next, count: 1, mine: true }];
  }
  return { ...m, reactions };
}

/** Group consecutive messages from one sender within a few minutes (bubbles join, the name shows once). */
export function sameRun(a: ChatMessage | undefined, b: ChatMessage | undefined, gapMs = 4 * 60_000): boolean {
  if (!a || !b || a.kind !== 'user' || b.kind !== 'user' || a.sender_id !== b.sender_id) return false;
  return Math.abs(Date.parse(b.created_at) - Date.parse(a.created_at)) < gapMs && dayKey(a.created_at) === dayKey(b.created_at);
}

export function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}
