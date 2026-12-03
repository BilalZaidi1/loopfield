/** Shapes returned by the chat RPCs (see supabase/migrations/*_in_house_chat.sql and docs/CHAT.md). */

export type ChatKind = 'dm' | 'group';
export type AttachmentKind = 'image' | 'video' | 'voice';
export type PreviewKind = 'text' | 'photo' | 'video' | 'voice' | 'system' | 'deleted';

export interface ChatPerson {
  name: string;
  handle: string | null;
  avatar_path: string | null;
  active: boolean;
}

export interface ChatAttachment {
  id: string;
  kind: AttachmentKind;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  waveform: number[] | null;
  status: 'pending' | 'processing' | 'ready' | 'rejected' | 'deleted';
  /** Null until others may see it (ready), except for its uploader. */
  path: string | null;
  thumb_path: string | null;
  /** On the sender's phone while sending: the local file. */
  localUri?: string;
  localThumbUri?: string;
}

export interface ChatReaction {
  emoji: string;
  count: number;
  mine: boolean;
}

export interface ReplyPreview {
  id: string;
  sender_id: string | null;
  deleted: boolean;
  kind: PreviewKind;
  body: string | null;
}

export interface SystemEvent {
  event: 'created' | 'joined' | 'left' | 'removed' | 'renamed';
  user_id?: string;
  name?: string;
  by?: string | null;
}

export interface ChatMessage {
  id: string;
  seq: number;
  /** Version: moves on with every change (edit, delete, reaction, thread reply, media ready). */
  v: number;
  conversation_id: string;
  sender_id: string | null;
  client_id: string | null;
  kind: 'user' | 'system';
  system: SystemEvent | null;
  body: string | null;
  created_at: string;
  edited_at: string | null;
  deleted: boolean;
  deleted_by: 'sender' | 'moderator' | 'system' | null;
  /** From someone the viewer blocked: shown folded away, without content. */
  hidden: boolean;
  reply_to: ReplyPreview | null;
  thread_root_id: string | null;
  reply_count: number;
  last_reply_at: string | null;
  mentions: string[];
  attachments: ChatAttachment[];
  reactions: ChatReaction[];
  /** A reply to a story: a preview while the viewer may still see the story (absent from older servers). */
  story?: StoryRef | null;
  /** Only on the sender's phone, before the server has the message. */
  local?: { state: 'sending' | 'failed'; error?: string; progress?: number };
}

export interface StoryRef {
  id: string;
  author_id: string | null;
  /** False once the story has ended, was taken down, or the viewer may no longer see it. */
  available: boolean;
  /** The story's picture (story-media) while available. */
  path: string | null;
}

/** A DM opened by a story reply the DM rule would not have allowed: 'incoming' waits for you, 'outgoing' for them. */
export type ChatRequest = 'incoming' | 'outgoing';

export interface ChatPage {
  messages: ChatMessage[];
  people: Record<string, ChatPerson>;
  has_more?: boolean;
  version?: number;
}

export interface InboxItem {
  id: string;
  kind: ChatKind;
  other: { id: string; name: string; handle: string | null; avatar_path: string | null; active: boolean } | null;
  group: { id: string; name: string; avatar_path: string | null; tone: string | null; status: string } | null;
  last: {
    seq: number;
    sender_id: string | null;
    sender_name: string | null;
    kind: PreviewKind;
    body: string | null;
    hidden: boolean;
    system: SystemEvent | null;
    created_at: string;
    /** The last message answers a story. */
    story_reply?: boolean;
  } | null;
  unread: number;
  mentioned: boolean;
  muted: boolean;
  closed: boolean;
  /** In Archived: stays there when new messages arrive, until moved back (absent from older servers). */
  archived?: boolean;
  /** A message request (absent from older servers). */
  request?: ChatRequest | null;
  last_at: string;
}

export interface ChatLimits {
  max_chars: number;
  edit_minutes: number;
  max_attachments: number;
  video_seconds: number;
  video_mb: number;
  voice_seconds: number;
}

export type SendBlock = 'forbidden' | 'messaging_suspended' | 'blocked' | 'closed' | 'unavailable' | 'request_pending' | 'admins_only' | null;

export interface ConversationInfo {
  id: string;
  kind: ChatKind;
  last_seq: number;
  version: number;
  other: { id: string; name: string; handle: string | null; avatar_path: string | null; active: boolean; blocked_by_me: boolean } | null;
  group: { id: string; name: string; avatar_path: string | null; tone: string | null; status: string; my_role: string | null; chat_policy?: 'everyone' | 'organizers' } | null;
  members: { id: string; name: string; handle: string | null; avatar_path: string | null; role: string | null }[];
  muted: boolean;
  archived?: boolean;
  /** Everything up to here was deleted or cleared by this runner (0 when never). */
  cleared_seq?: number;
  last_read_seq: number;
  send_block: SendBlock;
  /** A message request: 'incoming' (accept, delete or block) or 'outgoing' (waiting for them). */
  request?: ChatRequest | null;
  read_receipts: boolean;
  typing: boolean;
  reads: { user_id: string; seq: number }[];
  limits: ChatLimits;
  media: { photos: boolean; videos: boolean; voice: boolean };
}

export const DEFAULT_LIMITS: ChatLimits = { max_chars: 2000, edit_minutes: 15, max_attachments: 10, video_seconds: 60, video_mb: 50, voice_seconds: 120 };
