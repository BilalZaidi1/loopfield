/** Shapes returned by the story RPCs (supabase/migrations/*_navigation_stories_groups.sql, docs/STORIES.md). */

export type StoryAudience = 'followers' | 'list';

/** One person in the stories row: whose stories, how many you haven't seen, and the newest time. */
export interface StoryRowItem {
  author_id: string;
  handle: string;
  display_name: string;
  avatar_path: string | null;
  story_count: number;
  unseen_count: number;
  newest_at: string;
  is_me: boolean;
}

export interface StoryItem {
  id: string;
  /** In the private story-media bucket; read through a short-lived signed link. */
  path: string;
  width: number | null;
  height: number | null;
  caption: string | null;
  created_at: string;
  expires_at: string;
  seen: boolean;
  with_run: boolean;
  /** Your own stories only. */
  audience?: StoryAudience | null;
  status?: 'processing' | 'published' | null;
  view_count?: number | null;
}

/** Why you can't reply to someone's stories (null: you can). */
export type ReplyBlock = 'forbidden' | 'messaging_suspended' | 'replies_off' | 'closed' | 'request_pending';

export interface StoriesOf {
  author: { id: string; handle: string; display_name: string; avatar_path: string | null } | null;
  is_me: boolean;
  reply_block: ReplyBlock | null;
  /** You muted this person's stories (they stay out of your row). */
  muted: boolean;
  stories: StoryItem[];
}

export interface StoryViewer {
  user_id: string;
  handle: string;
  display_name: string;
  avatar_path: string | null;
  viewed_at: string;
}

export interface StoryListMember {
  user_id: string;
  handle: string;
  display_name: string;
  avatar_path: string | null;
  added_at: string;
  /** Only followers see list stories: someone who stopped following stays listed but sees nothing. */
  follows_me: boolean;
}

export interface ReplyResult {
  id: string;
  conversation_id: string;
  /** The chat opened as a message request: no more replies until they answer. */
  request: boolean;
}
