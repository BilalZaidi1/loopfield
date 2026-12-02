jest.mock('expo-notifications', () => ({ setNotificationHandler: jest.fn(), AndroidImportance: { DEFAULT: 3 } }));
jest.mock('@/lib/supabase', () => ({ supabase: jest.fn() }));

import { isViewingConversation, routeForNotification, viewConversation } from '@/notifications/push';

describe('notification routing', () => {
  const n = (kind: string, object_type: string | null, object_id: string | null, data: Record<string, unknown> = {}) => ({ kind, object_type, object_id, data });

  it('routes social objects to their screens', () => {
    expect(routeForNotification(n('comment', 'post', 'p1'))).toEqual({ pathname: '/post/[id]', params: { id: 'p1' } });
    expect(routeForNotification(n('follow_request', 'profile', 'u1'))).toBe('/connections');
    expect(routeForNotification(n('follow_accepted', 'profile', 'u1'))).toEqual({ pathname: '/profile/[id]', params: { id: 'u1' } });
  });

  it('routes chat notifications to the chat without exposing content', () => {
    expect(routeForNotification(n('message', 'conversation', 'c1'))).toEqual({ pathname: '/inbox/[id]', params: { id: 'c1' } });
    expect(routeForNotification(n('group_message', 'conversation', 'c2'))).toEqual({ pathname: '/inbox/[id]', params: { id: 'c2' } });
    expect(routeForNotification(n('chat_mention', 'conversation', 'c2', { conversation_id: 'c2' }))).toEqual({ pathname: '/inbox/[id]', params: { id: 'c2' } });
    expect(routeForNotification(n('message', 'conversation', null))).toBe('/inbox');
  });

  it('routes digests, club requests, exports and decisions', () => {
    expect(routeForNotification(n('territory_digest', 'digest', null))).toBe('/map');
    expect(routeForNotification(n('title_digest', 'digest', null))).toBe('/routes');
    expect(routeForNotification(n('club_join_request', 'club', 'k1'))).toEqual({ pathname: '/club/[id]/organizer', params: { id: 'k1' } });
    expect(routeForNotification(n('export_ready', 'data_export', 'e1'))).toBe('/settings/account');
    expect(routeForNotification(n('appeal_decided', 'integrity_case', 'i1'))).toBe('/appeals');
    expect(routeForNotification(n('route_decided', 'route_proposal', 'r1'))).toBe('/proposals');
    expect(routeForNotification(n('unknown', null, null))).toBe('/notifications');
  });
});

describe('chats on screen', () => {
  it('a thread over its chat keeps the chat counted as open until both close', () => {
    const chat = viewConversation('c1');
    const thread = viewConversation('c1');
    chat();
    expect(isViewingConversation('c1')).toBe(true);
    thread();
    thread();
    expect(isViewingConversation('c1')).toBe(false);
  });
});
