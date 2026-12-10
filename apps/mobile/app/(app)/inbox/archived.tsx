import { useMemo, useState } from 'react';
import { Stack } from 'expo-router';
import { EmptyState, ErrorState, LoadingState, Screen, Txt } from '@/components/ui';
import { useInbox } from '@/chat/inbox';
import { splitInbox } from '@/chat/list';
import type { InboxItem } from '@/chat/types';
import { ChatList, ChatOptionsSheet } from '@/features/chat/ChatList';
import { useSession } from '@/state/session';

/** Archived chats: they stay here when new messages arrive, until moved back. */
export default function ArchivedChats() {
  const { userId } = useSession();
  const inbox = useInbox();
  const [options, setOptions] = useState<InboxItem | null>(null);
  const archived = useMemo(() => splitInbox(inbox.data ?? []).archived, [inbox.data]);

  return (
    <Screen onRefresh={() => void inbox.refetch()} refreshing={inbox.isRefetching}>
      <Stack.Screen options={{ title: 'Archived' }} />
      {inbox.isLoading ? (
        <LoadingState />
      ) : inbox.error ? (
        <ErrorState error={inbox.error} onRetry={() => void inbox.refetch()} />
      ) : archived.length ? (
        <>
          <ChatList items={archived} me={userId} onOptions={setOptions} />
          <Txt variant="caption" color="textMuted">
            Archived chats stay here when new messages arrive, and still notify you unless muted. Swipe a chat left, or press and hold it, to move it back.
          </Txt>
        </>
      ) : (
        <EmptyState icon="archive" title="No archived chats" body="Swipe a chat left in Messages, or press and hold it, to archive it. It moves here and stays until you move it back." />
      )}
      <ChatOptionsSheet c={options} onClose={() => setOptions(null)} />
    </Screen>
  );
}
