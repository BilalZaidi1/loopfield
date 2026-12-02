import { Pressable, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { Avatar, Banner, Txt } from '@/components/ui';
import { PausedNote, SuspendedNotice } from '@/components/Notices';
import { ClubLogo } from '@/features/clubs/ClubBits';
import type { ClubTone } from '@/features/clubs/api';
import { useSignedUrl } from '@/features/social/media';
import { useAppConfig } from '@/lib/appConfig';
import { rpc } from '@/lib/api';
import type { ChatPerson, ConversationInfo, InboxItem } from '@/chat/types';
import { spacing, usePalette } from '@/theme/tokens';

/** A chat's picture: the other runner, or the group's logo. */
export function ChatAvatar({ item, size = 48, ring }: { item: Pick<InboxItem, 'kind' | 'other' | 'group'>; size?: number; ring?: boolean }) {
  const url = useSignedUrl('avatars', item.kind === 'dm' ? item.other?.avatar_path : null);
  if (item.kind === 'group' && item.group) {
    return <ClubLogo club={{ id: item.group.id, name: item.group.name, avatar_path: item.group.avatar_path, tone: (item.group.tone as ClubTone | null) ?? null }} size={size} />;
  }
  return <Avatar name={item.other?.name ?? 'Runner'} uri={url.data} size={size} ring={ring} />;
}

export function chatName(info: Pick<ConversationInfo, 'kind' | 'other' | 'group'> | null | undefined): string {
  if (!info) return 'Chat';
  return info.kind === 'group' ? info.group?.name ?? 'Group chat' : info.other?.name ?? 'Runner';
}

/** Header title: picture, name and a short line; opens the chat's details. */
export function ChatTitle({ info, onPress }: { info: ConversationInfo; onPress: () => void }) {
  const name = chatName(info);
  const line = info.kind === 'group' ? `${info.members.length} ${info.members.length === 1 ? 'member' : 'members'}` : info.other?.handle ? `@${info.other.handle}` : '';
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${name}. Chat details`} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
      <ChatAvatar item={info} size={36} />
      <View style={{ flex: 1 }}>
        <Txt variant="heading" numberOfLines={1} accessibilityRole="header">{name}</Txt>
        {line ? <Txt variant="micro" color="textMuted" numberOfLines={1}>{line}</Txt> : null}
      </View>
    </Pressable>
  );
}

/** What the runner can send now: false shows a note instead of the message bar. */
export function useChatMedia(info: ConversationInfo | undefined) {
  const { settings } = useAppConfig();
  const on = settings.enabled;
  return {
    photos: Boolean(info?.media.photos && on.chat_media_enabled && on.photo_uploads_enabled),
    videos: Boolean(info?.media.videos && on.chat_media_enabled),
    voice: Boolean(info?.media.voice && on.chat_voice_enabled)
  };
}

/** The note in place of the message bar when sending is not possible. */
export function SendBlockNote({ info, suspended }: { info: ConversationInfo; suspended: boolean }) {
  const qc = useQueryClient();
  if (suspended) return <SuspendedNotice what="message" compact />;
  switch (info.send_block) {
    case 'messaging_suspended':
      return <PausedNote feature="messaging_enabled" />;
    case 'blocked':
      return info.other?.blocked_by_me ? (
        <Banner
          tone="info"
          text="You blocked this runner, so neither of you can send messages."
          action={{
            label: 'Unblock',
            onPress: () =>
              void rpc('unblock_user', { p_target: info.other!.id }).then(() => {
                void qc.invalidateQueries({ queryKey: ['chat_conversation', info.id] });
                void qc.invalidateQueries({ queryKey: ['chat_inbox'] });
              })
          }}
        />
      ) : (
        <Banner tone="info" text="You can no longer message this runner." />
      );
    case 'closed':
      return <Banner tone="info" text={info.kind === 'group' ? 'This group has closed. You can still read the chat.' : 'This chat is closed. Messages can no longer be sent.'} />;
    case 'unavailable':
      return <Banner tone="info" text="This runner’s account is not available, so messages cannot be sent." />;
    case 'forbidden':
      return <Banner tone="info" text="You are no longer in this chat." />;
    default:
      return null;
  }
}

/** "Ana is typing…" (only from people who share typing; the viewer shares theirs too). */
export function TypingRow({ typing, people }: { typing: string[]; people: Record<string, ChatPerson> }) {
  const p = usePalette();
  if (!typing.length) return null;
  const names = typing.map((u) => people[u]?.name?.split(/\s+/)[0] ?? 'Someone');
  const text = names.length === 1 ? `${names[0]} is typing…` : names.length === 2 ? `${names[0]} and ${names[1]} are typing…` : 'Several people are typing…';
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.lg, paddingVertical: 2 }} accessibilityLiveRegion="polite">
      <View style={{ flexDirection: 'row', gap: 3 }} accessible={false}>
        {[0, 1, 2].map((i) => <View key={i} style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: p.textSubtle }} />)}
      </View>
      <Txt variant="caption" color="textMuted">{text}</Txt>
    </View>
  );
}

export function DayDivider({ label }: { label: string }) {
  return (
    <View style={{ alignItems: 'center', paddingVertical: spacing.sm }} accessible accessibilityRole="header">
      <Txt variant="micro" color="textMuted">{label}</Txt>
    </View>
  );
}

export function UnreadDivider() {
  const p = usePalette();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm }} accessible accessibilityLabel="New messages below">
      <View style={{ flex: 1, height: 1, backgroundColor: p.primary }} />
      <Txt variant="micro" color="primary">New messages</Txt>
      <View style={{ flex: 1, height: 1, backgroundColor: p.primary }} />
    </View>
  );
}
