/**
 * In-house chat on the phone: merging rules, formatting, voice note helpers and the conversation store
 * (optimistic sending, the offline outbox, sync on signals, typing, reactions and the cache).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ChatMessage, ChatPage, InboxItem } from '@/chat/types';
import { ApiError } from '@/lib/api';
import { canEdit, dayLabel, findMentions, fmtVoiceTime, inboxLine, previewText } from '@/chat/format';
import { isReaction } from '@/chat/emoji';
import { dropThrough, EMPTY_STATE, lastSeqFromOthers, localMessage, mergeMessages, sameRun, threadReplies, timeline, withReaction } from '@/chat/merge';
import { applyListAction, chatOptions, matchesChat, splitInbox, swipeActions } from '@/chat/list';
import { downsample, meterToLevel } from '@/chat/waveform';
import { ConversationStore, dropConversationThrough } from '@/chat/store';

jest.mock('@/lib/supabase', () => ({ supabase: jest.fn() }));
jest.mock('@/lib/log', () => ({ log: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));
jest.mock('@/lib/query', () => ({ queryClient: { invalidateQueries: jest.fn(async () => {}) } }));
let mockUuid = 0;
jest.mock('expo-crypto', () => ({ randomUUID: () => `client-${++mockUuid}` }));
jest.mock('@/chat/media', () => ({ uploadMedia: jest.fn(async () => 'att-1'), uploadVoice: jest.fn(async () => 'att-v') }));
const mockSignals: { onSignal?: (s: unknown) => void; onConnected?: () => void; typing: [string, boolean][]; closed: number } = { typing: [], closed: 0 };
jest.mock('@/chat/realtime', () => ({
  openConversationChannel: (_id: string, onSignal: (s: unknown) => void, onConnected: () => void) => {
    mockSignals.onSignal = onSignal;
    mockSignals.onConnected = onConnected;
    return { sendTyping: (u: string, t: boolean) => mockSignals.typing.push([u, t]), close: () => mockSignals.closed++ };
  }
}));
const mockApi = {
  messages: jest.fn(),
  sync: jest.fn(),
  send: jest.fn(),
  edit: jest.fn(),
  remove: jest.fn(),
  react: jest.fn(),
  markRead: jest.fn(async () => 0),
  thread: jest.fn()
};
// Read lazily: the factory runs while the imports below load, before this file's constants are set.
jest.mock('@/chat/api', () => ({
  get chatApi() {
    return mockApi;
  }
}));


const ME = 'me';
const OTHER = 'ana';

function msg(seq: number, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: `m${seq}`,
    seq,
    v: seq,
    conversation_id: 'c1',
    sender_id: OTHER,
    client_id: null,
    kind: 'user',
    system: null,
    body: `hello ${seq}`,
    created_at: new Date(Date.UTC(2026, 11, 2, 9, 0, seq)).toISOString(),
    edited_at: null,
    deleted: false,
    deleted_by: null,
    hidden: false,
    reply_to: null,
    thread_root_id: null,
    reply_count: 0,
    last_reply_at: null,
    mentions: [],
    attachments: [],
    reactions: [],
    ...extra
  };
}

const page = (messages: ChatMessage[], extra: Partial<ChatPage> = {}): ChatPage => ({ messages, people: { [OTHER]: { name: 'Ana Ruiz', handle: 'ana', avatar_path: null, active: true } }, ...extra });
const flush = () => new Promise<void>((r) => setImmediate(() => r()));

describe('merging messages', () => {
  it('replaces a message on its way with the server copy, and a newer version always wins', () => {
    let s = mergeMessages(EMPTY_STATE, [msg(1), msg(2)], {}, { range: true });
    const local = localMessage({ clientId: 'k1', conversationId: 'c1', senderId: ME, body: 'on my way' });
    s = { ...s, byId: { ...s.byId, [local.id]: local } };
    expect(timeline(s).map((m) => m.id)).toEqual(['m1', 'm2', 'local:k1']);
    s = mergeMessages(s, [msg(3, { sender_id: ME, client_id: 'k1', body: 'on my way' })]);
    expect(timeline(s).map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
    s = mergeMessages(s, [msg(2, { v: 9, body: 'edited' })]);
    s = mergeMessages(s, [msg(2, { v: 5, body: 'stale' })]);
    expect(s.byId.m2!.body).toBe('edited');
  });

  it('sync keeps thread replies but not older history the phone never loaded', () => {
    let s = mergeMessages(EMPTY_STATE, [msg(10), msg(11)], {}, { range: true });
    expect(s.oldestSeq).toBe(10);
    s = mergeMessages(s, [msg(4, { v: 40 }), msg(12, { thread_root_id: 'm4', v: 41 })]);
    expect(s.byId.m4).toBeUndefined();
    expect(threadReplies(s, 'm4').map((m) => m.id)).toEqual(['m12']);
    // Paging older history widens the timeline.
    s = mergeMessages(s, [msg(4, { v: 40 })], {}, { range: true });
    expect(s.oldestSeq).toBe(4);
    expect(timeline(s).map((m) => m.seq)).toEqual([4, 10, 11]);
  });

  it('reactions: one per person, choosing the same again clears it', () => {
    const m = msg(1, { reactions: [{ emoji: '👍', count: 2, mine: false }] });
    const a = withReaction(m, '👍');
    expect(a.reactions).toEqual([{ emoji: '👍', count: 3, mine: true }]);
    const b = withReaction(a, '🔥');
    expect(b.reactions).toEqual([{ emoji: '👍', count: 2, mine: false }, { emoji: '🔥', count: 1, mine: true }]);
    expect(withReaction(b, '🔥').reactions).toEqual([{ emoji: '👍', count: 2, mine: false }]);
  });

  it('deleting or clearing drops everything up to that point, threads too, and nothing older is paged in', () => {
    let s = mergeMessages(EMPTY_STATE, [msg(1), msg(2), msg(3, { thread_root_id: 'm1' }), msg(4)], {}, { range: true });
    s = { ...s, hasOlder: true };
    const local = localMessage({ clientId: 'k1', conversationId: 'c1', senderId: ME, body: 'still sending' });
    s = { ...s, byId: { ...s.byId, [local.id]: local } };
    const kept = dropThrough(s, 3);
    expect(timeline(kept).map((m) => m.id)).toEqual(['m4', 'local:k1']);
    expect(threadReplies(kept, 'm1')).toEqual([]);
    expect(kept.oldestSeq).toBe(4);
    expect(kept.hasOlder).toBe(false);
    expect(timeline(dropThrough(s, 4, { pending: true }))).toEqual([]);
    expect(dropThrough(s, 4, { pending: true }).oldestSeq).toBeNull();
    // Nothing to drop: the same state comes back, so nothing re-renders or rewrites the cache.
    const later = mergeMessages(EMPTY_STATE, [msg(10), msg(11)], {}, { range: true });
    expect(dropThrough({ ...later, hasOlder: false }, 4)).toEqual({ ...later, hasOlder: false });
    const same = { ...later, hasOlder: false };
    expect(dropThrough(same, 4)).toBe(same);
    // Not loaded that far back yet: only what is loaded goes, and older pages can still be asked for.
    const partial = mergeMessages({ ...later, hasOlder: true }, [msg(3, { thread_root_id: 'm1' })]);
    const dropped = dropThrough(partial, 4);
    expect(dropped.hasOlder).toBe(true);
    expect(dropped.oldestSeq).toBe(10);
    expect(threadReplies(dropped, 'm1')).toEqual([]);
  });

  it('reads up to the newest message from others, groups runs from one sender', () => {
    const s = mergeMessages(EMPTY_STATE, [msg(1), msg(2, { sender_id: ME }), msg(3, { kind: 'system', sender_id: null })], {}, { range: true });
    expect(lastSeqFromOthers(s, ME)).toBe(3);
    expect(sameRun(msg(1), msg(2))).toBe(true);
    expect(sameRun(msg(1), msg(2, { sender_id: ME }))).toBe(false);
    expect(sameRun(msg(1), msg(2, { created_at: new Date(Date.UTC(2026, 11, 2, 9, 30)).toISOString() }))).toBe(false);
  });
});

describe('chat text', () => {
  const item = (last: Partial<NonNullable<InboxItem['last']>> | null, kind: 'dm' | 'group' = 'dm'): InboxItem => ({
    id: 'c1',
    kind,
    other: kind === 'dm' ? { id: OTHER, name: 'Ana', handle: 'ana', avatar_path: null, active: true } : null,
    group: kind === 'group' ? { id: 'g1', name: 'Harbour 10k', avatar_path: null, tone: null, status: 'active' } : null,
    last: last ? { seq: 1, sender_id: OTHER, sender_name: 'Ana', kind: 'text', body: 'Run at 7?', hidden: false, system: null, created_at: '2026-12-02T09:00:00Z', ...last } : null,
    unread: 0,
    mentioned: false,
    muted: false,
    closed: false,
    last_at: '2026-12-02T09:00:00Z'
  });

  it('chat list lines name who wrote last, never content from someone blocked', () => {
    expect(inboxLine(item({}), ME)).toBe('Run at 7?');
    expect(inboxLine(item({ sender_id: ME }), ME)).toBe('You: Run at 7?');
    expect(inboxLine(item({}, 'group'), ME)).toBe('Ana: Run at 7?');
    expect(inboxLine(item({ kind: 'voice', body: null }), ME)).toBe('Voice note');
    expect(inboxLine(item({ kind: 'photo', body: 'Finish line' }), ME)).toBe('Photo · Finish line');
    expect(inboxLine(item({ hidden: true }), ME)).toBe('Message from someone you blocked');
    expect(inboxLine(item({ kind: 'system', body: null, system: { event: 'joined', user_id: ME } }, 'group'), ME)).toBe('You joined');
    expect(inboxLine(item(null, 'group'), ME)).toBe('Say hello to the group');
  });

  it('message requests wait under Requests; story replies say so in the list', () => {
    const incoming = { ...item({ story_reply: true, body: '🔥' }), id: 'r1', request: 'incoming' as const, unread: 1 };
    const outgoing = { ...item({ story_reply: true, sender_id: ME, body: 'Nice loop' }), id: 'r2', request: 'outgoing' as const };
    const archivedRequest = { ...item({}), id: 'r3', request: 'incoming' as const, archived: true };
    const { main, requests, requestsUnread, archived } = splitInbox([incoming, outgoing, archivedRequest]);
    // A request you sent stays in your list; one waiting for you sits under Requests even if archived.
    expect(main.map((c) => c.id)).toEqual(['r2']);
    expect(requests.map((c) => c.id)).toEqual(['r1', 'r3']);
    expect(requestsUnread).toBe(1);
    expect(archived).toEqual([]);
    expect(inboxLine(incoming, ME)).toBe('Replied to your story: 🔥');
    expect(inboxLine(outgoing, ME)).toBe('You replied to their story: Nice loop');
  });

  it('the chat list: Archived apart, options by kind, and the list right after an action', () => {
    const dm = { ...item({}), unread: 2, mentioned: true };
    const archivedDm = { ...item({}), id: 'c2', archived: true, unread: 1 };
    const group = { ...item({}, 'group'), id: 'c3', muted: true };
    const emptyGroup = { ...item(null, 'group'), id: 'c4', archived: true };
    const { main, archived, archivedUnread } = splitInbox([dm, archivedDm, group, emptyGroup]);
    expect(main.map((c) => c.id)).toEqual(['c1', 'c3']);
    expect(archived.map((c) => c.id)).toEqual(['c2', 'c4']);
    expect(archivedUnread).toBe(1);

    expect(chatOptions(dm)).toEqual(['read', 'archive', 'mute', 'details', 'delete']);
    expect(chatOptions(group)).toEqual(['archive', 'unmute', 'details', 'clear']);
    expect(chatOptions(emptyGroup)).toEqual(['unarchive', 'mute', 'details']);
    expect(swipeActions(dm)).toEqual(['archive', 'delete']);
    expect(swipeActions(group)).toEqual(['archive', 'clear']);
    expect(swipeActions(emptyGroup)).toEqual(['unarchive']);

    const list = [dm, archivedDm, group];
    expect(applyListAction(list, 'c1', 'delete').map((c) => c.id)).toEqual(['c2', 'c3']);
    expect(applyListAction(list, 'c1', 'archive')[0]!.archived).toBe(true);
    expect(applyListAction(list, 'c2', 'unarchive')[1]!.archived).toBe(false);
    expect(applyListAction(list, 'c3', 'clear')[2]).toMatchObject({ last: null, unread: 0, mentioned: false });
    expect(applyListAction(list, 'c1', 'read')[0]).toMatchObject({ unread: 0, mentioned: false, last: dm.last });
    expect(applyListAction(list, 'c3', 'unmute')[2]!.muted).toBe(false);
    expect(applyListAction(list, 'c1', 'mute')[1]).toBe(archivedDm);

    expect(matchesChat(dm, ' ANA ')).toBe(true);
    expect(matchesChat(group, 'harbour')).toBe(true);
    expect(matchesChat(group, 'ana')).toBe(false);
  });

  it('previews, times, edits and mentions', () => {
    expect(previewText('deleted', 'secret')).toBe('Message deleted');
    expect(fmtVoiceTime(61_400)).toBe('1:01');
    const now = new Date(2026, 11, 2, 12);
    expect(dayLabel(new Date(2026, 11, 2, 8).toISOString(), now)).toBe('Today');
    expect(dayLabel(new Date(2026, 11, 1, 23).toISOString(), now)).toBe('Yesterday');
    const mine = msg(1, { sender_id: ME, created_at: new Date(Date.now() - 5 * 60_000).toISOString() });
    expect(canEdit(mine, ME, 15)).toBe(true);
    expect(canEdit(mine, ME, 2)).toBe(false);
    expect(canEdit({ ...mine, attachments: [{ id: 'a', kind: 'voice', mime: 'audio/mp4', bytes: 1, width: null, height: null, duration_ms: 900, waveform: null, status: 'ready', path: null, thumb_path: null }] }, ME, 15)).toBe(false);
    expect(canEdit(msg(1), ME, 15)).toBe(false);
    expect(findMentions('see you @Ana and @bob, not @nobody', [{ id: 'u1', handle: 'ana' }, { id: 'u2', handle: 'bob' }, { id: 'u3', handle: null }])).toEqual(['u1', 'u2']);
    expect(isReaction('🔥')).toBe(true);
    expect(isReaction('ok')).toBe(false);
  });

  it('voice note levels and waveform bars', () => {
    expect(meterToLevel(-160)).toBe(0);
    expect(meterToLevel(-30)).toBe(50);
    expect(meterToLevel(0)).toBe(100);
    expect(meterToLevel(undefined)).toBe(0);
    const bars = downsample([10, 90, 20, 30], 2);
    expect(bars).toEqual([90, 30]);
    expect(downsample([], 5)).toEqual([4, 4, 4, 4, 4]);
    expect(downsample(new Array(500).fill(55), 40)).toHaveLength(40);
  });
});

describe('conversation store', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    mockUuid = 0;
    mockSignals.typing = [];
    await AsyncStorage.clear();
    mockApi.messages.mockResolvedValue(page([msg(1), msg(2)], { has_more: false, version: 2 }));
    mockApi.sync.mockResolvedValue(page([], { has_more: false, version: 2 }));
  });

  it('loads the latest page, then shows a sent message at once and swaps in the server copy', async () => {
    const store = new ConversationStore('c1', ME);
    await store.start();
    expect(store.getSnapshot().status).toBe('ready');
    expect(store.getSnapshot().state.cursor).toBe(2);
    let resolveSend: (m: ChatMessage) => void = () => {};
    mockApi.send.mockImplementation((_c: string, clientId: string) => new Promise<ChatMessage>((r) => (resolveSend = () => r(msg(3, { sender_id: ME, client_id: clientId, body: 'On my way' })))));
    const sending = store.sendText('On my way');
    await flush();
    const shown = timeline(store.getSnapshot().state);
    expect(shown[shown.length - 1]).toMatchObject({ id: 'local:client-1', local: { state: 'sending' }, body: 'On my way' });
    resolveSend(msg(3));
    await sending;
    expect(timeline(store.getSnapshot().state).map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(JSON.parse((await AsyncStorage.getItem('chat:outbox:v1:me')) ?? '[]')).toEqual([]);
    store.dispose();
  });

  it('keeps text written offline in the outbox and delivers it when the connection is back', async () => {
    const store = new ConversationStore('c1', ME);
    await store.start();
    mockApi.send.mockRejectedValueOnce(new Error('Network request failed'));
    await store.sendText('Later then');
    const failed = store.getSnapshot().state.byId['local:client-1'];
    expect(failed?.local).toEqual({ state: 'failed', error: 'Waiting for a connection' });
    expect(JSON.parse((await AsyncStorage.getItem('chat:outbox:v1:me')) ?? '[]')).toHaveLength(1);
    mockApi.send.mockImplementation(async (_c: string, clientId: string) => msg(3, { sender_id: ME, client_id: clientId, body: 'Later then' }));
    store.attach();
    mockSignals.onConnected?.();
    await flush();
    await flush();
    expect(store.getSnapshot().state.byId['local:client-1']).toBeUndefined();
    expect(store.getSnapshot().state.byId.m3?.body).toBe('Later then');
    expect(JSON.parse((await AsyncStorage.getItem('chat:outbox:v1:me')) ?? '[]')).toEqual([]);
    store.dispose();
  });

  it('a refused message stays on screen with the reason and is not retried by itself', async () => {
    const store = new ConversationStore('c1', ME);
    await store.start();
    mockApi.send.mockRejectedValueOnce(new ApiError('22023', 'closed'));
    await store.sendText('Anyone?');
    expect(store.getSnapshot().state.byId['local:client-1']?.local).toEqual({ state: 'failed', error: 'This chat is closed. Messages can no longer be sent.' });
    expect(JSON.parse((await AsyncStorage.getItem('chat:outbox:v1:me')) ?? '[]')).toEqual([]);
    await store.discard('client-1');
    expect(store.getSnapshot().state.byId['local:client-1']).toBeUndefined();
    store.dispose();
  });

  it('syncs when a change signal is newer than what the phone has, and shows typing for a while', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const store = new ConversationStore('c1', ME);
    store.attach();
    await store.start();
    mockApi.sync.mockResolvedValueOnce(page([msg(3, { body: 'New one' })], { has_more: false, version: 3 }));
    mockSignals.onSignal?.({ type: 'change', version: 2 });
    expect(mockApi.sync).not.toHaveBeenCalled();
    mockSignals.onSignal?.({ type: 'change', version: 3 });
    await flush();
    await flush();
    expect(mockApi.sync).toHaveBeenCalledWith('c1', 2);
    expect(store.getSnapshot().state.byId.m3?.body).toBe('New one');
    expect(store.getSnapshot().state.cursor).toBe(3);

    mockSignals.onSignal?.({ type: 'typing', userId: OTHER, typing: true });
    expect(store.getSnapshot().typing).toEqual([OTHER]);
    jest.advanceTimersByTime(6500);
    expect(store.getSnapshot().typing).toEqual([]);
    mockSignals.onSignal?.({ type: 'read', userId: OTHER, seq: 3 });
    expect(store.getSnapshot().reads).toEqual({ [OTHER]: 3 });

    // Own typing: at most every 3 s, and "stopped" after a pause.
    store.setTyping(true);
    store.setTyping(true);
    expect(mockSignals.typing).toEqual([[ME, true]]);
    jest.advanceTimersByTime(4100);
    expect(mockSignals.typing).toEqual([[ME, true], [ME, false]]);
    store.dispose();
    jest.useRealTimers();
  });

  it('reactions show at once and roll back if the server says no', async () => {
    const store = new ConversationStore('c1', ME);
    await store.start();
    mockApi.react.mockRejectedValueOnce(new ApiError('22023', 'invalid_reaction'));
    await expect(store.react('m2', '🔥')).rejects.toBeInstanceOf(ApiError);
    expect(store.getSnapshot().state.byId.m2?.reactions).toEqual([]);
    mockApi.react.mockImplementationOnce(async () => msg(2, { v: 7, reactions: [{ emoji: '🔥', count: 1, mine: true }] }));
    await store.react('m2', '🔥');
    expect(mockApi.react).toHaveBeenLastCalledWith('m2', '🔥');
    expect(store.getSnapshot().state.byId.m2?.reactions).toEqual([{ emoji: '🔥', count: 1, mine: true }]);
    store.dispose();
  });

  it('opens from the cache on the next visit and syncs from where it left off', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const first = new ConversationStore('c1', ME);
    await first.start();
    jest.advanceTimersByTime(900);
    jest.useRealTimers();
    await flush();
    expect(await AsyncStorage.getItem('chat:v1:me:c1')).toContain('hello 2');
    first.dispose();

    mockApi.messages.mockClear();
    const again = new ConversationStore('c1', ME);
    await again.start();
    expect(mockApi.messages).not.toHaveBeenCalled();
    expect(mockApi.sync).toHaveBeenCalledWith('c1', 2);
    expect(timeline(again.getSnapshot().state).map((m) => m.id)).toEqual(['m1', 'm2']);
    again.dispose();
  });

  it('deleting a chat drops it from memory, the cache and the outbox, and a late sync cannot bring it back', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const store = new ConversationStore('c1', ME);
    await store.start();
    jest.advanceTimersByTime(900);
    jest.useRealTimers();
    await flush();
    expect(await AsyncStorage.getItem('chat:v1:me:c1')).toContain('hello 2');
    await AsyncStorage.setItem('chat:outbox:v1:me', JSON.stringify([
      { clientId: 'q1', conversationId: 'c1', body: 'unsent', replyTo: null, threadRoot: null, mentions: [], createdAt: '2026-12-03T09:00:00Z' },
      { clientId: 'q2', conversationId: 'c9', body: 'other chat', replyTo: null, threadRoot: null, mentions: [], createdAt: '2026-12-03T09:00:00Z' }
    ]));

    await store.dropThrough(2, { pending: true });
    expect(timeline(store.getSnapshot().state)).toEqual([]);
    expect(store.getSnapshot().state.hasOlder).toBe(false);
    expect(await AsyncStorage.getItem('chat:v1:me:c1')).toBeNull();
    expect(JSON.parse((await AsyncStorage.getItem('chat:outbox:v1:me')) ?? '[]').map((x: { clientId: string }) => x.clientId)).toEqual(['q2']);

    // A change to an old message, and a new one: only the new one shows.
    mockApi.sync.mockResolvedValueOnce(page([msg(1, { v: 7, body: 'edited' }), msg(3, { v: 8 })], { has_more: false, version: 8 }));
    await store.sync();
    expect(timeline(store.getSnapshot().state).map((m) => m.id)).toEqual(['m3']);
    store.dispose();
  });

  it('a chat deleted while not open is dropped from the cache and the outbox', async () => {
    await AsyncStorage.setItem('chat:v1:me:c7', JSON.stringify({ messages: [msg(1)], people: {}, cursor: 1, hasOlder: false }));
    await AsyncStorage.setItem('chat:outbox:v1:me', JSON.stringify([{ clientId: 'q1', conversationId: 'c7', body: 'unsent', replyTo: null, threadRoot: null, mentions: [], createdAt: '2026-12-03T09:00:00Z' }]));
    await dropConversationThrough(ME, 'c7', 1);
    expect(await AsyncStorage.getItem('chat:v1:me:c7')).toBeNull();
    expect(JSON.parse((await AsyncStorage.getItem('chat:outbox:v1:me')) ?? '[]')).toHaveLength(1);
    await dropConversationThrough(ME, 'c7', 1, { pending: true });
    expect(JSON.parse((await AsyncStorage.getItem('chat:outbox:v1:me')) ?? '[]')).toEqual([]);
  });

  it('marks read up to the newest message from others, once', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const store = new ConversationStore('c1', ME);
    await store.start();
    store.markRead();
    store.markRead();
    jest.advanceTimersByTime(450);
    expect(mockApi.markRead).toHaveBeenCalledTimes(1);
    expect(mockApi.markRead).toHaveBeenCalledWith('c1', 2);
    store.markRead();
    jest.advanceTimersByTime(450);
    expect(mockApi.markRead).toHaveBeenCalledTimes(1);
    store.dispose();
    jest.useRealTimers();
  });
});
