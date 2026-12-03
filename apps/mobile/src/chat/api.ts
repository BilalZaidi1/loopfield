import { rpc } from '@/lib/api';
import type { ChatAttachment, ChatMessage, ChatPage, ConversationInfo, InboxItem } from './types';

/**
 * Chat RPCs. Every call is checked on the server (account, membership, blocks, switches, rate limits);
 * reads come back already shaped for this viewer (deleted and blocked content emptied, media paths only
 * once ready).
 */
export const chatApi = {
  inbox: () => rpc<InboxItem[]>('chat_inbox', { p_limit: 100 }),
  openDm: (target: string) => rpc<string>('chat_open_dm', { p_target: target }),
  openGroup: (club: string) => rpc<string>('chat_open_group', { p_club: club }),
  conversation: (id: string) => rpc<ConversationInfo>('chat_conversation', { p_conversation: id }),
  messages: (id: string, beforeSeq: number | null, limit = 40) =>
    rpc<ChatPage>('chat_messages', { p_conversation: id, p_before_seq: beforeSeq ?? undefined, p_limit: limit }),
  sync: (id: string, since: number) => rpc<ChatPage>('chat_sync', { p_conversation: id, p_since: since, p_limit: 200 }),
  thread: (root: string) => rpc<ChatPage>('chat_thread', { p_root: root }),
  search: (id: string, query: string) => rpc<ChatPage>('chat_search', { p_conversation: id, p_query: query, p_limit: 30 }),
  send: (
    id: string,
    clientId: string,
    body: string | null,
    opts: { replyTo?: string | null; threadRoot?: string | null; attachments?: string[]; mentions?: string[] } = {}
  ) =>
    rpc<ChatMessage>('chat_send', {
      p_conversation: id,
      p_client_id: clientId,
      p_body: body ?? undefined,
      p_reply_to: opts.replyTo ?? undefined,
      p_thread_root: opts.threadRoot ?? undefined,
      p_attachments: opts.attachments ?? [],
      p_mentions: opts.mentions ?? []
    }),
  edit: (message: string, body: string) => rpc<ChatMessage>('chat_edit', { p_message: message, p_body: body }),
  remove: (message: string) => rpc<ChatMessage>('chat_delete', { p_message: message }),
  react: (message: string, emoji: string | null) => rpc<ChatMessage>('chat_react', { p_message: message, p_emoji: emoji ?? undefined }),
  markRead: (id: string, seq: number) => rpc<number>('chat_mark_read', { p_conversation: id, p_seq: seq }),
  setMuted: (id: string, muted: boolean) => rpc<null>('chat_set_muted', { p_conversation: id, p_muted: muted }),
  setArchived: (id: string, archived: boolean) => rpc<null>('chat_set_archived', { p_conversation: id, p_archived: archived }),
  /** "Delete chat" (DM) or "Clear messages" (group), for this runner only; returns the cleared point. */
  clear: (id: string) => rpc<number>('chat_clear', { p_conversation: id }),
  /** Accept a message request waiting for you (replying also accepts it). */
  acceptRequest: (id: string) => rpc<null>('chat_accept_request', { p_conversation: id }),
  prepareUpload: (
    id: string,
    a: { kind: ChatAttachment['kind']; mime: string; bytes: number; durationMs?: number | null; width?: number | null; height?: number | null; waveform?: number[] | null }
  ) =>
    rpc<{ id: string; bucket: 'chat-media'; path: string; thumb_path: string | null }>('chat_prepare_upload', {
      p_conversation: id,
      p_kind: a.kind,
      p_mime: a.mime,
      p_bytes: a.bytes,
      p_duration_ms: a.durationMs ?? undefined,
      p_width: a.width ?? undefined,
      p_height: a.height ?? undefined,
      p_waveform: a.waveform ?? undefined
    }),
  report: (message: string, category: string, details?: string) =>
    rpc<string>('chat_report', { p_message: message, p_category: category, p_details: details ?? undefined }),
  reactionsOf: (message: string) => rpc<{ emoji: string; user_id: string; name: string; avatar_path: string | null }[]>('chat_reactions_of', { p_message: message }),
  readBy: (message: string) => rpc<{ user_id: string; name: string; avatar_path: string | null; at: string }[]>('chat_read_by', { p_message: message })
};
