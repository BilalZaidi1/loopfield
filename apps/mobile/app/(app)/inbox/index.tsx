import { useMemo, useState } from 'react';
import { router, Stack } from 'expo-router';
import { Banner, EmptyState, ErrorState, IconButton, ListGroup, LoadingState, Row, Screen, TextField, Txt } from '@/components/ui';
import { PausedNote, SuspendedNotice, useSuspended } from '@/components/Notices';
import { useFeature } from '@/lib/appConfig';
import { useInbox } from '@/chat/inbox';
import { matchesChat, splitInbox } from '@/chat/list';
import type { InboxItem } from '@/chat/types';
import { ChatList, ChatOptionsSheet } from '@/features/chat/ChatList';
import { useSession } from '@/state/session';

/**
 * S11 Messages — one-to-one chats and group chats, newest first, with unread counts. Archived chats sit
 * behind the Archived row; swipe a chat or press and hold it to archive, mute, delete or clear it.
 */
export default function Inbox() {
  const { userId, settings } = useSession();
  const chatOn = useFeature('messaging_enabled');
  const suspended = useSuspended();
  const inbox = useInbox();
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<InboxItem | null>(null);
  const all = useMemo(() => inbox.data ?? [], [inbox.data]);
  const { main, archived, archivedUnread } = useMemo(() => splitInbox(all), [all]);
  // Search looks through archived chats too.
  const list = useMemo(() => (query.trim() ? all.filter((c) => matchesChat(c, query)) : main), [all, main, query]);
  const newMessage = () => router.push({ pathname: '/connections', params: { tab: 'following' } });
  const archivedRow = !query.trim() && archived.length ? (
    <ListGroup>
      <Row
        icon="archive"
        title="Archived"
        subtitle={archivedUnread ? `${archivedUnread} with new messages` : null}
        value={String(archived.length)}
        accessibilityLabel={`Archived, ${archived.length} ${archived.length === 1 ? 'chat' : 'chats'}${archivedUnread ? `, ${archivedUnread} with new messages` : ''}`}
        onPress={() => router.push('/inbox/archived')}
      />
    </ListGroup>
  ) : null;

  return (
    <Screen onRefresh={() => void inbox.refetch()} refreshing={inbox.isRefetching}>
      <Stack.Screen options={{ title: 'Messages', headerRight: () => <IconButton icon="edit" label="New message" onPress={newMessage} /> }} />
      {!chatOn ? <PausedNote feature="messaging_enabled" /> : suspended ? <SuspendedNotice what="message" /> : null}
      {settings?.messages_from === 'nobody' ? <Banner tone="info" text="You do not accept new messages. Change this in Privacy settings." /> : null}
      {all.length > 6 ? <TextField label="Search chats" labelHidden placeholder="Search chats" value={query} onChangeText={setQuery} autoCapitalize="none" /> : null}
      {inbox.isLoading ? (
        <LoadingState />
      ) : inbox.error ? (
        <ErrorState error={inbox.error} onRetry={() => void inbox.refetch()} />
      ) : list.length ? (
        <>
          {archivedRow}
          <ChatList items={list} me={userId} onOptions={setOptions} />
        </>
      ) : query ? (
        <Txt color="textMuted">No chats match “{query.trim()}”.</Txt>
      ) : (
        <>
          {archivedRow}
          <EmptyState
            icon="chat"
            title={archived.length ? 'No other chats' : 'No messages yet'}
            body={archived.length ? 'Your other chats are in Archived. New chats show here.' : 'Message a runner from their profile, or open a group’s chat. By default only mutual followers can message each other.'}
            action={{ label: 'Find people you follow', onPress: newMessage }}
          />
        </>
      )}
      {list.length ? <Txt variant="caption" color="textMuted">Swipe a chat left, or press and hold it, to archive, mute or delete it. Notifications never include message text.</Txt> : null}
      <ChatOptionsSheet c={options} onClose={() => setOptions(null)} />
    </Screen>
  );
}
