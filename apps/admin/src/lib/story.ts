/** A reported story and a group as moderators see them (no server-only imports, so it is testable). */

/** Seconds a moderator's link to a story picture stays valid. */
export const STORY_LINK_SECONDS = 300;

export interface StoryObject {
  author: string | null;
  audience: 'followers' | 'list' | null;
  caption: string | null;
  status: string | null;
  path: string | null;
  /** The picture is kept for the case (reported stories keep it until 90 days after the case closes). */
  held: boolean;
  with_run: boolean;
  views: number | null;
  created_at: string | null;
  published_at: string | null;
  expires_at: string | null;
}

const str = (o: Record<string, unknown>, k: string) => (typeof o[k] === 'string' ? (o[k] as string) : null);

export function asStory(o: Record<string, unknown>): StoryObject {
  const audience = str(o, 'audience');
  return {
    author: str(o, 'author'),
    audience: audience === 'followers' || audience === 'list' ? audience : null,
    caption: str(o, 'caption'),
    status: str(o, 'status'),
    path: str(o, 'path'),
    held: o.held === true,
    with_run: o.with_run === true,
    views: typeof o.views === 'number' ? o.views : null,
    created_at: str(o, 'created_at'),
    published_at: str(o, 'published_at'),
    expires_at: str(o, 'expires_at')
  };
}

export const AUDIENCE_TEXT: Record<'followers' | 'list', string> = { followers: 'All followers', list: 'Their list only' };

/** Whether the story is still up for its audience (removed, deleted and ended stories are not). */
export function storyLive(s: Pick<StoryObject, 'status' | 'expires_at'>, now = Date.now()): boolean {
  return s.status === 'published' && Boolean(s.expires_at) && Date.parse(s.expires_at!) > now;
}

const POSTING: Record<string, string> = { members: 'Members post right away', approval: 'An admin approves members’ posts', organizers: 'Admins only' };
const CHAT: Record<string, string> = { everyone: 'Everyone writes', organizers: 'Admins only' };
const JOIN: Record<string, string> = { open: 'Open', request: 'By request', invite_only: 'By invitation' };

/** A group's policies in words, for its case page. Unknown values are shown as they are. */
export function groupPolicies(o: Record<string, unknown>): { label: string; value: string }[] {
  const v = (k: string) => str(o, k);
  const n = (k: string) => (typeof o[k] === 'number' ? (o[k] as number) : null);
  return [
    { label: 'Visibility', value: v('visibility') === 'private' ? 'Private: members only' : v('visibility') === 'public' ? 'Public: anyone can see it and its posts' : v('visibility') ?? '—' },
    { label: 'Joining', value: JOIN[v('join_policy') ?? ''] ?? v('join_policy') ?? '—' },
    { label: 'Posting', value: POSTING[v('posting_policy') ?? ''] ?? v('posting_policy') ?? '—' },
    { label: 'Chat', value: CHAT[v('chat_policy') ?? ''] ?? v('chat_policy') ?? '—' },
    { label: 'Members', value: n('members') != null ? String(n('members')) : '—' },
    { label: 'Waiting for approval', value: n('pending_posts') != null ? String(n('pending_posts')) : '—' }
  ];
}
