import { useMemo, useState } from 'react';
import { Stack } from 'expo-router';
import { EmptyState, ErrorState, LoadingState, Screen, Txt } from '@/components/ui';
import { useInbox } from '@/chat/inbox';
import { splitInbox } from '@/chat/list';
import type { InboxItem } from '@/chat/types';
import { ChatList, ChatOptionsSheet } from '@/features/chat/ChatList';
import { useSession } from '@/state/session';

/**
 * Message requests: replies to your stories from people the DM rule would not have let message you (by
 * default, anyone who isn't a mutual follower). Open one to accept it, delete it or block them; replying
 * accepts it. Until then they can't send more, and they aren't told whether you've read it.
 */
export default function Requests() {
  const { userId } = useSession();
  const inbox = useInbox();
  const [options, setOptions] = useState<InboxItem | null>(null);
  const requests = useMemo(() => splitInbox(inbox.data ?? []).requests, [inbox.data]);

  return (
    <Screen onRefresh={() => void inbox.refetch()} refreshing={inbox.isRefetching}>
      <Stack.Screen options={{ title: 'Requests' }} />
      {inbox.isLoading ? (
        <LoadingState />
      ) : inbox.error ? (
        <ErrorState error={inbox.error} onRetry={() => void inbox.refetch()} />
      ) : requests.length ? (
        <>
          <ChatList items={requests} me={userId} onOptions={setOptions} />
          <Txt variant="caption" color="textMuted">
            {'Open a request to accept it, delete it or block. People who send a request can’t send more until you answer, and aren’t told when you read it.'}
          </Txt>
        </>
      ) : (
        <EmptyState icon="mail" title="No requests" body="When someone who isn’t a mutual follower replies to your story, their reply waits here for you." />
      )}
      <ChatOptionsSheet c={options} onClose={() => setOptions(null)} />
    </Screen>
  );
}
