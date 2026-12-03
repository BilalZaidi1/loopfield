import { useState } from 'react';
import { Alert, View } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Avatar, Badge, Button, ErrorState, ListGroup, LoadingState, Row, Screen, Section, TextField, Toggle, Txt } from '@/components/ui';
import { chatApi } from '@/chat/api';
import { fmtClock, dayLabel, previewText } from '@/chat/format';
import { previewKindOf } from '@/chat/merge';
import type { ChatMessage, ConversationInfo } from '@/chat/types';
import { ChatAvatar, chatName } from '@/features/chat/ChatBits';
import { useChatListActions } from '@/features/chat/ChatList';
import { useSignedUrl } from '@/features/social/media';
import { friendlyError, rpc } from '@/lib/api';
import { track } from '@/lib/analytics';
import { useSession } from '@/state/session';
import { spacing } from '@/theme/tokens';

const ROLE_LABEL: Record<string, string> = { owner: 'Owner', organizer: 'Organiser', moderator: 'Moderator' };

function MemberRow({ m, me }: { m: ConversationInfo['members'][number]; me: string | null }) {
  const url = useSignedUrl('avatars', m.avatar_path);
  return (
    <Row
      leading={<Avatar name={m.name} uri={url.data} size={40} />}
      title={m.id === me ? `${m.name} (you)` : m.name}
      subtitle={m.handle ? `@${m.handle}` : null}
      right={m.role && ROLE_LABEL[m.role] ? <Badge label={ROLE_LABEL[m.role]!} tone="violet" /> : undefined}
      onPress={m.id === me ? undefined : () => router.push({ pathname: '/profile/[id]', params: { id: m.id } })}
    />
  );
}

function SearchResult({ m, page, me, conversation }: { m: ChatMessage; page: { people: Record<string, { name: string }> }; me: string | null; conversation: string }) {
  const who = m.sender_id === me ? 'You' : (m.sender_id && page.people[m.sender_id]?.name) || 'A runner';
  const inThread = m.thread_root_id !== null;
  return (
    <Row
      title={previewText(previewKindOf(m), m.body) || 'Message'}
      subtitle={`${who} · ${dayLabel(m.created_at)} ${fmtClock(m.created_at)}${inThread ? ' · in a thread' : ''}`}
      onPress={inThread ? () => router.push({ pathname: '/inbox/thread/[id]', params: { id: m.thread_root_id!, conversation } }) : undefined}
    />
  );
}

/**
 * Chat details: who is in it, notifications, search, archive, delete (one-to-one) or clear (group), and
 * safety (view profile, block, report).
 */
export default function ChatDetails() {
  // `from=list`: opened from the chat list's options, so the chat itself is not underneath.
  const { id, from } = useLocalSearchParams<{ id: string; from?: string }>();
  const { perform } = useChatListActions();
  const { userId } = useSession();
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ['chat_conversation', id], enabled: Boolean(id && userId), queryFn: () => chatApi.conversation(id!) });
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const search = useQuery({ queryKey: ['chat_search', id, submitted], enabled: Boolean(id && submitted.length >= 2), queryFn: () => chatApi.search(id!, submitted) });

  const mute = useMutation({
    mutationFn: (muted: boolean) => chatApi.setMuted(id!, muted),
    onSuccess: (_r, muted) => {
      if (muted) track('message_action', { action: 'conversation_muted', outcome: 'ok' });
      void qc.invalidateQueries({ queryKey: ['chat_conversation', id] });
      void qc.invalidateQueries({ queryKey: ['chat_inbox'] });
    },
    onError: (e) => Alert.alert('Not changed', friendlyError(e))
  });

  const c = info.data;
  if (info.isLoading) return <Screen><Stack.Screen options={{ title: 'Chat details' }} /><LoadingState /></Screen>;
  if (info.error || !c) return <Screen><Stack.Screen options={{ title: 'Chat details' }} /><ErrorState error={info.error} onRetry={() => void info.refetch()} /></Screen>;

  const other = c.other;
  const block = () =>
    Alert.alert('Block this runner?', 'Neither of you can message the other, and you stop seeing each other’s posts and profiles.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Block',
        style: 'destructive',
        onPress: () =>
          void rpc('block_user', { p_target: other!.id })
            .then(() => {
              track('social_action', { action: 'blocked', audience_class: 'none', outcome: 'ok' });
              void qc.invalidateQueries({ queryKey: ['chat_conversation', id] });
              void qc.invalidateQueries({ queryKey: ['chat_inbox'] });
            })
            .catch((e) => Alert.alert('Not blocked', friendlyError(e)))
      }
    ]);
  const unblock = () =>
    void rpc('unblock_user', { p_target: other!.id })
      .then(() => {
        void qc.invalidateQueries({ queryKey: ['chat_conversation', id] });
        void qc.invalidateQueries({ queryKey: ['chat_inbox'] });
      })
      .catch((e) => Alert.alert('Not unblocked', friendlyError(e)));

  return (
    <Screen>
      <Stack.Screen options={{ title: 'Chat details' }} />
      <View style={{ alignItems: 'center', gap: spacing.sm }}>
        <ChatAvatar item={c} size={84} />
        <Txt variant="headline" align="center">{chatName(c)}</Txt>
        <Txt color="textMuted" align="center">
          {c.kind === 'group' ? `Group chat · ${c.members.length} ${c.members.length === 1 ? 'member' : 'members'}` : other?.handle ? `@${other.handle}` : 'Direct messages'}
        </Txt>
      </View>

      <ListGroup>
        {c.kind === 'dm' && other ? <Row icon="user" title="View profile" onPress={() => router.push({ pathname: '/profile/[id]', params: { id: other.id } })} /> : null}
        {c.kind === 'group' && c.group ? <Row icon="clubs" title="Open the group" onPress={() => router.push({ pathname: '/club/[id]', params: { id: c.group!.id } })} /> : null}
      </ListGroup>

      <Toggle
        label="Mute notifications"
        description={c.kind === 'group' ? 'No pushes for this chat. Unread counts still show here, and mentions of you still notify you.' : 'No pushes for this chat. Unread counts still show here.'}
        value={c.muted}
        disabled={mute.isPending}
        onChange={(v) => mute.mutate(v)}
      />

      <Section title="Search this chat">
        <TextField
          label="Search messages"
          labelHidden
          placeholder="Search messages"
          value={query}
          onChangeText={setQuery}
          returnKeyType="go"
          onSubmitEditing={() => setSubmitted(query.trim())}
          autoCapitalize="none"
        />
        <Button label="Search" size="sm" variant="secondary" disabled={query.trim().length < 2} onPress={() => setSubmitted(query.trim())} />
        {search.isLoading && submitted ? <LoadingState variant="spinner" label="Searching…" /> : search.error ? (
          <Txt color="danger">{friendlyError(search.error)}</Txt>
        ) : search.data ? (
          search.data.messages.length ? (
            <ListGroup>{search.data.messages.map((m) => <SearchResult key={m.id} m={m} page={search.data!} me={userId} conversation={id!} />)}</ListGroup>
          ) : (
            <Txt color="textMuted">No messages match “{submitted}”.</Txt>
          )
        ) : null}
      </Section>

      {c.kind === 'group' ? (
        <Section title="Members">
          <ListGroup>{c.members.map((m) => <MemberRow key={m.id} m={m} me={userId} />)}</ListGroup>
        </Section>
      ) : null}

      <Section title="Privacy">
        <Txt color="textMuted">
          {c.read_receipts ? 'You share read receipts, so you see when others who share theirs have read your messages.' : 'Read receipts are off: nobody sees when you read, and you do not see theirs.'}{' '}
          {c.typing ? 'Others who share typing see when you are writing.' : 'Typing is not shared.'}
        </Txt>
        <Button label="Chat privacy settings" size="sm" variant="secondary" arrow onPress={() => router.push('/settings/privacy')} />
      </Section>

      <ListGroup>
        <Row
          icon="archive"
          title={c.archived ? 'Move out of Archived' : 'Archive chat'}
          subtitle={c.archived ? 'Back to your main list of chats.' : 'Moves it to Archived, where it stays when new messages arrive.'}
          onPress={() => perform({ ...c, last: null }, c.archived ? 'unarchive' : 'archive')}
        />
        <Row
          icon="trash"
          title={c.kind === 'group' ? 'Clear messages' : 'Delete chat'}
          subtitle={c.kind === 'group' ? 'For you only. You stay in the group.' : 'For you only. It comes back if either of you writes again.'}
          destructive
          onPress={() =>
            perform({ ...c, last: null }, c.kind === 'group' ? 'clear' : 'delete', (done) => {
              if (!done) return;
              // A deleted one-to-one chat leaves the screen too; a cleared group goes back to its empty chat.
              if (c.kind === 'group' || from === 'list') router.back();
              else router.dismiss(2);
            })
          }
        />
      </ListGroup>

      {c.kind === 'dm' && other ? (
        <ListGroup>
          {other.blocked_by_me ? (
            <Row icon="ban" title="Unblock" onPress={unblock} />
          ) : (
            <Row icon="ban" title="Block" destructive onPress={block} />
          )}
          <Row icon="flag" title="Report this runner" destructive onPress={() => router.push({ pathname: '/report', params: { type: 'profile', id: other.id } })} />
        </ListGroup>
      ) : null}
      <Txt variant="caption" color="textMuted">To report one message, press and hold it in the chat.</Txt>
    </Screen>
  );
}
