import { describe, expect, it } from 'vitest';
import { asStory, AUDIENCE_TEXT, groupPolicies, storyLive, STORY_LINK_SECONDS } from '../story';

describe('reported stories', () => {
  it('reads the case object defensively', () => {
    const s = asStory({ author: 'u1', audience: 'list', caption: 'Sunrise loop', status: 'removed', path: 'u1/s1.jpg', held: true, with_run: true, views: 14, expires_at: '2026-12-04T10:00:00Z' });
    expect(s).toMatchObject({ author: 'u1', audience: 'list', caption: 'Sunrise loop', status: 'removed', path: 'u1/s1.jpg', held: true, with_run: true, views: 14 });
    expect(asStory({ audience: 'everyone', held: 'yes', views: '3' })).toMatchObject({ audience: null, held: false, views: null, path: null });
    expect(AUDIENCE_TEXT.list).toBe('Their list only');
  });

  it('is up only while published and not past its end', () => {
    const now = Date.parse('2026-12-03T12:00:00Z');
    expect(storyLive({ status: 'published', expires_at: '2026-12-04T10:00:00Z' }, now)).toBe(true);
    expect(storyLive({ status: 'published', expires_at: '2026-12-03T11:00:00Z' }, now)).toBe(false);
    expect(storyLive({ status: 'removed', expires_at: '2026-12-04T10:00:00Z' }, now)).toBe(false);
    expect(storyLive({ status: 'published', expires_at: null }, now)).toBe(false);
  });

  it('keeps picture links short-lived', () => {
    expect(STORY_LINK_SECONDS).toBeLessThanOrEqual(600);
  });
});

describe('group policies on a case page', () => {
  it('spells out visibility, joining, posting, chat and the approval queue', () => {
    const rows = Object.fromEntries(groupPolicies({ visibility: 'public', join_policy: 'open', posting_policy: 'approval', chat_policy: 'organizers', members: 120, pending_posts: 4 }).map((r) => [r.label, r.value]));
    expect(rows).toEqual({
      Visibility: 'Public: anyone can see it and its posts', Joining: 'Open', Posting: 'An admin approves members’ posts', Chat: 'Admins only', Members: '120', 'Waiting for approval': '4'
    });
  });

  it('shows unknown or missing values as they are', () => {
    const rows = Object.fromEntries(groupPolicies({ visibility: 'private', posting_policy: 'later' }).map((r) => [r.label, r.value]));
    expect(rows.Visibility).toBe('Private: members only');
    expect(rows.Posting).toBe('later');
    expect(rows.Chat).toBe('—');
    expect(rows.Members).toBe('—');
  });
});
