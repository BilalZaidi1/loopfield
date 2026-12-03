import { useMemo, useState } from 'react';
import { router } from 'expo-router';
import { Banner, EmptyState, ErrorState, IconButton, ListGroup, LoadingState, OfflineBanner, Row, Screen, TextField, Txt } from '@/components/ui';
import { PausedNote, SuspendedNotice, useSuspended } from '@/components/Notices';
import { TopBar } from '@/components/TopBar';
import { useFeature } from '@/lib/appConfig';
import { useInbox } from '@/chat/inbox';
import { matchesChat, splitInbox } from '@/chat/list';
import type { InboxItem } from '@/chat/types';
import { ChatList, ChatOptionsSheet } from '@/features/chat/ChatList';
import { useSession } from '@/state/session';

/**
 * S11 Messages (a main tab): one-to-one chats and group chats, newest first, with unread counts. Message
 * requests (story replies the DM rule would not have allowed) sit behind the Requests row, above Archived;
 * swipe a chat or press and hold it to archive, mute, delete or clear it.
 */
export default function Messages() {
  const { userId, settings } = useSession();
  const chatOn = useFeature('messaging_enabled');
  const suspended = useSuspended();
  const inbox = useInbox();
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<InboxItem | null>(null);
  const all = useMemo(() => inbox.data ?? [], [inbox.data]);
  const { main, archived, archivedUnread, requests, requestsUnread } = useMemo(() => splitInbox(all), [all]);
  // Search looks through archived chats too (requests stay behind their row).
  const list = useMemo(() => (query.trim() ? all.filter((c) => c.request !== 'incoming' && matchesChat(c, query)) : main), [all, main, query]);
  const newMessage = () => router.push({ pathname: '/connections', params: { tab: 'following' } });
  const folders = !query.trim() && (requests.length || archived.length) ? (
    <ListGroup>
      {requests.length ? (
        <Row
          icon="mail"
          title="Requests"
          subtitle={requestsUnread ? `${requestsUnread} new` : 'Replies to your stories from people you haven’t chatted with'}
          value={String(requests.length)}
          accessibilityLabel={`Requests, ${requests.length} ${requests.length === 1 ? 'request' : 'requests'}${requestsUnread ? `, ${requestsUnread} new` : ''}`}
          onPress={() => router.push('/inbox/requests')}
        />
      ) : null}
      {archived.length ? (
        <Row
          icon="archive"
          title="Archived"
          subtitle={archivedUnread ? `${archivedUnread} with new messages` : null}
          value={String(archived.length)}
          accessibilityLabel={`Archived, ${archived.length} ${archived.length === 1 ? 'chat' : 'chats'}${archivedUnread ? `, ${archivedUnread} with new messages` : ''}`}
          onPress={() => router.push('/inbox/archived')}
        />
      ) : null}
    </ListGroup>
  ) : null;

  return (
    <Screen onRefresh={() => void inbox.refetch()} refreshing={inbox.isRefetching}>
      <TopBar title="Messages" actions={<IconButton icon="edit" label="New message" onPress={newMessage} />} />
      <OfflineBanner />
      {!chatOn ? <PausedNote feature="messaging_enabled" /> : suspended ? <SuspendedNotice what="message" /> : null}
      {settings?.messages_from === 'nobody' ? <Banner tone="info" text="You do not accept new messages or story replies. Change this in Privacy settings." /> : null}
      {all.length > 6 ? <TextField label="Search chats" labelHidden placeholder="Search chats" value={query} onChangeText={setQuery} autoCapitalize="none" /> : null}
      {inbox.isLoading ? (
        <LoadingState />
      ) : inbox.error ? (
        <ErrorState error={inbox.error} onRetry={() => void inbox.refetch()} />
      ) : list.length ? (
        <>
          {folders}
          <ChatList items={list} me={userId} onOptions={setOptions} />
        </>
      ) : query ? (
        <Txt color="textMuted">No chats match “{query.trim()}”.</Txt>
      ) : (
        <>
          {folders}
          <EmptyState
            icon="chat"
            title={archived.length || requests.length ? 'No other chats' : 'No messages yet'}
            body={archived.length || requests.length ? 'Your other chats are in Requests or Archived. New chats show here.' : 'Message a runner from their profile, reply to a story, or open a group’s chat. By default only mutual followers can message each other.'}
            action={{ label: 'Find people you follow', onPress: newMessage }}
          />
        </>
      )}
      {list.length ? <Txt variant="caption" color="textMuted">Swipe a chat left, or press and hold it, to archive, mute or delete it. Notifications never include message text.</Txt> : null}
      <ChatOptionsSheet c={options} onClose={() => setOptions(null)} />
    </Screen>
  );
}
