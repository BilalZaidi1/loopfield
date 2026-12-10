import { memo } from 'react';
import { Pressable, View } from 'react-native';
import { Avatar, Txt } from '@/components/ui';
import { Icon } from '@/components/icons';
import { useSignedUrl } from '@/features/social/media';
import { fmtClock, previewText, systemText } from '@/chat/format';
import type { ChatMessage, ChatPerson } from '@/chat/types';
import { radius, spacing, usePalette } from '@/theme/tokens';
import { MediaGrid, VoiceNote } from './Attachments';
import { StoryReplyPreview } from './ChatBits';

export interface BubbleProps {
  m: ChatMessage;
  me: string;
  people: Record<string, ChatPerson>;
  isGroup: boolean;
  /** Joined to the message before (same sender, a few minutes apart): no name, tighter spacing. */
  joinedAbove: boolean;
  joinedBelow: boolean;
  width: number;
  /** "Seen" / "Seen by 3" under the viewer's newest message. */
  seenLabel?: string | null;
  showThreadSummary?: boolean;
  voiceSpeed: number;
  onVoiceSpeed: (s: number) => void;
  onLongPress: (m: ChatMessage) => void;
  onReact: (m: ChatMessage, emoji: string) => void;
  onReactionsInfo: (m: ChatMessage) => void;
  onOpenThread?: (m: ChatMessage) => void;
  onRetry: (m: ChatMessage) => void;
  onProfile: (userId: string) => void;
}

function SenderAvatar({ person, size = 28 }: { person: ChatPerson | undefined; size?: number }) {
  const url = useSignedUrl('avatars', person?.avatar_path);
  return <Avatar name={person?.name ?? 'Runner'} uri={url.data} size={size} />;
}

/** Message text with @mentions of people in this chat in the accent colour. */
function Body({ text, mine, mentionNames }: { text: string; mine: boolean; mentionNames: string[] }) {
  const p = usePalette();
  const color = mine ? p.primaryText : p.text;
  if (!mentionNames.length) return <Txt selectable style={{ color }}>{text}</Txt>;
  const parts = text.split(/(@[A-Za-z0-9_]{2,30})/g);
  return (
    <Txt selectable style={{ color }}>
      {parts.map((part, i) =>
        part.startsWith('@') && mentionNames.includes(part.slice(1).toLowerCase()) ? (
          <Txt key={i} variant="bodyStrong" style={{ color: mine ? p.primaryText : p.primary }}>{part}</Txt>
        ) : (
          part
        )
      )}
    </Txt>
  );
}

function MessageBubbleView(props: BubbleProps) {
  const { m, me, people, isGroup, joinedAbove, joinedBelow, width } = props;
  const p = usePalette();
  if (m.kind === 'system') {
    return (
      <View style={{ alignItems: 'center', paddingVertical: spacing.xs }} accessible accessibilityRole="text">
        <Txt variant="caption" color="textMuted" align="center">{systemText(m.system, people, me)}</Txt>
      </View>
    );
  }
  const mine = m.sender_id === me;
  const sender = m.sender_id ? people[m.sender_id] : undefined;
  const senderName = mine ? 'You' : sender?.name ?? 'Deleted runner';
  const bubbleMax = Math.round(width * 0.78);
  const mediaWidth = Math.min(260, Math.round(width * 0.66));
  const media = m.attachments.filter((a) => a.kind !== 'voice');
  const voice = m.attachments.find((a) => a.kind === 'voice');
  const empty = m.deleted || m.hidden;
  const mentionNames = m.mentions.map((id) => people[id]?.handle?.toLowerCase()).filter((x): x is string => Boolean(x));
  const failed = m.local?.state === 'failed';
  const bg = empty ? p.surfaceAlt : mine ? p.primaryFill : p.surface;
  const corner = 6;
  // Photos and videos set the bubble's width; a caption wraps under them, inside a thin frame.
  const hasMedia = media.length > 0 && !empty;
  const inset = hasMedia ? 4 : 0;
  const textPad = spacing.md - inset;
  const showName = isGroup && !mine && !joinedAbove && !empty;
  const label = empty
    ? `${senderName}: ${m.hidden ? 'message from someone you blocked' : 'message deleted'}`
    : `${senderName}: ${previewText(voice ? 'voice' : media.length ? (media.some((a) => a.kind === 'video') ? 'video' : 'photo') : 'text', m.body)}. ${fmtClock(m.created_at)}.${m.edited_at ? ' Edited.' : ''}${failed ? ' Not sent.' : m.local ? ' Sending.' : ''}`;

  return (
    <View style={{ flexDirection: 'row', justifyContent: mine ? 'flex-end' : 'flex-start', alignItems: 'flex-end', gap: spacing.xs, marginTop: joinedAbove ? 2 : spacing.sm }}>
      {isGroup && !mine ? (
        <View style={{ width: 28 }}>
          {!joinedBelow && m.sender_id ? (
            <Pressable onPress={() => props.onProfile(m.sender_id!)} accessibilityRole="button" accessibilityLabel={`${senderName}'s profile`}>
              <SenderAvatar person={sender} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <View style={{ maxWidth: bubbleMax, alignItems: mine ? 'flex-end' : 'flex-start' }}>
        <Pressable
          onLongPress={() => props.onLongPress(m)}
          onPress={() => (failed ? props.onRetry(m) : undefined)}
          delayLongPress={280}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={failed ? 'Double tap to try again. Long press for options.' : 'Long press for reactions and options.'}
          style={{
            backgroundColor: bg,
            borderRadius: radius.lg,
            borderTopRightRadius: mine && joinedAbove ? corner : radius.lg,
            borderBottomRightRadius: mine && joinedBelow ? corner : mine ? corner : radius.lg,
            borderTopLeftRadius: !mine && joinedAbove ? corner : radius.lg,
            borderBottomLeftRadius: !mine && joinedBelow ? corner : !mine ? corner : radius.lg,
            width: hasMedia ? mediaWidth + inset * 2 : undefined,
            padding: inset,
            opacity: failed ? 0.7 : 1,
            overflow: 'hidden'
          }}>
          {showName ? (
            <Txt variant="micro" style={{ color: p.primary, paddingHorizontal: textPad, paddingTop: spacing.sm - inset, paddingBottom: hasMedia ? spacing.xs : 0 }}>{senderName}</Txt>
          ) : null}
          {empty ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.md, paddingVertical: spacing.sm }}>
              <Icon name={m.hidden ? 'eye-off' : 'ban'} size={16} color={p.textMuted} />
              <Txt variant="caption" color="textMuted">
                {m.hidden ? 'Message from someone you blocked' : m.deleted_by === 'moderator' ? 'Removed by a moderator' : 'Message deleted'}
              </Txt>
            </View>
          ) : (
            <View style={{ gap: spacing.xs }}>
              {m.reply_to ? (
                <View style={{ marginHorizontal: hasMedia ? 0 : spacing.sm, marginTop: hasMedia ? 0 : spacing.sm, paddingHorizontal: spacing.sm, paddingVertical: 4, borderLeftWidth: 3, borderLeftColor: mine ? 'rgba(255,255,255,0.7)' : p.primary, borderRadius: radius.xs, backgroundColor: mine ? 'rgba(255,255,255,0.14)' : p.surfaceAlt }}>
                  <Txt variant="micro" style={{ color: mine ? p.primaryText : p.primary }} numberOfLines={1}>
                    {m.reply_to.sender_id === me ? 'You' : (m.reply_to.sender_id && people[m.reply_to.sender_id]?.name) || 'A runner'}
                  </Txt>
                  <Txt variant="caption" numberOfLines={2} style={{ color: mine ? 'rgba(255,255,255,0.9)' : p.textMuted }}>
                    {m.reply_to.deleted ? 'Message deleted' : previewText(m.reply_to.kind, m.reply_to.body) || 'Message'}
                  </Txt>
                </View>
              ) : null}
              {m.story ? (
                <View style={{ marginHorizontal: hasMedia ? 0 : spacing.sm, marginTop: hasMedia ? 0 : spacing.sm }}>
                  <StoryReplyPreview story={m.story} mine={mine} onDark={mine} />
                </View>
              ) : null}
              {media.length ? <MediaGrid items={media} mine={mine} width={mediaWidth} /> : null}
              {voice ? (
                <View style={{ paddingHorizontal: spacing.md, paddingVertical: spacing.sm }}>
                  <VoiceNote a={voice} mine={mine} speed={props.voiceSpeed} onSpeed={props.onVoiceSpeed} />
                </View>
              ) : null}
              {m.body ? (
                <View style={{ paddingHorizontal: textPad, paddingTop: hasMedia ? spacing.xs : m.reply_to || m.story || showName ? 0 : spacing.sm, paddingBottom: spacing.sm - inset }}>
                  <Body text={m.body} mine={mine} mentionNames={mentionNames} />
                </View>
              ) : null}
              {m.local?.state === 'sending' && m.local.progress != null && m.attachments.length ? (
                <View style={{ height: 3, marginHorizontal: spacing.sm, marginBottom: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.3)' }}>
                  <View style={{ width: `${Math.round(m.local.progress * 100)}%`, height: 3, borderRadius: 2, backgroundColor: mine ? '#FFFFFF' : p.primary }} />
                </View>
              ) : null}
            </View>
          )}
        </Pressable>

        {m.reactions.length ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: -6, paddingHorizontal: spacing.xs, justifyContent: mine ? 'flex-end' : 'flex-start' }}>
            {m.reactions.map((r) => (
              <Pressable
                key={r.emoji}
                onPress={() => props.onReact(m, r.emoji)}
                onLongPress={() => props.onReactionsInfo(m)}
                accessibilityRole="button"
                accessibilityLabel={`${r.emoji} ${r.count}${r.mine ? ', including you. Double tap to remove yours.' : '. Double tap to react the same.'}`}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 7, paddingVertical: 2, borderRadius: radius.pill, borderWidth: 1.5, borderColor: r.mine ? p.primary : p.bg, backgroundColor: r.mine ? p.primarySoft : p.surface }}>
                <Txt variant="caption">{r.emoji}</Txt>
                {r.count > 1 ? <Txt variant="micro" color={r.mine ? 'onPrimarySoft' : 'textMuted'}>{r.count}</Txt> : null}
              </Pressable>
            ))}
          </View>
        ) : null}

        {props.showThreadSummary !== false && m.reply_count > 0 && props.onOpenThread ? (
          <Pressable onPress={() => props.onOpenThread!(m)} accessibilityRole="button" accessibilityLabel={`${m.reply_count} ${m.reply_count === 1 ? 'reply' : 'replies'} in thread. Opens the thread.`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4, paddingHorizontal: spacing.xs }}>
            <Icon name="thread" size={16} color={p.primary} />
            <Txt variant="label" color="primary">{m.reply_count} {m.reply_count === 1 ? 'reply' : 'replies'}</Txt>
          </Pressable>
        ) : null}

        {!joinedBelow || failed || m.local || props.seenLabel ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2, paddingHorizontal: spacing.xs }}>
            {failed ? (
              <Pressable onPress={() => props.onRetry(m)} accessibilityRole="button" accessibilityLabel="Not sent. Try again." hitSlop={8} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Icon name="alert" size={14} color={p.danger} />
                <Txt variant="micro" color="danger">{m.local?.error ?? 'Not sent'} · Tap to retry</Txt>
              </Pressable>
            ) : (
              <>
                <Txt variant="micro" color="textSubtle">
                  {m.local ? 'Sending…' : fmtClock(m.created_at)}
                  {m.edited_at && !m.deleted ? ' · Edited' : ''}
                </Txt>
                {props.seenLabel ? (
                  <>
                    <Icon name="checks" size={14} color={p.primary} />
                    <Txt variant="micro" color="primary">{props.seenLabel}</Txt>
                  </>
                ) : null}
              </>
            )}
          </View>
        ) : null}
      </View>
    </View>
  );
}

export const MessageBubble = memo(MessageBubbleView);
