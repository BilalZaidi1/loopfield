import { Pressable, ScrollView, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { Avatar, ErrorState, ListGroup, LoadingState, Row, Sheet, Txt } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { useSignedUrl } from '@/features/social/media';
import { chatApi } from '@/chat/api';
import { EMOJI_GROUPS, QUICK_REACTIONS } from '@/chat/emoji';
import { canEdit, fmtClock, previewText } from '@/chat/format';
import { previewKindOf } from '@/chat/merge';
import type { ChatMessage } from '@/chat/types';
import { fmtRelative } from '@/lib/format';
import { radius, spacing, usePalette } from '@/theme/tokens';

export interface MessageActionHandlers {
  onReact: (m: ChatMessage, emoji: string) => void;
  onMoreEmoji: (m: ChatMessage) => void;
  onReply: (m: ChatMessage) => void;
  onThread?: (m: ChatMessage) => void;
  onCopy: (m: ChatMessage) => void;
  onEdit: (m: ChatMessage) => void;
  onDelete: (m: ChatMessage) => void;
  onReport: (m: ChatMessage) => void;
  onReactions: (m: ChatMessage) => void;
  onReadBy?: (m: ChatMessage) => void;
}

function ActionRow({ icon, label, onPress, destructive }: { icon: IconName; label: string; onPress: () => void; destructive?: boolean }) {
  return <Row icon={icon} title={label} onPress={onPress} destructive={destructive} right={<View />} />;
}

/** Long press on a message: quick reactions, then what can be done with it. */
export function MessageActionsSheet({ m, me, editMinutes, canSend, onClose, ...h }: MessageActionHandlers & {
  m: ChatMessage | null;
  me: string;
  editMinutes: number;
  /** False while the chat is closed or messaging is paused: no reactions, replies or edits. */
  canSend: boolean;
  onClose: () => void;
}) {
  const p = usePalette();
  const visible = Boolean(m);
  const mine = m?.sender_id === me;
  const usable = Boolean(m && !m.deleted && !m.hidden && !m.local && m.kind === 'user');
  const mineReaction = m?.reactions.find((r) => r.mine)?.emoji ?? null;
  const run = (fn: (x: ChatMessage) => void) => () => {
    if (!m) return;
    onClose();
    fn(m);
  };
  return (
    <Sheet visible={visible} onClose={onClose}>
      {m ? (
        <View style={{ gap: spacing.md }}>
          <Txt variant="caption" color="textMuted" numberOfLines={2}>
            {previewText(previewKindOf(m), m.body) || 'Message'} · {fmtClock(m.created_at)}
          </Txt>
          {usable && canSend ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, justifyContent: 'space-between' }} accessibilityRole="toolbar" accessibilityLabel="Reactions">
              {QUICK_REACTIONS.map((e) => (
                <Pressable
                  key={e}
                  onPress={run((x) => h.onReact(x, e))}
                  accessibilityRole="button"
                  accessibilityLabel={mineReaction === e ? `Remove your ${e} reaction` : `React with ${e}`}
                  accessibilityState={{ selected: mineReaction === e }}
                  style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: mineReaction === e ? p.primarySoft : p.surfaceAlt }}>
                  <Txt variant="headline">{e}</Txt>
                </Pressable>
              ))}
              <Pressable onPress={run(h.onMoreEmoji)} accessibilityRole="button" accessibilityLabel="More reactions"
                style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: p.surfaceAlt }}>
                <Icon name="plus" size={20} color={p.text} />
              </Pressable>
            </View>
          ) : null}
          <ListGroup>
            {usable && canSend ? <ActionRow icon="reply" label="Reply" onPress={run(h.onReply)} /> : null}
            {usable && canSend && h.onThread && m.thread_root_id === null ? <ActionRow icon="thread" label={m.reply_count ? 'Open thread' : 'Reply in thread'} onPress={run(h.onThread)} /> : null}
            {!usable && h.onThread && m.reply_count > 0 && m.thread_root_id === null ? <ActionRow icon="thread" label="Open thread" onPress={run(h.onThread)} /> : null}
            {usable && m.body ? <ActionRow icon="copy" label="Copy text" onPress={run(h.onCopy)} /> : null}
            {m.reactions.length ? <ActionRow icon="smile" label="See reactions" onPress={run(h.onReactions)} /> : null}
            {mine && usable && h.onReadBy ? <ActionRow icon="eye" label="Seen by" onPress={run(h.onReadBy)} /> : null}
            {canSend && canEdit(m, me, editMinutes) ? <ActionRow icon="edit" label="Edit" onPress={run(h.onEdit)} /> : null}
            {mine && !m.deleted && !m.local ? <ActionRow icon="trash" label="Delete for everyone" destructive onPress={run(h.onDelete)} /> : null}
            {!mine && usable ? <ActionRow icon="flag" label="Report message" destructive onPress={run(h.onReport)} /> : null}
          </ListGroup>
        </View>
      ) : null}
    </Sheet>
  );
}

/** Every reaction, in groups. */
export function EmojiSheet({ visible, onClose, onPick }: { visible: boolean; onClose: () => void; onPick: (emoji: string) => void }) {
  const p = usePalette();
  return (
    <Sheet visible={visible} onClose={onClose} title="React">
      <ScrollView style={{ maxHeight: 420 }} contentContainerStyle={{ gap: spacing.md }}>
        {EMOJI_GROUPS.map((g) => (
          <View key={g.title} style={{ gap: spacing.xs }}>
            <Txt variant="label" color="textMuted" accessibilityRole="header">{g.title}</Txt>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
              {g.emoji.map((e) => (
                <Pressable key={e} onPress={() => onPick(e)} accessibilityRole="button" accessibilityLabel={`React with ${e}`}
                  style={({ pressed }) => ({ width: 44, height: 44, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? p.surfaceAlt : 'transparent' })}>
                  <Txt variant="headline">{e}</Txt>
                </Pressable>
              ))}
            </View>
          </View>
        ))}
      </ScrollView>
    </Sheet>
  );
}

function PersonRow({ name, avatarPath, right, subtitle }: { name: string; avatarPath: string | null; right?: string; subtitle?: string }) {
  const url = useSignedUrl('avatars', avatarPath);
  return <Row leading={<Avatar name={name} uri={url.data} size={36} />} title={name} subtitle={subtitle} right={right ? <Txt variant="headline">{right}</Txt> : <View />} />;
}

/** Who reacted with what (people the viewer blocked are left out by the server). */
export function ReactionsSheet({ messageId, onClose }: { messageId: string | null; onClose: () => void }) {
  const q = useQuery({ queryKey: ['chat_reactions', messageId], enabled: Boolean(messageId), queryFn: () => chatApi.reactionsOf(messageId!) });
  return (
    <Sheet visible={Boolean(messageId)} onClose={onClose} title="Reactions">
      {q.isLoading ? <LoadingState variant="spinner" /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} support={false} /> : (
        <ScrollView style={{ maxHeight: 420 }}>
          <ListGroup>
            {(q.data ?? []).map((r) => <PersonRow key={r.user_id} name={r.name} avatarPath={r.avatar_path} right={r.emoji} />)}
          </ListGroup>
        </ScrollView>
      )}
    </Sheet>
  );
}

/** Who has read one of your messages (only people who share read receipts; you share yours too). */
export function ReadBySheet({ messageId, onClose }: { messageId: string | null; onClose: () => void }) {
  const q = useQuery({ queryKey: ['chat_read_by', messageId], enabled: Boolean(messageId), queryFn: () => chatApi.readBy(messageId!) });
  return (
    <Sheet visible={Boolean(messageId)} onClose={onClose} title="Seen by">
      {q.isLoading ? <LoadingState variant="spinner" /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} support={false} /> : q.data?.length ? (
        <ScrollView style={{ maxHeight: 420 }}>
          <ListGroup>
            {q.data.map((r) => <PersonRow key={r.user_id} name={r.name} avatarPath={r.avatar_path} subtitle={`Seen ${fmtRelative(r.at)}`} />)}
          </ListGroup>
          <Txt variant="caption" color="textMuted" style={{ marginTop: spacing.sm }}>Only people who share read receipts are listed.</Txt>
        </ScrollView>
      ) : (
        <Txt color="textMuted">Nobody who shares read receipts has seen it yet.</Txt>
      )}
    </Sheet>
  );
}
