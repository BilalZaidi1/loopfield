/** Shapes of a reported chat message as moderators see it (no server-only imports, so it is testable). */

/** Seconds a moderator's link to reported chat media stays valid. */
export const CHAT_MEDIA_LINK_SECONDS = 300;

export interface ChatAttachmentEvidence {
  kind: 'image' | 'video' | 'voice';
  mime: string;
  path: string | null;
  thumb_path: string | null;
  duration_ms: number | null;
  status?: string;
}

export interface ChatContextLine {
  id: string;
  sender_id: string | null;
  body: string | null;
  created_at: string;
  kind: string;
}

/** What the app captured when a message was reported (see public.chat_report). */
export interface MessageEvidence {
  conversation: { id: string; kind: 'dm' | 'group'; club_id: string | null };
  reported: {
    id: string;
    sender_id: string | null;
    body: string | null;
    created_at: string;
    edited_at: string | null;
    thread_root_id: string | null;
    earlier_text: string[] | null;
    attachments: ChatAttachmentEvidence[] | null;
  };
  context: ChatContextLine[] | null;
}

export function isMessageEvidence(e: unknown): e is MessageEvidence {
  return Boolean(e && typeof e === 'object' && 'reported' in e && 'conversation' in e);
}
