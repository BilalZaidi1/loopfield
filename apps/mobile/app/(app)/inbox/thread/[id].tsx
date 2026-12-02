import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, View } from 'react-native';
import { router, Stack, useFocusEffect, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Banner, ErrorState, LoadingState, Txt } from '@/components/ui';
import { useSuspended } from '@/components/Notices';
import { chatApi } from '@/chat/api';
import { lastSeqFromOthers, sameRun, threadReplies } from '@/chat/merge';
import { useConversationStore } from '@/chat/store';
import type { ChatMessage } from '@/chat/types';
import { setViewingConversation } from '@/notifications/push';
import { useSession } from '@/state/session';
import { useLayout } from '@/theme/layout';
import { spacing, usePalette } from '@/theme/tokens';
import { chatName, SendBlockNote, TypingRow, useChatMedia } from '@/features/chat/ChatBits';
import { Composer, type ComposerHandle } from '@/features/chat/Composer';
import { MessageBubble } from '@/features/chat/MessageBubble';
import { useChatActions } from '@/features/chat/useChatActions';

/** A message's thread: the first message, then its replies; replies notify the people in the thread. */
export default function ThreadScreen() {
  const { id, conversation } = useLocalSearchParams<{ id: string; conversation: string }>();
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const { width, contentMax } = useLayout();
  const { userId } = useSession();
  const me = userId ?? '';
  const suspended = useSuspended();
  const focused = useIsFocused();
  const composer = useRef<ComposerHandle>(null);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [voiceSpeed, setVoiceSpeed] = useState(1);

  const info = useQuery({ queryKey: ['chat_conversation', conversation], enabled: Boolean(conversation && userId), queryFn: () => chatApi.conversation(conversation!) });
  const { store, snap } = useConversationStore(conversation, userId);
  const thread = useQuery({ queryKey: ['chat_thread', id], enabled: Boolean(store && id), queryFn: () => store!.loadThread(id!) });
  const media = useChatMedia(info.data);
  const isGroup = info.data?.kind === 'group';

  const root = (id && snap?.state.byId[id]) || thread.data?.messages.find((m) => m.id === id) || null;
  const rootInStore = Boolean(id && snap?.state.byId[id]);
  const replies = useMemo(() => (snap && id ? threadReplies(snap.state, id) : []), [snap, id]);
  const canSend = Boolean(info.data && !info.data.send_block && !suspended && root && !root.deleted);

  // The first message lives outside the loaded timeline: refresh it when the chat changes.
  const cursor = snap?.state.cursor ?? 0;
  useEffect(() => {
    if (!rootInStore && cursor && thread.data) void thread.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follow the chat's version only
  }, [cursor, rootInStore]);

  useFocusEffect(
    useCallback(() => {
      if (!conversation) return;
      setViewingConversation(conversation);
      store?.markRead();
      return () => setViewingConversation(null);
    }, [conversation, store])
  );
  const lastOther = snap ? lastSeqFromOthers(snap.state, me) : 0;
  useEffect(() => {
    if (focused && lastOther) store?.markRead();
  }, [focused, lastOther, store]);

  const actions = useChatActions({
    store,
    info: info.data,
    me,
    canSend,
    onReply: (m) => {
      setEditing(null);
      setReplyTo(m);
      composer.current?.focus();
    },
    onEdit: (m) => {
      setReplyTo(null);
      setEditing(m);
    }
  });

  const listWidth = Math.min(width, contentMax) - spacing.lg * 2;
  const people = snap?.state.people ?? {};
  const openProfile = useCallback((u: string) => router.push({ pathname: '/profile/[id]', params: { id: u } }), []);
  const data = useMemo(() => [...replies].reverse(), [replies]);

  const bubble = (m: ChatMessage, above?: ChatMessage, below?: ChatMessage) => (
    <MessageBubble
      m={m}
      me={me}
      people={people}
      isGroup={isGroup}
      joinedAbove={sameRun(above, m)}
      joinedBelow={sameRun(m, below)}
      width={listWidth}
      showThreadSummary={false}
      voiceSpeed={voiceSpeed}
      onVoiceSpeed={setVoiceSpeed}
      onLongPress={actions.open}
      onReact={actions.react}
      onReactionsInfo={actions.showReactions}
      onRetry={actions.retry}
      onProfile={openProfile}
    />
  );

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: p.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={90}>
      <Stack.Screen options={{ title: info.data ? `Thread · ${chatName(info.data)}` : 'Thread' }} />
      {thread.isLoading || !snap ? (
        <LoadingState label="Loading thread…" variant="spinner" />
      ) : thread.error && !root ? (
        <ErrorState error={thread.error} title="This thread could not be opened" onRetry={() => void thread.refetch()} />
      ) : (
        <FlatList
          inverted
          data={data}
          keyExtractor={(m) => m.client_id ?? m.id}
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.md, width: '100%', maxWidth: contentMax, alignSelf: 'center' }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          ListFooterComponent={
            root ? (
              <View style={{ gap: spacing.sm, paddingBottom: spacing.sm }}>
                {bubble(root)}
                <View style={{ height: 1, backgroundColor: p.border, marginTop: spacing.sm }} />
                <Txt variant="micro" color="textMuted">
                  {replies.length ? `${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}` : 'No replies yet. Replies notify the people in this thread.'}
                </Txt>
              </View>
            ) : undefined
          }
          renderItem={({ item, index }) => bubble(item, data[index + 1], data[index - 1])}
        />
      )}
      <TypingRow typing={info.data?.typing ? snap?.typing ?? [] : []} people={people} />
      <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.xs, paddingBottom: Math.max(insets.bottom, spacing.md), backgroundColor: p.bg, width: '100%', maxWidth: contentMax, alignSelf: 'center' }}>
        {info.data && store ? (
          root?.deleted ? (
            <Banner tone="info" text="The first message of this thread was deleted, so no new replies can be added." />
          ) : canSend ? (
            <Composer
              ref={composer}
              store={store}
              info={info.data}
              me={me}
              people={people}
              threadRoot={id}
              replyTo={replyTo}
              onCancelReply={() => setReplyTo(null)}
              editing={editing}
              onCancelEdit={() => setEditing(null)}
              media={media}
              placeholder="Reply in thread"
            />
          ) : (
            <SendBlockNote info={info.data} suspended={suspended} />
          )
        ) : null}
      </View>
      {actions.sheets}
    </KeyboardAvoidingView>
  );
}
