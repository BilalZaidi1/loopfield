import * as Crypto from 'expo-crypto';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, rpc } from '@/lib/api';
import { supabase } from '@/lib/supabase';
import { useSession } from '@/state/session';
import type { ReplyResult, StoriesOf, StoryAudience, StoryListMember, StoryRowItem, StoryViewer } from './types';

/**
 * Stories through their RPCs (docs/STORIES.md). Who may see what is decided by the server: followers, or only
 * the author's list; never across a block, after a story ends, or while its author is suspended.
 */
export function useStoriesRow() {
  const { userId } = useSession();
  return useQuery({
    queryKey: ['stories_row', userId],
    enabled: Boolean(userId),
    staleTime: 30_000,
    refetchInterval: 120_000,
    queryFn: () => rpc<StoryRowItem[]>('stories_row')
  });
}

export function useStoriesOf(author: string | null | undefined) {
  return useQuery({
    queryKey: ['stories_of', author],
    enabled: Boolean(author),
    staleTime: 15_000,
    queryFn: () => rpc<StoriesOf | null>('stories_of', { p_author: author })
  });
}

export function useStoryViewers(story: string | null | undefined) {
  return useQuery({
    queryKey: ['story_viewers', story],
    enabled: Boolean(story),
    queryFn: () => rpc<StoryViewer[]>('story_viewers', { p_story: story })
  });
}

export function useStoryList() {
  const { userId } = useSession();
  return useQuery({ queryKey: ['story_list', userId], enabled: Boolean(userId), queryFn: () => rpc<StoryListMember[]>('story_list') });
}

export const storiesApi = {
  view: (story: string) => rpc<void>('story_view', { p_story: story }),
  remove: (story: string) => rpc<void>('story_delete', { p_story: story }),
  reply: (story: string, body: string) => rpc<ReplyResult>('story_reply', { p_story: story, p_client_id: Crypto.randomUUID(), p_body: body }),
  report: (story: string, category: string, details: string | null) => rpc<string>('story_report', { p_story: story, p_category: category, p_details: details }),
  muteStories: (user: string, muted: boolean) => rpc<void>('story_mute_set', { p_user: user, p_muted: muted }),
  setListMember: (user: string, on: boolean) => rpc<void>('story_list_set', { p_user: user, p_on: on })
};

/** Refresh what a story change touches: the row, that person's stories and the chat list (replies). */
export function useStoriesInvalidate() {
  const qc = useQueryClient();
  return (author?: string | null) => {
    void qc.invalidateQueries({ queryKey: ['stories_row'] });
    if (author) void qc.invalidateQueries({ queryKey: ['stories_of', author] });
  };
}

export interface NewStory {
  /** The finished picture (photo, sticker and caption drawn together), a JPEG on the phone. */
  uri: string;
  width: number;
  height: number;
  audience: StoryAudience;
  caption: string | null;
  activityId: string | null;
  /** Whether the picture shows an average heart rate (the value itself never leaves the phone). */
  hasHeartRate: boolean;
}

/**
 * Reserve, upload and post. The server checks the picture (metadata removed) before anyone else sees it,
 * then it goes out at once: stories don't wait for the publication delay.
 */
export async function postStory(s: NewStory): Promise<string> {
  const slot = await rpc<{ story_id: string; bucket: string; path: string }>('story_prepare_upload', {
    p_audience: s.audience,
    p_activity_id: s.activityId,
    p_caption: s.caption,
    p_has_heart_rate: s.hasHeartRate,
    p_width: Math.round(s.width),
    p_height: Math.round(s.height)
  });
  const body = await (await fetch(s.uri)).arrayBuffer();
  const { error } = await supabase().storage.from('story-media').upload(slot.path, body, { contentType: 'image/jpeg', upsert: true });
  if (error) throw new ApiError('upload_failed', 'The upload did not finish. Check your connection and try again.');
  await rpc('story_publish', { p_story: slot.story_id });
  return slot.story_id;
}

/** The emoji row under someone's story: one tap sends that emoji as a reply. */
export const QUICK_REACTIONS = ['🔥', '👏', '❤️', '😮', '😂', '💪'] as const;
