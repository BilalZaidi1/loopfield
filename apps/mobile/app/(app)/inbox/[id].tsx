import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Platform, View } from 'react-native';
import { router, Stack, useFocusEffect, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ErrorState, IconButton, LoadingState, Txt } from '@/components/ui';
import { useSuspended } from '@/components/Notices';
import { chatApi } from '@/chat/api';
import { dayLabel } from '@/chat/format';
import { dayKey, lastSeqFromOthers, sameRun, timeline } from '@/chat/merge';
import { forgetConversation, useConversationStore } from '@/chat/store';
import type { ChatMessage } from '@/chat/types';
import { ApiError } from '@/lib/api';
import { viewConversation } from '@/notifications/push';
import { useSession } from '@/state/session';
import { useLayout } from '@/theme/layout';
import { spacing, usePalette } from '@/theme/tokens';
import { ChatTitle, chatName, DayDivider, RequestCard, SendBlockNote, TypingRow, UnreadDivider, useChatMedia } from '@/features/chat/ChatBits';
import { Composer, type ComposerHandle } from '@/features/chat/Composer';
import { MessageBubble } from '@/features/chat/MessageBubble';
import { useChatActions } from '@/features/chat/useChatActions';

type Item =
  | { type: 'msg'; key: string; m: ChatMessage; joinedAbove: boolean; joinedBelow: boolean }
  | { type: 'day'; key: string; label: string }
  | { type: 'unread'; key: string };

/** S12 Chat — one runner or a group: messages, photos, videos, voice notes, reactions, replies and threads. */
export default function ChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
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
  const [unreadFrom, setUnreadFrom] = useState<number | null>(null);

  // While a message request waits for this runner, the header is read again now and then: replying accepts it.
  const info = useQuery({
    queryKey: ['chat_conversation', id],
    enabled: Boolean(id && userId),
    queryFn: () => chatApi.conversation(id!),
    refetchOnWindowFocus: true,
    refetchInterval: (q) => (q.state.data?.request ? 5000 : false)
  });
  const { store, snap } = useConversationStore(id, userId);
  const media = useChatMedia(info.data);
  const isGroup = info.data?.kind === 'group';
  const canSend = Boolean(info.data && !info.data.send_block && !suspended);

  // Read positions from the server; realtime keeps them current while the chat is open.
  useEffect(() => {
    if (info.data && store) store.setReads(info.data.reads);
  }, [info.data, store]);

  // Where "New messages" goes: the first unread message when the chat was opened (set once).
  if (info.data && unreadFrom === null) {
    setUnreadFrom(info.data.last_read_seq < info.data.last_seq ? info.data.last_read_seq + 1 : Number.MAX_SAFE_INTEGER);
  }

  // Deleted or cleared on another phone: what came before goes from this one too (memory and cache).
  const cleared = info.data?.cleared_seq ?? 0;
  useEffect(() => {
    if (cleared > 0) void store?.dropThrough(cleared);
  }, [cleared, store]);

  // A chat the runner can no longer open (left the group, removed) is dropped from the phone.
  useEffect(() => {
    const e = info.error ?? snap?.error;
    if (e instanceof ApiError && e.code === '42501' && userId && id) void forgetConversation(userId, id);
  }, [info.error, snap?.error, userId, id]);

  // Pushes for this chat are not shown while it is open; it is marked read as messages arrive.
  useFocusEffect(
    useCallback(() => {
      if (!id) return;
      const release = viewConversation(id);
      store?.markRead();
      return release;
    }, [id, store])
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
    },
    onThread: (m) => router.push({ pathname: '/inbox/thread/[id]', params: { id: m.id, conversation: id! } })
  });

  const items = useMemo<Item[]>(() => {
    if (!snap) return [];
    const list = timeline(snap.state);
    const out: Item[] = [];
    let day = '';
    let unreadPlaced = false;
    list.forEach((m, i) => {
      const d = dayKey(m.created_at);
      if (d !== day) {
        out.push({ type: 'day', key: `day:${d}`, label: dayLabel(m.created_at) });
        day = d;
      }
      if (!unreadPlaced && unreadFrom !== null && !m.local && m.seq >= unreadFrom && m.sender_id !== me) {
        out.push({ type: 'unread', key: 'unread' });
        unreadPlaced = true;
      }
      out.push({ type: 'msg', key: m.client_id ?? m.id, m, joinedAbove: sameRun(list[i - 1], m), joinedBelow: sameRun(m, list[i + 1]) });
    });
    return out.reverse();
  }, [snap, unreadFrom, me]);

  // "Seen" under the newest of the viewer's messages that others have read (only with read receipts on).
  const seen = useMemo(() => {
    if (!snap || !info.data?.read_receipts) return null;
    const own = timeline(snap.state).filter((m) => m.sender_id === me && !m.local && m.kind === 'user');
    const last = own[own.length - 1];
    if (!last) return null;
    const n = Object.entries(snap.reads).filter(([u, s]) => u !== me && s >= last.seq).length;
    if (!n) return null;
    return { id: last.id, label: isGroup ? `Seen by ${n}` : 'Seen' };
  }, [snap, info.data?.read_receipts, me, isGroup]);

  const listWidth = Math.min(width, contentMax) - spacing.lg * 2;
  const openProfile = useCallback((u: string) => router.push({ pathname: '/profile/[id]', params: { id: u } }), []);
  const openThread = useCallback((m: ChatMessage) => router.push({ pathname: '/inbox/thread/[id]', params: { id: m.id, conversation: id! } }), [id]);

  const header = (
    <Stack.Screen
      options={{
        title: chatName(info.data),
        headerTitle: info.data ? () => <ChatTitle info={info.data!} onPress={() => router.push({ pathname: '/inbox/details/[id]', params: { id: id! } })} /> : undefined,
        headerRight: () => <IconButton icon="more" label="Chat details" onPress={() => router.push({ pathname: '/inbox/details/[id]', params: { id: id! } })} />
      }}
    />
  );

  if (!userId || !id) return null;
  const denied = [info.error, snap?.error].some((e) => e instanceof ApiError && e.code === '42501');
  const hasMessages = Boolean(snap && Object.keys(snap.state.byId).length);
  if (denied || (info.error && !info.data && !hasMessages)) {
    return (
      <View style={{ flex: 1, backgroundColor: p.bg }}>
        {header}
        <ErrorState
          error={info.error ?? snap?.error}
          title={denied ? 'You are no longer in this chat' : 'This chat could not be opened'}
          onRetry={denied ? undefined : () => {
            void info.refetch();
            void store?.reload();
          }}
        />
      </View>
    );
  }

  const empty = snap?.status === 'ready' && items.length === 0;
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: p.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={90}>
      {header}
      {!snap || snap.status === 'loading' ? (
        <LoadingState label="Loading messages…" variant="spinner" />
      ) : snap.status === 'error' && items.length === 0 ? (
        <ErrorState error={snap.error} title="Messages could not be loaded" onRetry={() => void store?.reload()} />
      ) : (
        <FlatList
          inverted
          data={items}
          keyExtractor={(it) => it.key}
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.md, width: '100%', maxWidth: contentMax, alignSelf: 'center' }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          onEndReachedThreshold={0.4}
          onEndReached={() => void store?.loadOlder()}
          ListFooterComponent={
            snap.loadingOlder ? <ActivityIndicator color={p.textMuted} style={{ marginVertical: spacing.md }} /> : !snap.state.hasOlder && items.length ? (
              <Txt variant="caption" color="textMuted" align="center" style={{ marginVertical: spacing.md }}>
                {cleared > 0 ? 'Earlier messages were deleted for you.' : isGroup ? 'This is the start of the group chat.' : `This is the start of your chat with ${chatName(info.data)}.`}
              </Txt>
            ) : undefined
          }
          ListEmptyComponent={
            empty ? (
              <View style={{ alignItems: 'center', gap: spacing.xs, paddingVertical: spacing.xxl }}>
                <Txt variant="heading">Say hello</Txt>
                <Txt color="textMuted" align="center">{isGroup ? 'Messages here are seen by everyone in the group.' : 'Messages here are only between the two of you.'}</Txt>
              </View>
            ) : undefined
          }
          renderItem={({ item }) =>
            item.type === 'day' ? (
              <DayDivider label={item.label} />
            ) : item.type === 'unread' ? (
              <UnreadDivider />
            ) : (
              <MessageBubble
                m={item.m}
                me={me}
                people={snap.state.people}
                isGroup={isGroup}
                joinedAbove={item.joinedAbove}
                joinedBelow={item.joinedBelow}
                width={listWidth}
                seenLabel={seen?.id === item.m.id ? seen.label : null}
                voiceSpeed={voiceSpeed}
                onVoiceSpeed={setVoiceSpeed}
                onLongPress={actions.open}
                onReact={actions.react}
                onReactionsInfo={actions.showReactions}
                onOpenThread={openThread}
                onRetry={actions.retry}
                onProfile={openProfile}
              />
            )
          }
        />
      )}
      <TypingRow typing={info.data?.typing ? snap?.typing ?? [] : []} people={snap?.state.people ?? {}} />
      <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.xs, paddingBottom: Math.max(insets.bottom, spacing.md), backgroundColor: p.bg, width: '100%', maxWidth: contentMax, alignSelf: 'center' }}>
        {info.data?.request === 'incoming' ? <View style={{ marginBottom: spacing.sm }}><RequestCard info={info.data} /></View> : null}
        {info.data && store ? (
          canSend ? (
            <Composer
              ref={composer}
              store={store}
              info={info.data}
              me={me}
              people={snap?.state.people ?? {}}
              replyTo={replyTo}
              onCancelReply={() => setReplyTo(null)}
              editing={editing}
              onCancelEdit={() => setEditing(null)}
              media={media}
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
