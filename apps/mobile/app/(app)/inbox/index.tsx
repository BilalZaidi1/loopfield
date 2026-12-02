import { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { router, Stack } from 'expo-router';
import { Banner, EmptyState, ErrorState, IconButton, ListGroup, LoadingState, Screen, TextField, Txt } from '@/components/ui';
import { Icon } from '@/components/icons';
import { PausedNote, SuspendedNotice, useSuspended } from '@/components/Notices';
import { useFeature } from '@/lib/appConfig';
import { fmtRelative } from '@/lib/format';
import { useInbox } from '@/chat/inbox';
import { inboxLine } from '@/chat/format';
import type { InboxItem } from '@/chat/types';
import { ChatAvatar } from '@/features/chat/ChatBits';
import { useSession } from '@/state/session';
import { radius, spacing, usePalette } from '@/theme/tokens';

function itemName(c: InboxItem): string {
  return c.kind === 'group' ? c.group?.name ?? 'Group chat' : c.other?.name ?? 'Runner';
}

function ChatRow({ c, me }: { c: InboxItem; me: string | null }) {
  const p = usePalette();
  const name = itemName(c);
  const line = inboxLine(c, me);
  const unread = c.unread > 0;
  const label = [
    name,
    c.kind === 'group' ? 'group chat' : null,
    unread ? `${c.unread} unread${c.mentioned ? ', you were mentioned' : ''}` : null,
    c.muted ? 'muted' : null,
    c.closed ? 'closed' : null,
    line,
    fmtRelative(c.last_at)
  ].filter(Boolean).join(', ');
  return (
    <Pressable
      onPress={() => router.push({ pathname: '/inbox/[id]', params: { id: c.id } })}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md, borderBottomWidth: 1, borderColor: p.border, opacity: pressed ? 0.6 : 1 })}>
      <ChatAvatar item={c} size={52} ring={unread && !c.muted} />
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
          <Txt variant={unread ? 'heading' : 'bodyStrong'} numberOfLines={1} style={{ flexShrink: 1 }}>{name}</Txt>
          {c.muted ? <Icon name="volume-off" size={14} color={p.textSubtle} /> : null}
          {c.kind === 'group' ? <Icon name="clubs" size={14} color={p.textSubtle} /> : null}
          <View style={{ flex: 1 }} />
          <Txt variant="micro" color={unread ? 'primary' : 'textSubtle'}>{fmtRelative(c.last_at)}</Txt>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <Txt variant="caption" color={unread ? 'text' : 'textMuted'} numberOfLines={2} style={{ flex: 1 }}>
            {c.closed ? `Closed · ${line}` : line}
          </Txt>
          {c.mentioned && unread ? (
            <View style={{ minWidth: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: p.primaryFill }}>
              <Txt variant="micro" style={{ color: p.primaryText }}>@</Txt>
            </View>
          ) : null}
          {unread ? (
            <View style={{ minWidth: 22, height: 22, paddingHorizontal: 6, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: c.muted ? p.surfaceSunken : p.orange }}>
              <Txt variant="micro" style={{ color: c.muted ? p.textMuted : '#121318' }}>{c.unread > 99 ? '99+' : String(c.unread)}</Txt>
            </View>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

/** S11 Messages — one-to-one chats and group chats, newest first, with unread counts. */
export default function Inbox() {
  const { userId, settings } = useSession();
  const chatOn = useFeature('messaging_enabled');
  const suspended = useSuspended();
  const inbox = useInbox();
  const [query, setQuery] = useState('');
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = inbox.data ?? [];
    if (!q) return all;
    return all.filter((c) => itemName(c).toLowerCase().includes(q) || (c.other?.handle ?? '').toLowerCase().includes(q));
  }, [inbox.data, query]);
  const newMessage = () => router.push({ pathname: '/connections', params: { tab: 'following' } });

  return (
    <Screen onRefresh={() => void inbox.refetch()} refreshing={inbox.isRefetching}>
      <Stack.Screen options={{ title: 'Messages', headerRight: () => <IconButton icon="edit" label="New message" onPress={newMessage} /> }} />
      {!chatOn ? <PausedNote feature="messaging_enabled" /> : suspended ? <SuspendedNotice what="message" /> : null}
      {settings?.messages_from === 'nobody' ? <Banner tone="info" text="You do not accept new messages. Change this in Privacy settings." /> : null}
      {(inbox.data?.length ?? 0) > 6 ? <TextField label="Search chats" labelHidden placeholder="Search chats" value={query} onChangeText={setQuery} autoCapitalize="none" /> : null}
      {inbox.isLoading ? (
        <LoadingState />
      ) : inbox.error ? (
        <ErrorState error={inbox.error} onRetry={() => void inbox.refetch()} />
      ) : list.length ? (
        <ListGroup>
          {list.map((c) => <ChatRow key={c.id} c={c} me={userId} />)}
        </ListGroup>
      ) : query ? (
        <Txt color="textMuted">No chats match “{query.trim()}”.</Txt>
      ) : (
        <EmptyState
          icon="chat"
          title="No messages yet"
          body="Message a runner from their profile, or open a group’s chat. By default only mutual followers can message each other."
          action={{ label: 'Find people you follow', onPress: newMessage }}
        />
      )}
      {list.length ? <Txt variant="caption" color="textMuted">Notifications never include message text. Group chats appear here for groups you are in.</Txt> : null}
    </Screen>
  );
}
