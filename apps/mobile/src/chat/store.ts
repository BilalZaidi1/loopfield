import { useEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import { ApiError, friendlyError } from '@/lib/api';
import { log } from '@/lib/log';
import { queryClient } from '@/lib/query';
import { chatApi } from './api';
import { dropThrough, EMPTY_STATE, lastSeqFromOthers, localKey, localMessage, mergeMessages, timeline, withReaction, type MessageState } from './merge';
import { uploadMedia, uploadVoice, type PendingMedia, type VoiceClip } from './media';
import { openConversationChannel, type ChatSignal, type ConversationChannel } from './realtime';
import type { ChatAttachment, ChatMessage, ChatPage } from './types';

/**
 * One conversation's messages on the phone: the latest page (and older pages on demand), changes synced
 * by version, messages on their way shown at once and retried, and a small cache so a chat opens
 * instantly and can be read offline. Unsent text survives a restart (outbox); photos, videos and voice
 * notes that did not finish show as not sent, with retry.
 */
export interface StoreSnapshot {
  state: MessageState;
  status: 'loading' | 'ready' | 'error';
  error: unknown;
  loadingOlder: boolean;
  /** Read positions of people who share them (from the server and realtime). */
  reads: Record<string, number>;
  /** People typing right now. */
  typing: string[];
}

interface OutboxItem {
  clientId: string;
  conversationId: string;
  body: string;
  replyTo: string | null;
  threadRoot: string | null;
  mentions: string[];
  createdAt: string;
}

interface MediaJob {
  body: string | null;
  replyTo: string | null;
  threadRoot: string | null;
  mentions: string[];
  items: PendingMedia[];
  voice: VoiceClip | null;
  uploaded: Record<string, string>;
}

const CACHE_MESSAGES = 60;
const cacheKey = (userId: string, id: string) => `chat:v1:${userId}:${id}`;
const outboxKey = (userId: string) => `chat:outbox:v1:${userId}`;

function isOffline(e: unknown): boolean {
  const msg = String((e as Error)?.message ?? e);
  return /network|fetch failed|Network request failed|timeout/i.test(msg);
}

export class ConversationStore {
  private snap: StoreSnapshot = { state: EMPTY_STATE, status: 'loading', error: null, loadingOlder: false, reads: {}, typing: [] };
  private listeners = new Set<() => void>();
  private started: Promise<void> | null = null;
  private loaded = false;
  private syncing: Promise<void> | null = null;
  private syncAgain = false;
  private channel: ConversationChannel | null = null;
  private attached = 0;
  private appState: { remove(): void } | null = null;
  private typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private readTimer: ReturnType<typeof setTimeout> | null = null;
  private lastMarked = 0;
  private lastTypingSent = 0;
  private typingOff: ReturnType<typeof setTimeout> | null = null;
  private media = new Map<string, MediaJob>();
  private disposed = false;
  /** The runner deleted or cleared the chat up to here: nothing at or before it comes back. */
  private floor = 0;

  constructor(readonly id: string, readonly userId: string) {}

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };
  getSnapshot = () => this.snap;

  private set(patch: Partial<StoreSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    for (const l of this.listeners) l();
  }

  private update(fn: (s: MessageState) => MessageState) {
    let next = fn(this.snap.state);
    // A sync or thread that started before the chat was deleted or cleared must not bring it back.
    if (this.floor) next = dropThrough(next, this.floor);
    if (next === this.snap.state) return;
    this.set({ state: next });
    this.persistSoon();
  }

  /** A screen showing this chat: realtime stays connected while at least one is open. */
  attach(): () => void {
    this.attached++;
    if (this.attached === 1) {
      this.channel = openConversationChannel(this.id, (s) => this.onSignal(s), () => {
        void this.sync();
        void this.flushOutbox();
      });
      this.appState = AppState.addEventListener('change', (st) => {
        if (st === 'active') {
          void this.sync();
          void this.flushOutbox();
        }
      });
    }
    void this.start();
    return () => {
      this.attached--;
      if (this.attached === 0) {
        this.channel?.close();
        this.channel = null;
        this.appState?.remove();
        this.appState = null;
        this.setTyping(false);
      }
    };
  }

  start(): Promise<void> {
    if (!this.started) {
      this.started = (async () => {
        const hydrated = await this.hydrate();
        if (hydrated) {
          this.loaded = true;
          this.set({ status: 'ready' });
          await this.sync();
        } else {
          await this.loadLatest();
        }
        await this.restoreOutbox();
      })().catch((e) => {
        this.started = null;
        this.set({ status: this.snap.state.byId && Object.keys(this.snap.state.byId).length ? 'ready' : 'error', error: e });
      });
    } else if (this.loaded) {
      void this.sync();
    }
    return this.started ?? Promise.resolve();
  }

  async reload(): Promise<void> {
    this.set({ status: 'loading', error: null });
    this.started = null;
    await this.start();
  }

  private async hydrate(): Promise<boolean> {
    try {
      const raw = await AsyncStorage.getItem(cacheKey(this.userId, this.id));
      if (!raw) return false;
      const c = JSON.parse(raw) as { messages: ChatMessage[]; people: MessageState['people']; cursor: number; hasOlder: boolean };
      if (!Array.isArray(c.messages) || typeof c.cursor !== 'number') return false;
      const s = mergeMessages(EMPTY_STATE, c.messages, c.people ?? {}, { range: true });
      this.snap = { ...this.snap, state: { ...s, cursor: c.cursor, hasOlder: c.hasOlder !== false } };
      return true;
    } catch {
      return false;
    }
  }

  private persistSoon() {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => void this.persist(), 800);
  }

  private async persist() {
    if (this.disposed) return;
    const s = this.snap.state;
    // Files on this phone (a photo just sent) may be gone next time: the cache keeps server copies only.
    const messages = timeline(s)
      .filter((m) => !m.local)
      .slice(-CACHE_MESSAGES)
      .map((m) => (m.attachments.some((a) => a.localUri || a.localThumbUri) ? { ...m, attachments: m.attachments.map(({ localUri: _u, localThumbUri: _t, ...a }) => a) } : m));
    if (!messages.length) {
      // Nothing left to keep (deleted or cleared): a stale copy must not open next time.
      await AsyncStorage.removeItem(cacheKey(this.userId, this.id)).catch(() => {});
      return;
    }
    const ids = new Set<string>();
    for (const m of messages) {
      if (m.sender_id) ids.add(m.sender_id);
      for (const u of m.mentions) ids.add(u);
      if (m.reply_to?.sender_id) ids.add(m.reply_to.sender_id);
      if (m.system?.user_id) ids.add(m.system.user_id);
    }
    const people = Object.fromEntries(Object.entries(s.people).filter(([k]) => ids.has(k)));
    const hasOlder = s.hasOlder || messages.length < timeline(s).filter((m) => !m.local).length;
    await AsyncStorage.setItem(cacheKey(this.userId, this.id), JSON.stringify({ messages, people, cursor: s.cursor, hasOlder })).catch(() => {});
  }

  private async loadLatest() {
    try {
      const page = await chatApi.messages(this.id, null, 40);
      this.update((s) => ({ ...mergeMessages(s, page.messages, page.people, { range: true }), cursor: Math.max(s.cursor, page.version ?? 0), hasOlder: Boolean(page.has_more) }));
      this.loaded = true;
      this.set({ status: 'ready', error: null });
    } catch (e) {
      this.set({ status: 'error', error: e });
      throw e;
    }
  }

  async loadOlder(): Promise<void> {
    const s = this.snap.state;
    if (!this.loaded || this.snap.loadingOlder || !s.hasOlder || s.oldestSeq === null) return;
    this.set({ loadingOlder: true });
    try {
      const page = await chatApi.messages(this.id, s.oldestSeq, 40);
      this.update((st) => ({ ...mergeMessages(st, page.messages, page.people, { range: true }), hasOlder: Boolean(page.has_more) }));
    } catch (e) {
      log.warn(`older messages: ${friendlyError(e)}`);
    } finally {
      this.set({ loadingOlder: false });
    }
  }

  /** Everything after the cursor; calls made while one runs fold into one more round. */
  sync(): Promise<void> {
    if (!this.loaded) return Promise.resolve();
    if (this.syncing) {
      this.syncAgain = true;
      return this.syncing;
    }
    this.syncing = (async () => {
      do {
        this.syncAgain = false;
        for (let round = 0; round < 20; round++) {
          const page = await chatApi.sync(this.id, this.snap.state.cursor);
          this.update((s) => ({ ...mergeMessages(s, page.messages, page.people), cursor: Math.max(s.cursor, page.version ?? s.cursor) }));
          if (!page.has_more) break;
        }
      } while (this.syncAgain);
    })()
      .catch((e) => {
        if (e instanceof ApiError && e.code === '42501') this.set({ error: e });
      })
      .finally(() => {
        this.syncing = null;
      });
    return this.syncing;
  }

  private onSignal(s: ChatSignal) {
    if (s.type === 'change') {
      if (s.version > this.snap.state.cursor) void this.sync();
    } else if (s.type === 'read') {
      if (s.userId !== this.userId && (this.snap.reads[s.userId] ?? 0) < s.seq) this.set({ reads: { ...this.snap.reads, [s.userId]: s.seq } });
    } else if (s.userId !== this.userId) {
      const prev = this.typingTimers.get(s.userId);
      if (prev) clearTimeout(prev);
      if (s.typing) {
        this.typingTimers.set(s.userId, setTimeout(() => this.dropTyping(s.userId), 6000));
        if (!this.snap.typing.includes(s.userId)) this.set({ typing: [...this.snap.typing, s.userId] });
      } else {
        this.dropTyping(s.userId);
      }
    }
  }

  private dropTyping(userId: string) {
    this.typingTimers.delete(userId);
    if (this.snap.typing.includes(userId)) this.set({ typing: this.snap.typing.filter((u) => u !== userId) });
  }

  setReads(reads: { user_id: string; seq: number }[]) {
    const next = { ...this.snap.reads };
    for (const r of reads) if ((next[r.user_id] ?? 0) < r.seq) next[r.user_id] = r.seq;
    this.set({ reads: next });
  }

  /** Typing signal while the runner writes (only if they share typing). Sends at most every 3 s. */
  setTyping(typing: boolean) {
    if (!this.channel) return;
    const now = Date.now();
    if (typing) {
      if (now - this.lastTypingSent > 3000) {
        this.lastTypingSent = now;
        this.channel.sendTyping(this.userId, true);
      }
      if (this.typingOff) clearTimeout(this.typingOff);
      this.typingOff = setTimeout(() => this.setTyping(false), 4000);
    } else if (this.lastTypingSent) {
      this.lastTypingSent = 0;
      if (this.typingOff) clearTimeout(this.typingOff);
      this.typingOff = null;
      this.channel.sendTyping(this.userId, false);
    }
  }

  /** Marks the chat read up to the newest message from others (debounced). */
  markRead() {
    if (this.readTimer) clearTimeout(this.readTimer);
    this.readTimer = setTimeout(() => {
      const seq = lastSeqFromOthers(this.snap.state, this.userId);
      if (seq <= this.lastMarked) return;
      this.lastMarked = seq;
      void chatApi
        .markRead(this.id, seq)
        .then(() => {
          void queryClient.invalidateQueries({ queryKey: ['chat_inbox'] });
          void queryClient.invalidateQueries({ queryKey: ['badge_counts'] });
        })
        .catch(() => {
          this.lastMarked = 0;
        });
    }, 400);
  }

  // ---------------------------------------------------------------------------------------------
  // Sending
  // ---------------------------------------------------------------------------------------------
  async sendText(body: string, opts: { replyTo?: ChatMessage | null; threadRoot?: string | null; mentions?: string[] } = {}) {
    const clientId = Crypto.randomUUID();
    const item: OutboxItem = {
      clientId,
      conversationId: this.id,
      body,
      replyTo: opts.replyTo?.id ?? null,
      threadRoot: opts.threadRoot ?? null,
      mentions: opts.mentions ?? [],
      createdAt: new Date().toISOString()
    };
    this.addLocal(localMessage({ clientId, conversationId: this.id, senderId: this.userId, body, replyTo: opts.replyTo, threadRoot: opts.threadRoot, mentions: opts.mentions }));
    await this.outbox((list) => [...list, item]);
    this.setTyping(false);
    await this.deliverText(item);
  }

  private async deliverText(item: OutboxItem) {
    this.patchLocal(item.clientId, { state: 'sending' });
    try {
      const m = await chatApi.send(this.id, item.clientId, item.body, { replyTo: item.replyTo, threadRoot: item.threadRoot, mentions: item.mentions });
      this.update((s) => mergeMessages(s, [m]));
      await this.outbox((list) => list.filter((x) => x.clientId !== item.clientId));
      void queryClient.invalidateQueries({ queryKey: ['chat_inbox'] });
    } catch (e) {
      if (isOffline(e)) {
        this.patchLocal(item.clientId, { state: 'failed', error: 'Waiting for a connection' });
      } else {
        // Refused by the server (closed chat, too long…): keep it visible with the reason; no auto-retry.
        // The chat's state may have changed (blocked, closed, paused): the screen reads it again.
        void queryClient.invalidateQueries({ queryKey: ['chat_conversation', this.id] });
        await this.outbox((list) => list.filter((x) => x.clientId !== item.clientId));
        this.media.set(item.clientId, { body: item.body, replyTo: item.replyTo, threadRoot: item.threadRoot, mentions: item.mentions, items: [], voice: null, uploaded: {} });
        this.patchLocal(item.clientId, { state: 'failed', error: friendlyError(e) });
      }
    }
  }

  async sendMedia(items: PendingMedia[], body: string | null, opts: { replyTo?: ChatMessage | null; threadRoot?: string | null; mentions?: string[] }, limits: { videoMb: number; videoSeconds: number }) {
    const clientId = Crypto.randomUUID();
    const attachments: ChatAttachment[] = items.map((it) => ({
      id: `local:${it.key}`,
      kind: it.kind,
      mime: it.mime,
      bytes: 0,
      width: it.width,
      height: it.height,
      duration_ms: it.durationMs,
      waveform: null,
      status: 'pending',
      path: null,
      thumb_path: null,
      localUri: it.uri
    }));
    this.addLocal(localMessage({ clientId, conversationId: this.id, senderId: this.userId, body, replyTo: opts.replyTo, threadRoot: opts.threadRoot, mentions: opts.mentions, attachments }));
    this.media.set(clientId, { body, replyTo: opts.replyTo?.id ?? null, threadRoot: opts.threadRoot ?? null, mentions: opts.mentions ?? [], items, voice: null, uploaded: {} });
    await this.deliverMedia(clientId, limits);
  }

  async sendVoice(clip: VoiceClip, opts: { replyTo?: ChatMessage | null; threadRoot?: string | null }) {
    const clientId = Crypto.randomUUID();
    const attachments: ChatAttachment[] = [
      { id: 'local:voice', kind: 'voice', mime: 'audio/mp4', bytes: 0, width: null, height: null, duration_ms: clip.durationMs, waveform: clip.waveform, status: 'pending', path: null, thumb_path: null, localUri: clip.uri }
    ];
    this.addLocal(localMessage({ clientId, conversationId: this.id, senderId: this.userId, body: null, replyTo: opts.replyTo, threadRoot: opts.threadRoot, attachments }));
    this.media.set(clientId, { body: null, replyTo: opts.replyTo?.id ?? null, threadRoot: opts.threadRoot ?? null, mentions: [], items: [], voice: clip, uploaded: {} });
    await this.deliverMedia(clientId, { videoMb: 50, videoSeconds: 60 });
  }

  private async deliverMedia(clientId: string, limits: { videoMb: number; videoSeconds: number }) {
    const job = this.media.get(clientId);
    if (!job) return;
    this.patchLocal(clientId, { state: 'sending', progress: 0 });
    try {
      const total = job.items.length + (job.voice ? 1 : 0);
      let done = Object.keys(job.uploaded).length;
      for (const it of job.items) {
        if (job.uploaded[it.key]) continue;
        job.uploaded[it.key] = await uploadMedia(this.id, it, limits);
        this.patchLocal(clientId, { state: 'sending', progress: ++done / Math.max(total, 1) });
      }
      if (job.voice && !job.uploaded.voice) job.uploaded.voice = await uploadVoice(this.id, job.voice);
      const ids = [...job.items.map((it) => job.uploaded[it.key]!), ...(job.voice ? [job.uploaded.voice!] : [])];
      const m = await chatApi.send(this.id, clientId, job.body, { replyTo: job.replyTo, threadRoot: job.threadRoot, attachments: ids, mentions: job.mentions });
      // Keep the phone's own copy on screen until the server's check makes the media ready.
      const local = this.snap.state.byId[localKey(clientId)];
      const withLocal: ChatMessage = {
        ...m,
        attachments: m.attachments.map((a, i) => ({ ...a, localUri: local?.attachments[i]?.localUri, localThumbUri: local?.attachments[i]?.localThumbUri }))
      };
      this.update((s) => mergeMessages(s, [withLocal]));
      this.media.delete(clientId);
      void queryClient.invalidateQueries({ queryKey: ['chat_inbox'] });
    } catch (e) {
      // Uploads that finished are kept, so a retry sends only what is missing.
      if (!isOffline(e)) void queryClient.invalidateQueries({ queryKey: ['chat_conversation', this.id] });
      this.patchLocal(clientId, { state: 'failed', error: isOffline(e) ? 'Waiting for a connection' : friendlyError(e) });
    }
  }

  /** Tries a message that did not go out again. */
  async retry(clientId: string, limits: { videoMb: number; videoSeconds: number } = { videoMb: 50, videoSeconds: 60 }) {
    const job = this.media.get(clientId);
    if (job && (job.items.length || job.voice)) return this.deliverMedia(clientId, limits);
    const items = await this.readOutbox();
    const item = items.find((x) => x.clientId === clientId) ??
      (job ? { clientId, conversationId: this.id, body: job.body ?? '', replyTo: job.replyTo, threadRoot: job.threadRoot, mentions: job.mentions, createdAt: new Date().toISOString() } : null);
    if (!item) return;
    if (!items.some((x) => x.clientId === clientId)) await this.outbox((list) => [...list, item]);
    this.media.delete(clientId);
    await this.deliverText(item);
  }

  /** Drops a message that did not go out. */
  async discard(clientId: string) {
    this.media.delete(clientId);
    await this.outbox((list) => list.filter((x) => x.clientId !== clientId));
    this.update((s) => {
      const byId = { ...s.byId };
      delete byId[localKey(clientId)];
      return { ...s, byId };
    });
  }

  private addLocal(m: ChatMessage) {
    this.update((s) => ({ ...s, byId: { ...s.byId, [m.id]: m } }));
  }

  private patchLocal(clientId: string, local: ChatMessage['local']) {
    this.update((s) => {
      const m = s.byId[localKey(clientId)];
      if (!m) return s;
      return { ...s, byId: { ...s.byId, [m.id]: { ...m, local } } };
    });
  }

  private async restoreOutbox() {
    const items = (await this.readOutbox()).filter((x) => x.conversationId === this.id);
    for (const it of items) {
      if (!this.snap.state.byId[localKey(it.clientId)]) {
        this.addLocal({
          ...localMessage({ clientId: it.clientId, conversationId: this.id, senderId: this.userId, body: it.body, threadRoot: it.threadRoot, mentions: it.mentions, now: new Date(it.createdAt) }),
          local: { state: 'failed', error: 'Waiting for a connection' }
        });
      }
    }
    await this.flushOutbox();
  }

  private async flushOutbox() {
    const items = (await this.readOutbox()).filter((x) => x.conversationId === this.id);
    for (const it of items) {
      if (this.snap.state.byId[localKey(it.clientId)]?.local?.state === 'sending') continue;
      await this.deliverText(it);
    }
  }

  private async readOutbox(): Promise<OutboxItem[]> {
    try {
      const raw = await AsyncStorage.getItem(outboxKey(this.userId));
      const list = raw ? (JSON.parse(raw) as OutboxItem[]) : [];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  private async outbox(fn: (list: OutboxItem[]) => OutboxItem[]) {
    const next = fn(await this.readOutbox());
    await AsyncStorage.setItem(outboxKey(this.userId), JSON.stringify(next)).catch(() => {});
  }

  // ---------------------------------------------------------------------------------------------
  // Changes to sent messages
  // ---------------------------------------------------------------------------------------------
  async edit(messageId: string, body: string) {
    const m = await chatApi.edit(messageId, body);
    this.update((s) => mergeMessages(s, [m]));
  }

  async remove(messageId: string) {
    const m = await chatApi.remove(messageId);
    this.update((s) => mergeMessages(s, [m]));
    void queryClient.invalidateQueries({ queryKey: ['chat_inbox'] });
  }

  async react(messageId: string, emoji: string | null) {
    const before = this.snap.state.byId[messageId];
    if (!before) return;
    const mine = before.reactions.find((r) => r.mine)?.emoji ?? null;
    const next = emoji && emoji !== mine ? emoji : null;
    this.update((s) => ({ ...s, byId: { ...s.byId, [messageId]: withReaction(before, emoji) } }));
    try {
      const m = await chatApi.react(messageId, next);
      this.update((s) => mergeMessages(s, [m]));
    } catch (e) {
      this.update((s) => ({ ...s, byId: { ...s.byId, [messageId]: before } }));
      throw e;
    }
  }

  /**
   * A thread's replies, kept here so sync and sending update them. Its first message joins the timeline
   * only when that part of the chat is loaded; the thread screen also keeps the page's copy.
   */
  async loadThread(rootId: string): Promise<ChatPage> {
    const page = await chatApi.thread(rootId);
    this.update((s) => mergeMessages(s, page.messages, page.people));
    return page;
  }

  /**
   * The runner deleted or cleared this chat up to `seq` (here or on another phone): it goes from memory
   * and the cache at once. Deleting a chat (`pending`) also drops messages that did not go out, so a
   * retry cannot bring the chat back.
   */
  async dropThrough(seq: number, opts: { pending?: boolean } = {}): Promise<void> {
    if (seq <= this.floor && !opts.pending) return;
    this.floor = Math.max(this.floor, seq);
    if (opts.pending) {
      this.media.clear();
      await this.outbox((list) => list.filter((x) => x.conversationId !== this.id));
    }
    const next = dropThrough(this.snap.state, this.floor, opts);
    if (next !== this.snap.state) this.set({ state: next });
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = null;
    await this.persist();
  }

  dispose() {
    this.disposed = true;
    this.channel?.close();
    this.appState?.remove();
    for (const t of this.typingTimers.values()) clearTimeout(t);
    if (this.persistTimer) clearTimeout(this.persistTimer);
    if (this.readTimer) clearTimeout(this.readTimer);
    if (this.typingOff) clearTimeout(this.typingOff);
    this.listeners.clear();
  }
}

const stores = new Map<string, ConversationStore>();

export function conversationStore(conversationId: string, userId: string): ConversationStore {
  const key = `${userId}:${conversationId}`;
  let s = stores.get(key);
  if (!s) {
    s = new ConversationStore(conversationId, userId);
    stores.set(key, s);
  }
  return s;
}

/** The store for a chat screen; realtime stays on while mounted. */
export function useConversationStore(conversationId: string | undefined, userId: string | null): { store: ConversationStore | null; snap: StoreSnapshot | null } {
  const store = conversationId && userId ? conversationStore(conversationId, userId) : null;
  const snap = useSyncExternalStore(store?.subscribe ?? noopSubscribe, store?.getSnapshot ?? nullSnapshot);
  useEffect(() => (store ? store.attach() : undefined), [store]);
  return { store, snap };
}

const noopSubscribe = () => () => {};
const nullSnapshot = () => null;

/** Sign-out: forget every chat on this phone (memory, cached messages and unsent text). */
export async function clearChatOnPhone(): Promise<void> {
  for (const s of stores.values()) s.dispose();
  stores.clear();
  try {
    const keys = (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith('chat:'));
    if (keys.length) await AsyncStorage.multiRemove(keys);
  } catch {
    // nothing cached
  }
}

/**
 * "Delete chat" or "Clear messages" went through: everything up to `seq` leaves this phone (memory,
 * cache and, when deleting, messages that did not go out) so it cannot come back from here.
 */
export async function dropConversationThrough(userId: string, conversationId: string, seq: number, opts: { pending?: boolean } = {}): Promise<void> {
  const s = stores.get(`${userId}:${conversationId}`);
  if (s) return s.dropThrough(seq, opts);
  await AsyncStorage.removeItem(cacheKey(userId, conversationId)).catch(() => {});
  if (!opts.pending) return;
  try {
    const raw = await AsyncStorage.getItem(outboxKey(userId));
    const list = raw ? (JSON.parse(raw) as OutboxItem[]) : [];
    if (Array.isArray(list) && list.some((x) => x.conversationId === conversationId)) {
      await AsyncStorage.setItem(outboxKey(userId), JSON.stringify(list.filter((x) => x.conversationId !== conversationId)));
    }
  } catch {
    // nothing queued
  }
}

/** Removes a chat the runner can no longer open (left the group, conversation deleted). */
export async function forgetConversation(userId: string, conversationId: string): Promise<void> {
  const key = `${userId}:${conversationId}`;
  stores.get(key)?.dispose();
  stores.delete(key);
  await AsyncStorage.removeItem(cacheKey(userId, conversationId)).catch(() => {});
}
