import type { StoryItem, StoryRowItem } from './types';

/**
 * The stories row, in the order runners expect: your own first, then people with stories you haven't seen,
 * then the newest. The server answers in this order; the phone re-sorts with the people whose stories you
 * just watched (seenAuthors), so they move back without waiting for the next fetch.
 */
export function orderStoriesRow(items: StoryRowItem[], seenAuthors: ReadonlySet<string> = new Set()): StoryRowItem[] {
  return [...items]
    .map((i) => ({ ...i, unseen_count: i.is_me || seenAuthors.has(i.author_id) ? 0 : Math.max(0, i.unseen_count) }))
    .sort((a, b) => Number(b.is_me) - Number(a.is_me) || Number(b.unseen_count > 0) - Number(a.unseen_count > 0) || Date.parse(b.newest_at) - Date.parse(a.newest_at) || a.author_id.localeCompare(b.author_id));
}

/** Where to start in one person's stories: their first one you haven't seen, else the first. */
export function firstUnseenIndex(stories: Pick<StoryItem, 'seen'>[]): number {
  const i = stories.findIndex((s) => !s.seen);
  return i < 0 ? 0 : i;
}

/** The next person after `current` in the row (swipe left), or null at the end. */
export function nextAuthor(queue: string[], current: string): string | null {
  const i = queue.indexOf(current);
  return i >= 0 && i + 1 < queue.length ? queue[i + 1]! : null;
}

export function previousAuthor(queue: string[], current: string): string | null {
  const i = queue.indexOf(current);
  return i > 0 ? queue[i - 1]! : null;
}

/** "3h", "45m", "now": how long ago a story went up (stories last a day). */
export function storyAge(iso: string, now = Date.now()): string {
  const m = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h`;
}
