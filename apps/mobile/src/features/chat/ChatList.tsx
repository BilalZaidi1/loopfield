import { useCallback, useRef } from 'react';
import { Alert, Pressable, View } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { router } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import Swipeable, { type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import { ListGroup, Row, Sheet, Txt } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { chatApi } from '@/chat/api';
import { inboxLine } from '@/chat/format';
import { applyListAction, chatItemName, chatOptions, swipeActions, type ChatListAction, type ChatOption } from '@/chat/list';
import { dropConversationThrough } from '@/chat/store';
import type { InboxItem } from '@/chat/types';
import { ChatAvatar } from '@/features/chat/ChatBits';
import { track } from '@/lib/analytics';
import { friendlyError } from '@/lib/api';
import { fmtRelative } from '@/lib/format';
import { useSession } from '@/state/session';
import { radius, spacing, usePalette } from '@/theme/tokens';

/** A confirmation right after the options sheet waits for it to close (as in useChatActions). */
const AFTER_SHEET_MS = 380;

/** Swipe buttons carry white text on fixed fills, readable in light and dark. */
const SWIPE_FILL: Partial<Record<ChatListAction, string>> = { archive: '#5B57E3', unarchive: '#5B57E3', delete: '#C62828', clear: '#C62828' };

const OPTION: Record<ChatOption, { icon: IconName; label: string; destructive?: boolean }> = {
  read: { icon: 'checks', label: 'Mark as read' },
  archive: { icon: 'archive', label: 'Archive' },
  unarchive: { icon: 'archive', label: 'Move out of Archived' },
  mute: { icon: 'volume-off', label: 'Mute notifications' },
  unmute: { icon: 'volume', label: 'Unmute notifications' },
  details: { icon: 'info', label: 'Chat details' },
  delete: { icon: 'trash', label: 'Delete chat', destructive: true },
  clear: { icon: 'trash', label: 'Clear messages', destructive: true }
};

const SWIPE_LABEL: Partial<Record<ChatListAction, string>> = { archive: 'Archive', unarchive: 'Unarchive', delete: 'Delete', clear: 'Clear' };

const TRACKED: Partial<Record<ChatListAction, 'conversation_archived' | 'conversation_muted' | 'conversation_deleted' | 'conversation_cleared'>> = {
  archive: 'conversation_archived',
  mute: 'conversation_muted',
  delete: 'conversation_deleted',
  clear: 'conversation_cleared'
};

/**
 * Archive, mute, mark read, delete (one-to-one) and clear (group) from the chat list or a chat's details.
 * The list changes at once and is put back if the server says no. Deleting or clearing is for this runner
 * only: the others keep their copy, and the chat comes back with the next message.
 */
export function useChatListActions() {
  const { userId } = useSession();
  const qc = useQueryClient();

  const run = useCallback(
    async (c: Pick<InboxItem, 'id' | 'last'>, action: ChatListAction): Promise<boolean> => {
      const key = ['chat_inbox', userId];
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<InboxItem[]>(key);
      if (before) qc.setQueryData<InboxItem[]>(key, applyListAction(before, c.id, action));
      try {
        if (action === 'archive' || action === 'unarchive') await chatApi.setArchived(c.id, action === 'archive');
        else if (action === 'mute' || action === 'unmute') await chatApi.setMuted(c.id, action === 'mute');
        else if (action === 'read') {
          if (c.last) await chatApi.markRead(c.id, c.last.seq);
        } else {
          const seq = await chatApi.clear(c.id);
          if (userId) await dropConversationThrough(userId, c.id, seq, { pending: action === 'delete' });
        }
        const tracked = TRACKED[action];
        if (tracked) track('message_action', { action: tracked, outcome: 'ok' });
        return true;
      } catch (e) {
        if (before) qc.setQueryData(key, before);
        Alert.alert('Not changed', friendlyError(e));
        return false;
      } finally {
        void qc.invalidateQueries({ queryKey: ['chat_inbox'] });
        void qc.invalidateQueries({ queryKey: ['badge_counts'] });
        void qc.invalidateQueries({ queryKey: ['chat_conversation', c.id] });
      }
    },
    [qc, userId]
  );

  /** Deleting and clearing ask first; everything else goes straight through. */
  const perform = useCallback(
    (c: Pick<InboxItem, 'id' | 'last' | 'kind' | 'group' | 'other'>, action: ChatListAction, after?: (done: boolean) => void) => {
      if (action !== 'delete' && action !== 'clear') {
        void run(c, action).then((ok) => after?.(ok));
        return;
      }
      const name = chatItemName(c);
      const title = action === 'delete' ? `Delete your chat with ${name}?` : `Clear messages in ${name}?`;
      const body =
        action === 'delete'
          ? `The messages so far are removed for you, on all your phones. ${name} keeps their copy. If either of you writes again, the chat comes back with only the new messages.`
          : 'The messages so far are removed for you, on all your phones. Everyone else in the group keeps theirs, and you stay in the group.';
      Alert.alert(title, body, [
        { text: 'Cancel', style: 'cancel', onPress: () => after?.(false) },
        { text: action === 'delete' ? 'Delete' : 'Clear', style: 'destructive', onPress: () => void run(c, action).then((ok) => after?.(ok)) }
      ], { cancelable: true, onDismiss: () => after?.(false) });
    },
    [run]
  );

  return { run, perform };
}

function SwipeButton({ action, onPress }: { action: ChatListAction; onPress: () => void }) {
  const icon: IconName = action === 'delete' || action === 'clear' ? 'trash' : 'archive';
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={SWIPE_LABEL[action]}
      style={({ pressed }) => ({ width: 80, alignItems: 'center', justifyContent: 'center', gap: 4, backgroundColor: SWIPE_FILL[action], opacity: pressed ? 0.85 : 1 })}>
      <Icon name={icon} size={20} color="#FFFFFF" />
      <Txt variant="micro" style={{ color: '#FFFFFF' }}>{SWIPE_LABEL[action]}</Txt>
    </Pressable>
  );
}

/** The swipe buttons, hidden until the row moves so their colours never show at the card's rounded corners. */
function RightActions({ translation, actions, onAction }: { translation: SharedValue<number>; actions: ChatListAction[]; onAction: (a: ChatListAction) => void }) {
  const style = useAnimatedStyle(() => ({ opacity: translation.value < -1 ? 1 : 0 }));
  return (
    <Animated.View style={[{ flexDirection: 'row' }, style]}>
      {actions.map((a) => <SwipeButton key={a} action={a} onPress={() => onAction(a)} />)}
    </Animated.View>
  );
}

/**
 * One chat in the list. Tap opens it; swipe left for Archive and Delete (Clear in a group); press and
 * hold for every option. Screen readers get the same choices as actions on the row.
 */
export function ChatRow({ c, me, onOptions }: { c: InboxItem; me: string | null; onOptions: (c: InboxItem) => void }) {
  const p = usePalette();
  const swipe = useRef<SwipeableMethods>(null);
  // While the row is swiped open (or being swiped), a tap closes it instead of opening the chat.
  const open = useRef(false);
  const { perform } = useChatListActions();
  const name = chatItemName(c);
  const line = inboxLine(c, me);
  const unread = c.unread > 0;
  const swipes = swipeActions(c);
  const label = [
    name,
    c.kind === 'group' ? 'group chat' : null,
    unread ? `${c.unread} unread${c.mentioned ? ', you were mentioned' : ''}` : null,
    c.muted ? 'muted' : null,
    c.closed ? 'closed' : null,
    c.archived ? 'archived' : null,
    line,
    fmtRelative(c.last_at)
  ].filter(Boolean).join(', ');
  const act = (action: ChatListAction) => perform(c, action, () => swipe.current?.close());
  const a11yActions = [
    { name: 'options', label: 'More options' },
    ...swipes.map((a) => ({ name: a, label: a === 'clear' ? 'Clear messages' : a === 'delete' ? 'Delete chat' : SWIPE_LABEL[a]! }))
  ];

  return (
    <Swipeable
      ref={swipe}
      friction={1.6}
      rightThreshold={40}
      overshootRight={false}
      onSwipeableOpenStartDrag={() => {
        open.current = true;
      }}
      onSwipeableWillOpen={() => {
        open.current = true;
      }}
      onSwipeableClose={() => {
        open.current = false;
      }}
      renderRightActions={(_progress, translation) => <RightActions translation={translation} actions={swipes} onAction={act} />}>
      <Pressable
        onPress={() => (open.current ? swipe.current?.close() : router.push({ pathname: '/inbox/[id]', params: { id: c.id } }))}
        onLongPress={() => onOptions(c)}
        delayLongPress={350}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint="Swipe left to archive or delete. Press and hold for more options."
        accessibilityActions={a11yActions}
        onAccessibilityAction={(e) => (e.nativeEvent.actionName === 'options' ? onOptions(c) : act(e.nativeEvent.actionName as ChatListAction))}
        style={({ pressed }) => ({ paddingHorizontal: spacing.lg, backgroundColor: pressed ? p.surfaceAlt : p.surface })}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md, borderBottomWidth: 1, borderColor: p.border }}>
          <ChatAvatar item={c} size={52} />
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
                {c.closed ? (c.last ? `Closed · ${line}` : 'Closed') : line}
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
        </View>
      </Pressable>
    </Swipeable>
  );
}

/** A list of chats with swipe and press-and-hold actions (Messages and Archived). */
export function ChatList({ items, me, onOptions }: { items: InboxItem[]; me: string | null; onOptions: (c: InboxItem) => void }) {
  return (
    <ListGroup style={{ paddingHorizontal: 0 }}>
      {items.map((c) => <ChatRow key={c.id} c={c} me={me} onOptions={onOptions} />)}
    </ListGroup>
  );
}

/** Press and hold a chat: everything that can be done with it. */
export function ChatOptionsSheet({ c, onClose }: { c: InboxItem | null; onClose: () => void }) {
  const { perform } = useChatListActions();
  const choose = (o: ChatOption) => {
    if (!c) return;
    onClose();
    if (o === 'details') router.push({ pathname: '/inbox/details/[id]', params: { id: c.id, from: 'list' } });
    // iOS shows one sheet or alert at a time: the confirmation waits for this sheet to close.
    else if (o === 'delete' || o === 'clear') setTimeout(() => perform(c, o), AFTER_SHEET_MS);
    else perform(c, o);
  };
  return (
    <Sheet visible={Boolean(c)} onClose={onClose} title={c ? chatItemName(c) : undefined}>
      {c ? (
        <ListGroup>
          {chatOptions(c).map((o) => (
            <Row key={o} icon={OPTION[o].icon} title={OPTION[o].label} destructive={OPTION[o].destructive} onPress={() => choose(o)} right={<View />} />
          ))}
        </ListGroup>
      ) : null}
    </Sheet>
  );
}
