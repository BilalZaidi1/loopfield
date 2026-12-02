import { useCallback, useState } from 'react';
import { Alert } from 'react-native';
import { router } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { confirm } from '@/components/ui';
import { friendlyError } from '@/lib/api';
import { track } from '@/lib/analytics';
import type { ConversationStore } from '@/chat/store';
import type { ChatMessage, ConversationInfo } from '@/chat/types';
import { EmojiSheet, MessageActionsSheet, ReactionsSheet, ReadBySheet } from './Sheets';

/** A sheet that opens right after another one closes waits for it to finish (iOS shows one at a time). */
const AFTER_SHEET_MS = 380;
const later = (fn: () => void) => setTimeout(fn, AFTER_SHEET_MS);

/**
 * Everything a long press, a reaction chip or a failed message leads to, shared by the chat and thread
 * screens. Returns the handlers for the message list and the sheets to render once.
 */
export function useChatActions(opts: {
  store: ConversationStore | null;
  info: ConversationInfo | undefined;
  me: string;
  canSend: boolean;
  onReply: (m: ChatMessage) => void;
  onEdit: (m: ChatMessage) => void;
  onThread?: (m: ChatMessage) => void;
}) {
  const { store, info, me, canSend } = opts;
  const [selected, setSelected] = useState<ChatMessage | null>(null);
  const [emojiFor, setEmojiFor] = useState<ChatMessage | null>(null);
  const [reactionsFor, setReactionsFor] = useState<string | null>(null);
  const [readByFor, setReadByFor] = useState<string | null>(null);

  const react = useCallback(
    (m: ChatMessage, emoji: string) => {
      if (!store || !canSend || m.local || m.deleted) return;
      const adding = m.reactions.find((r) => r.mine)?.emoji !== emoji;
      store
        .react(m.id, emoji)
        .then(() => {
          if (adding) track('message_action', { action: 'reaction_added', outcome: 'ok' });
        })
        .catch((e) => Alert.alert('Reaction not saved', friendlyError(e)));
    },
    [store, canSend]
  );

  const retry = useCallback(
    (m: ChatMessage) => {
      if (!store || !m.client_id || m.local?.state !== 'failed') return;
      const clientId = m.client_id;
      Alert.alert('Message not sent', m.local.error ?? 'It did not reach the server.', [
        { text: 'Delete', style: 'destructive', onPress: () => void store.discard(clientId) },
        {
          text: 'Try again',
          onPress: () => void store.retry(clientId, { videoMb: info?.limits.video_mb ?? 50, videoSeconds: info?.limits.video_seconds ?? 60 })
        },
        { text: 'Cancel', style: 'cancel' }
      ]);
    },
    [store, info]
  );

  const remove = (m: ChatMessage) =>
    later(() =>
      confirm('Delete this message?', 'It is removed for everyone in this chat. Reactions and replies to it stay.', 'Delete', () => {
        void store
          ?.remove(m.id)
          .then(() => track('message_action', { action: 'message_deleted', outcome: 'ok' }))
          .catch((e) => Alert.alert('Not deleted', friendlyError(e)));
      })
    );

  const sheets = (
    <>
      <MessageActionsSheet
        m={selected}
        me={me}
        editMinutes={info?.limits.edit_minutes ?? 15}
        canSend={canSend}
        onClose={() => setSelected(null)}
        onReact={react}
        onMoreEmoji={(m) => later(() => setEmojiFor(m))}
        onReply={opts.onReply}
        onThread={opts.onThread}
        onCopy={(m) => void Clipboard.setStringAsync(m.body ?? '')}
        onEdit={opts.onEdit}
        onDelete={remove}
        onReport={(m) => router.push({ pathname: '/report', params: { type: 'message', id: m.id } })}
        onReactions={(m) => later(() => setReactionsFor(m.id))}
        onReadBy={info?.read_receipts && info.kind === 'group' ? (m) => later(() => setReadByFor(m.id)) : undefined}
      />
      <EmojiSheet
        visible={Boolean(emojiFor)}
        onClose={() => setEmojiFor(null)}
        onPick={(e) => {
          const m = emojiFor;
          setEmojiFor(null);
          if (m) react(m, e);
        }}
      />
      <ReactionsSheet messageId={reactionsFor} onClose={() => setReactionsFor(null)} />
      <ReadBySheet messageId={readByFor} onClose={() => setReadByFor(null)} />
    </>
  );

  return { open: setSelected, react, retry, showReactions: (m: ChatMessage) => setReactionsFor(m.id), sheets };
}
