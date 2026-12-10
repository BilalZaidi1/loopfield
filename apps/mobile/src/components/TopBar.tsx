import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { rpc } from '@/lib/api';
import { useSession } from '@/state/session';
import { useSignedUrl } from '@/features/social/media';
import { spacing, TOUCH } from '@/theme/tokens';
import { Avatar, IconButton, Txt } from './ui';

export interface BadgeCounts {
  notifications: number;
  /** Chats with unread messages (chat is counted apart from the bell). */
  messages: number;
  follow_requests: number;
  club_invites: number;
}

export function useBadgeCounts() {
  const { userId } = useSession();
  return useQuery({ queryKey: ['badge_counts', userId], enabled: Boolean(userId), refetchInterval: 60_000, queryFn: () => rpc<BadgeCounts>('badge_counts') });
}

/**
 * Header for the main tabs: large title on the left; the tab's own buttons, then your picture (the profile
 * menu holds settings) on the right. Messages is a tab, so no header carries a chat button.
 */
export function TopBar({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  const { profile } = useSession();
  const avatar = useSignedUrl('avatars', profile?.avatar_path);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minHeight: 56 }}>
      <View style={{ flex: 1, gap: 2 }}>
        {subtitle ? <Txt variant="label" color="textMuted" numberOfLines={1}>{subtitle}</Txt> : null}
        <Txt variant="title" numberOfLines={1}>{title}</Txt>
      </View>
      {actions}
      <Pressable onPress={() => router.push('/me')} accessibilityRole="button" accessibilityLabel="Your profile and settings" hitSlop={4} style={({ pressed }) => ({ minHeight: TOUCH, minWidth: TOUCH, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.7 : 1 })}>
        <Avatar name={profile?.display_name ?? 'You'} uri={avatar.data} size={36} ring />
      </Pressable>
    </View>
  );
}

/** Home's buttons: search for people, your groups (with invitations) and notifications. */
export function HomeActions() {
  const badges = useBadgeCounts();
  const unread = (badges.data?.notifications ?? 0) + (badges.data?.follow_requests ?? 0);
  return (
    <>
      <IconButton icon="search" label="Search for people" onPress={() => router.push('/discover')} />
      <IconButton icon="clubs" label="Groups" count={badges.data?.club_invites ?? 0} onPress={() => router.push('/clubs')} />
      <IconButton icon="bell" label="Notifications" count={unread} onPress={() => router.push('/notifications')} />
    </>
  );
}
