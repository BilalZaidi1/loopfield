import { firstUnseenIndex, nextAuthor, orderStoriesRow, previousAuthor, storyAge } from '@/features/stories/order';
import {
  DEFAULT_SWITCHES, STICKER_SCALE, clampCenter, clampScale, defaultPlacement, effectiveSwitches, stickerAvailability, stickerBaseSize, stickerStats, type StickerRun
} from '@/features/stories/sticker';
import type { StoryRowItem } from '@/features/stories/types';
import { PROGRESS_CARDS, PROGRESS_TAIL } from '@/features/progress/cards';
import { GO_TAB, MAIN_TABS, TAB_ICONS, tabBadge } from '@/navigation/tabs';
import { homeFeedDefault } from '@/features/social/homeFeed';
import { columnHeight, controlsLayout } from '@/features/map/controlsLayout';
import { presentNotification, type NotificationLike } from '@/notifications/present';
import { routeForNotification } from '@/notifications/push';

jest.mock('expo-notifications', () => ({ setNotificationHandler: jest.fn(), AndroidImportance: { DEFAULT: 3 } }));
jest.mock('@/lib/supabase', () => ({ supabase: jest.fn() }));

const row = (author_id: string, extra: Partial<StoryRowItem> = {}): StoryRowItem => ({
  author_id, handle: author_id, display_name: author_id.toUpperCase(), avatar_path: null, story_count: 1, unseen_count: 0, newest_at: '2026-12-03T10:00:00Z', is_me: false, ...extra
});

describe('the stories row', () => {
  it('puts your own story first, then unseen, then the newest', () => {
    const order = orderStoriesRow([
      row('seen-new', { newest_at: '2026-12-03T12:00:00Z' }),
      row('unseen-old', { unseen_count: 2, newest_at: '2026-12-03T08:00:00Z' }),
      row('me', { is_me: true, newest_at: '2026-12-03T07:00:00Z' }),
      row('unseen-new', { unseen_count: 1, newest_at: '2026-12-03T11:00:00Z' }),
      row('seen-old', { newest_at: '2026-12-03T09:00:00Z' })
    ]).map((r) => r.author_id);
    expect(order).toEqual(['me', 'unseen-new', 'unseen-old', 'seen-new', 'seen-old']);
  });

  it('moves people you just watched back with the seen ones, without waiting for the server', () => {
    const items = [row('a', { unseen_count: 1, newest_at: '2026-12-03T11:00:00Z' }), row('b', { unseen_count: 1, newest_at: '2026-12-03T10:00:00Z' }), row('c', { newest_at: '2026-12-03T12:00:00Z' })];
    const order = orderStoriesRow(items, new Set(['a']));
    expect(order.map((r) => r.author_id)).toEqual(['b', 'c', 'a']);
    expect(order.find((r) => r.author_id === 'a')!.unseen_count).toBe(0);
    // The input is left alone.
    expect(items[0]!.unseen_count).toBe(1);
  });

  it('opens someone at their first unseen story and walks the row with swipes', () => {
    expect(firstUnseenIndex([{ seen: true }, { seen: false }, { seen: false }])).toBe(1);
    expect(firstUnseenIndex([{ seen: true }, { seen: true }])).toBe(0);
    expect(firstUnseenIndex([])).toBe(0);
    const queue = ['a', 'b', 'c'];
    expect(nextAuthor(queue, 'a')).toBe('b');
    expect(nextAuthor(queue, 'c')).toBeNull();
    expect(nextAuthor(queue, 'me')).toBeNull();
    expect(previousAuthor(queue, 'b')).toBe('a');
    expect(previousAuthor(queue, 'a')).toBeNull();
  });

  it('says how long ago a story went up', () => {
    const now = Date.parse('2026-12-03T12:00:00Z');
    expect(storyAge('2026-12-03T11:59:40Z', now)).toBe('now');
    expect(storyAge('2026-12-03T11:15:00Z', now)).toBe('45m');
    expect(storyAge('2026-12-03T09:00:00Z', now)).toBe('3h');
    expect(storyAge('2026-12-03T12:05:00Z', now)).toBe('now');
  });
});

const run = (extra: Partial<StickerRun> = {}): StickerRun => ({
  distanceM: 5230, elapsedMs: 1_800_000, paceSecPerKm: 344, route: ['_p~iF~ps|U_ulLnnqC_mqNvxq`@'], cells: 12, avgHr: null, ...extra
});

describe('the run sticker', () => {
  it('starts with the map, pace and cells on and heart rate off', () => {
    expect(DEFAULT_SWITCHES).toEqual({ map: true, pace: true, cells: true, heartRate: false });
  });

  it('hides the heart rate switch when the phone has no heart rate for the run', () => {
    expect(stickerAvailability(run()).heartRate).toBe(false);
    expect(stickerAvailability(run({ avgHr: 0 })).heartRate).toBe(false);
    expect(stickerAvailability(run({ avgHr: Number.NaN })).heartRate).toBe(false);
    expect(stickerAvailability(run({ avgHr: 152 })).heartRate).toBe(true);
    // Even switched on, there is nothing to draw without data.
    const stats = stickerStats(run(), { ...DEFAULT_SWITCHES, heartRate: true }, 'metric').map((s) => s.key);
    expect(stats).not.toContain('heart_rate');
  });

  it('draws heart rate only when switched on for this story', () => {
    const r = run({ avgHr: 151.6 });
    expect(stickerStats(r, DEFAULT_SWITCHES, 'metric').map((s) => s.key)).not.toContain('heart_rate');
    const on = stickerStats(r, { ...DEFAULT_SWITCHES, heartRate: true }, 'metric');
    expect(on.find((s) => s.key === 'heart_rate')).toEqual({ key: 'heart_rate', label: 'Avg heart rate', value: '152 bpm' });
  });

  it('shows distance and time always, then pace and cells when on', () => {
    expect(stickerStats(run(), DEFAULT_SWITCHES, 'metric').map((s) => s.key)).toEqual(['distance', 'time', 'pace', 'cells']);
    expect(stickerStats(run(), { ...DEFAULT_SWITCHES, pace: false, cells: false }, 'metric').map((s) => s.key)).toEqual(['distance', 'time']);
    expect(stickerStats(run({ cells: null }), DEFAULT_SWITCHES, 'metric').map((s) => s.key)).toEqual(['distance', 'time', 'pace']);
    expect(stickerStats(run(), DEFAULT_SWITCHES, 'metric')[0]!.value).toBe('5.23 km');
  });

  it('falls back to numbers only when no route is left to show', () => {
    expect(stickerAvailability(run({ route: [] })).map).toBe(false);
    expect(stickerAvailability(run({ route: null })).map).toBe(false);
    expect(effectiveSwitches(DEFAULT_SWITCHES, run({ route: null })).map).toBe(false);
    expect(effectiveSwitches({ ...DEFAULT_SWITCHES, map: false }, run()).map).toBe(false);
    expect(effectiveSwitches(DEFAULT_SWITCHES, run()).map).toBe(true);
  });

  it('sizes the sticker by style and number of rows', () => {
    const map4 = stickerBaseSize(true, 4);
    const map5 = stickerBaseSize(true, 5);
    const numbers2 = stickerBaseSize(false, 2);
    expect(map4.w).toBe(220);
    expect(map5.h).toBeGreaterThan(map4.h);
    expect(numbers2.h).toBeLessThan(map4.h);
    expect(numbers2.w).toBeGreaterThan(numbers2.h);
  });

  it('keeps the sticker on the picture and its scale within bounds', () => {
    expect(clampScale(10)).toBe(STICKER_SCALE.max);
    expect(clampScale(0.1)).toBe(STICKER_SCALE.min);
    expect(clampScale(Number.NaN)).toBe(1);
    const base = { w: 200, h: 100 };
    const canvas = { w: 360, h: 640 };
    // A quarter of the sticker stays on the picture.
    expect(clampCenter(-500, 9999, 1, base, canvas)).toEqual({ x: 50, y: 615 });
    expect(clampCenter(180, 320, 1, base, canvas)).toEqual({ x: 180, y: 320 });
  });

  it('places a new sticker centred in the lower third, fitted to the picture', () => {
    const canvas = { w: 360, h: 640 };
    const base = stickerBaseSize(true, 4);
    const at = defaultPlacement(canvas, base);
    expect(at.x).toBe(180);
    expect(at.y).toBeGreaterThan(canvas.h / 2);
    expect(at.y + (base.h * at.scale) / 2).toBeLessThanOrEqual(canvas.h);
    expect(base.w * at.scale).toBeLessThanOrEqual(canvas.w * 0.7 + 0.001);
  });
});

describe('navigation', () => {
  it('has five tabs: Home, Progress, Go in the middle, Map and Messages', () => {
    expect(MAIN_TABS.map((t) => t.title)).toEqual(['Home', 'Progress', 'Go', 'Map', 'Messages']);
    expect(MAIN_TABS[2]!.name).toBe(GO_TAB);
    // Internal route names stay, so links and pushes keep working.
    expect(MAIN_TABS.map((t) => t.name)).toEqual(['home', 'progress', 'record', 'map', 'inbox']);
    expect(TAB_ICONS.inbox).toBe('chat');
  });

  it('badges Messages with unread chats only', () => {
    expect(tabBadge('inbox', { messages: 3 })).toBe(3);
    expect(tabBadge('inbox', { messages: -1 })).toBe(0);
    expect(tabBadge('inbox', null)).toBe(0);
    expect(tabBadge('home', { messages: 3 })).toBe(0);
  });

  it('lays Progress out as the plan orders it', () => {
    expect(PROGRESS_CARDS.map((c) => c.title)).toEqual(['This week', 'Your ground', 'Badges and rank', 'Leaderboard', 'Movement points', 'Season history', 'Goals and trends']);
    expect(PROGRESS_CARDS.map((c) => c.href)).toEqual(['/activities', '/map', '/achievements', '/leaderboard', '/points', '/seasons', '/goals']);
    expect(PROGRESS_TAIL).toEqual(['range', 'training', 'bests', 'history']);
  });

  it('opens Home on Discover while you follow nobody and belong to no group', () => {
    expect(homeFeedDefault({ following: 0, groups: 0, failed: false })).toBe('discover');
    expect(homeFeedDefault({ following: 2, groups: 0, failed: false })).toBe('following');
    expect(homeFeedDefault({ following: 0, groups: 1, failed: false })).toBe('following');
    expect(homeFeedDefault({ following: undefined, groups: 0, failed: false })).toBeNull();
    expect(homeFeedDefault({ following: undefined, groups: undefined, failed: true })).toBe('following');
  });
});

describe('the map controls', () => {
  it('sit just above the In view panel on phones', () => {
    const l = controlsLayout({ screenH: 760, insetTop: 47, sheetH: 240, buttons: 4, wide: false });
    expect(l.top).toBeNull();
    expect(l.bottom).toBe(252);
    expect(l.keyInPanel).toBe(false);
    expect(l.showColumn).toBe(true);
  });

  it('move Map key into the panel on a 640 pt phone, and step aside when the panel is expanded', () => {
    // A 640 pt phone less its tab bar.
    const collapsed = controlsLayout({ screenH: 591, insetTop: 20, sheetH: 240, buttons: 4, wide: false });
    expect(collapsed.keyInPanel).toBe(true);
    expect(collapsed.showColumn).toBe(true);
    const expanded = controlsLayout({ screenH: 591, insetTop: 20, sheetH: 560, buttons: 4, wide: false });
    expect(expanded.keyInPanel).toBe(true);
    expect(expanded.showColumn).toBe(false);
  });

  it('start from the top on wide screens, where the panel is a card at the side', () => {
    expect(controlsLayout({ screenH: 900, insetTop: 0, sheetH: 700, buttons: 4, wide: true })).toEqual({ top: 88, bottom: null, keyInPanel: false, showColumn: true });
    expect(columnHeight(0)).toBe(0);
    expect(columnHeight(2)).toBe(96);
  });
});

const n = (kind: string, extra: Partial<NotificationLike> = {}): NotificationLike => ({ category: 'club', kind, object_type: 'club', data: {}, actor: null, ...extra });

describe('group posting approval notices', () => {
  it('tells admins that posts are waiting, and opens the queue', () => {
    const shown = presentNotification(n('club_post_pending', { data: { club_name: 'Harbour Striders' } }), 'metric');
    expect(shown.title).toBe('Posts waiting in Harbour Striders');
    expect(routeForNotification({ kind: 'club_post_pending', object_type: 'club', object_id: 'c1' })).toEqual({ pathname: '/club/[id]/organizer', params: { id: 'c1' } });
  });

  it('tells the author a post was declined, with the reason when there is one', () => {
    expect(presentNotification(n('club_post_declined', { data: { club_name: 'Harbour Striders', reason: 'Off topic' } }), 'metric').body)
      .toBe('An admin of Harbour Striders didn’t approve your post: Off topic');
    expect(presentNotification(n('club_post_declined', { data: { club_name: 'Harbour Striders' } }), 'metric').body)
      .toBe('An admin of Harbour Striders didn’t approve your post.');
    expect(routeForNotification({ kind: 'club_post_declined', object_type: 'club', object_id: 'c1' })).toEqual({ pathname: '/club/[id]', params: { id: 'c1' } });
  });

  it('says group, never community', () => {
    expect(presentNotification(n('club_member_joined', { actor: { display_name: 'Sana' }, data: {} }), 'metric').title).toBe('Sana joined your group');
    expect(presentNotification(n('club_deleted', { data: {} }), 'metric').title).toBe('A group was deleted');
  });
});
