import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, TextInput, View, type TextInputInstance } from 'react-native';
import { Image } from 'expo-image';
import { Avatar, inputTextStyle, ListGroup, Row, Sheet, Txt } from '@/components/ui';
import { Icon } from '@/components/icons';
import { ApiError, friendlyError } from '@/lib/api';
import { track } from '@/lib/analytics';
import { useSignedUrl } from '@/features/social/media';
import { pickMedia, takePhoto, type PendingMedia } from '@/chat/media';
import { useVoiceRecorder } from '@/chat/voice';
import { findMentions, fmtVoiceTime, previewText } from '@/chat/format';
import { previewKindOf } from '@/chat/merge';
import type { ConversationStore } from '@/chat/store';
import type { ChatMessage, ChatPerson, ConversationInfo } from '@/chat/types';
import { radius, spacing, usePalette } from '@/theme/tokens';

export interface ComposerHandle {
  focus(): void;
}

interface Props {
  store: ConversationStore;
  info: ConversationInfo;
  me: string;
  people: Record<string, ChatPerson>;
  /** Replies go into this thread (thread screen). */
  threadRoot?: string | null;
  replyTo: ChatMessage | null;
  onCancelReply: () => void;
  editing: ChatMessage | null;
  onCancelEdit: () => void;
  /** What can be sent right now (chat switches and the server's answer). */
  media: { photos: boolean; videos: boolean; voice: boolean };
  placeholder?: string;
}

type Member = ConversationInfo['members'][number];

function MentionRow({ m, onPick }: { m: Member; onPick: (m: Member) => void }) {
  const url = useSignedUrl('avatars', m.avatar_path);
  return <Row leading={<Avatar name={m.name} uri={url.data} size={32} />} title={m.name} subtitle={m.handle ? `@${m.handle}` : null} onPress={() => onPick(m)} right={<View />} />;
}

const MENTION_AT_END = /(^|\s)@([a-z0-9_]{0,30})$/i;

/** The message bar: text with @mentions, photos and videos, voice notes, replies and edits. */
export const Composer = forwardRef<ComposerHandle, Props>(function Composer(props, ref) {
  const { store, info, me, threadRoot = null, replyTo, editing, media } = props;
  const p = usePalette();
  const input = useRef<TextInputInstance>(null);
  const [text, setText] = useState('');
  const [pending, setPending] = useState<PendingMedia[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const recorder = useVoiceRecorder(info.limits.voice_seconds);
  const recording = recorder.phase !== 'idle';
  const isGroup = info.kind === 'group';

  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }), []);

  // Editing puts the message's text in the bar (once per message chosen).
  const editingId = editing?.id ?? null;
  const [loadedEdit, setLoadedEdit] = useState<string | null>(null);
  if (editingId !== loadedEdit) {
    setLoadedEdit(editingId);
    if (editing) {
      setText(editing.body ?? '');
      setPending([]);
    }
  }
  useEffect(() => {
    if (!editingId) return;
    const t = setTimeout(() => input.current?.focus(), 50);
    return () => clearTimeout(t);
  }, [editingId]);

  const mentionQuery = isGroup && !editing ? MENTION_AT_END.exec(text)?.[2] ?? null : null;
  const suggestions = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return info.members
      .filter((m) => m.id !== me && m.handle && (m.handle.toLowerCase().startsWith(q) || m.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q))))
      .slice(0, 5);
  }, [mentionQuery, info.members, me]);

  const pickMention = (m: Member) => {
    setText((t) => t.replace(MENTION_AT_END, (_all, lead: string) => `${lead}@${m.handle} `));
    input.current?.focus();
  };

  const onChange = (t: string) => {
    setText(t);
    setError(null);
    if (info.typing && !editing) store.setTyping(t.trim().length > 0);
  };

  const limits = { videoMb: info.limits.video_mb, videoSeconds: info.limits.video_seconds };
  const room = Math.max(0, info.limits.max_attachments - pending.length);

  const addFromLibrary = async () => {
    setAttachOpen(false);
    try {
      const res = await pickMedia({ limit: room, photos: media.photos, videos: media.videos, videoSeconds: info.limits.video_seconds });
      const tooLong = res.items.filter((m) => m.kind === 'video' && (m.durationMs ?? 0) > info.limits.video_seconds * 1000 + 999);
      const ok = res.items.filter((m) => !tooLong.includes(m));
      setPending((list) => [...list, ...ok].slice(0, info.limits.max_attachments));
      if (tooLong.length) setError(`Videos can be up to ${info.limits.video_seconds} seconds.`);
      else if (res.skipped) setError('Some files could not be added. Videos must be MP4 or MOV.');
    } catch (e) {
      setError(friendlyError(e));
    }
  };

  const addFromCamera = async () => {
    setAttachOpen(false);
    try {
      const shot = await takePhoto();
      if (shot) setPending((list) => [...list, shot].slice(0, info.limits.max_attachments));
    } catch (e) {
      setError(friendlyError(e));
    }
  };

  const reset = () => {
    setText('');
    setPending([]);
    props.onCancelReply();
  };

  const send = async () => {
    const body = text.trim();
    setError(null);
    if (editing) {
      if (!body && !editing.attachments.length) return;
      setBusy(true);
      try {
        await store.edit(editing.id, body);
        track('message_action', { action: 'message_edited', outcome: 'ok' });
        setText('');
        props.onCancelEdit();
      } catch (e) {
        setError(friendlyError(e));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (!body && !pending.length) return;
    const mentions = isGroup ? findMentions(body, info.members).filter((id) => id !== me) : [];
    const opts = { replyTo, threadRoot, mentions };
    const items = pending;
    reset();
    if (items.length) {
      track('message_action', { action: 'media_sent', outcome: 'ok' });
      await store.sendMedia(items, body || null, opts, limits);
    } else {
      track('message_action', { action: threadRoot ? 'thread_reply_sent' : 'message_sent', outcome: 'ok' });
      await store.sendText(body, opts);
    }
  };

  const startVoice = async () => {
    setError(null);
    try {
      // At the limit the note stops and goes, as if Send was pressed.
      const ok = await recorder.start(() => void sendVoice());
      if (!ok) setError(friendlyError(new ApiError('microphone_denied', 'microphone_denied')));
    } catch (e) {
      setError(friendlyError(e));
    }
  };

  const sendVoice = async () => {
    const clip = await recorder.stop().catch(() => null);
    if (!clip) {
      setError('That voice note was too short.');
      return;
    }
    const reply = replyTo;
    props.onCancelReply();
    track('message_action', { action: 'voice_sent', outcome: 'ok' });
    await store.sendVoice(clip, { replyTo: reply, threadRoot });
  };

  const canSend = !busy && (editing ? text.trim().length > 0 || (editing.attachments.length > 0) : text.trim().length > 0 || pending.length > 0);
  const showMic = media.voice && !editing && !text.trim() && !pending.length;
  const nearLimit = text.length > info.limits.max_chars - 200;
  const quoted = editing ?? replyTo;
  const quotedName = quoted ? (quoted.sender_id === me ? 'You' : (quoted.sender_id && props.people[quoted.sender_id]?.name) || 'A runner') : '';

  return (
    <View style={{ gap: spacing.xs }}>
      {suggestions.length ? (
        <View style={{ maxHeight: 220, borderRadius: radius.md, backgroundColor: p.surface, borderWidth: 1, borderColor: p.border }} accessibilityLabel="People to mention">
          <ScrollView keyboardShouldPersistTaps="always">
            <ListGroup>{suggestions.map((m) => <MentionRow key={m.id} m={m} onPick={pickMention} />)}</ListGroup>
          </ScrollView>
        </View>
      ) : null}

      {quoted ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingLeft: spacing.md, borderLeftWidth: 3, borderLeftColor: p.primary }}>
          <View style={{ flex: 1 }}>
            <Txt variant="micro" color="primary">{editing ? 'Editing your message' : `Replying to ${quotedName}`}</Txt>
            <Txt variant="caption" color="textMuted" numberOfLines={1}>{previewText(previewKindOf(quoted), quoted.body) || 'Message'}</Txt>
          </View>
          <Pressable
            onPress={() => {
              if (editing) {
                setText('');
                props.onCancelEdit();
              } else props.onCancelReply();
            }}
            accessibilityRole="button"
            accessibilityLabel={editing ? 'Cancel editing' : 'Cancel reply'}
            hitSlop={8}
            style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="close" size={18} color={p.textMuted} />
          </Pressable>
        </View>
      ) : null}

      {pending.length ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.xs }} accessibilityLabel={`${pending.length} to send`}>
          {pending.map((m) => (
            <View key={m.key} style={{ width: 72, height: 72, borderRadius: radius.sm, overflow: 'hidden', backgroundColor: p.surfaceSunken }}>
              <Image source={{ uri: m.uri }} style={{ width: 72, height: 72 }} contentFit="cover" accessible={false} />
              {m.kind === 'video' ? (
                <View style={{ position: 'absolute', left: 4, bottom: 4, flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 4, borderRadius: radius.pill, backgroundColor: 'rgba(0,0,0,0.55)' }}>
                  <Icon name="video" size={12} color="#FFFFFF" />
                  <Txt variant="micro" style={{ color: '#FFFFFF' }}>{fmtVoiceTime(m.durationMs ?? 0)}</Txt>
                </View>
              ) : null}
              <Pressable onPress={() => setPending((list) => list.filter((x) => x.key !== m.key))} accessibilityRole="button"
                accessibilityLabel={`Remove ${m.kind === 'video' ? 'video' : 'photo'}`} hitSlop={6}
                style={{ position: 'absolute', top: 2, right: 2, width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.6)' }}>
                <Icon name="close" size={14} color="#FFFFFF" />
              </Pressable>
            </View>
          ))}
        </ScrollView>
      ) : null}

      {recording ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 54 }}>
          <Pressable onPress={() => void recorder.cancel()} accessibilityRole="button" accessibilityLabel="Discard voice note"
            style={{ width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: p.dangerSoft }}>
            <Icon name="trash" size={20} color={p.danger} />
          </Pressable>
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md, height: 48, borderRadius: radius.pill, backgroundColor: p.surface }}
            accessible accessibilityLiveRegion="polite" accessibilityLabel={`Recording, ${fmtVoiceTime(recorder.durationMs)} of ${fmtVoiceTime(info.limits.voice_seconds * 1000)}`}>
            <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: p.danger }} />
            <Txt variant="label" tabular>{fmtVoiceTime(recorder.durationMs)}</Txt>
            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 2, height: 28, overflow: 'hidden', justifyContent: 'flex-end' }}>
              {recorder.levels.map((h, i) => <View key={i} style={{ width: 3, height: Math.max(3, Math.round((h / 100) * 26)), borderRadius: 2, backgroundColor: p.primary }} />)}
            </View>
          </View>
          <Pressable onPress={() => void sendVoice()} disabled={recorder.phase === 'stopping'} accessibilityRole="button" accessibilityLabel="Send voice note"
            style={{ width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', backgroundColor: p.primaryFill }}>
            <Icon name="send" size={22} color="#FFFFFF" />
          </Pressable>
        </View>
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: spacing.xs }}>
          {(media.photos || media.videos) && !editing ? (
            <Pressable onPress={() => setAttachOpen(true)} disabled={room === 0} accessibilityRole="button" accessibilityLabel="Add photos or videos"
              accessibilityState={{ disabled: room === 0 }}
              style={{ width: 44, height: 54, alignItems: 'center', justifyContent: 'center', opacity: room === 0 ? 0.4 : 1 }}>
              <Icon name="plus" size={24} color={p.primary} />
            </Pressable>
          ) : null}
          <View style={{ flex: 1, minHeight: 54, justifyContent: 'center', borderRadius: radius.lg, borderWidth: 1, borderColor: p.borderStrong, backgroundColor: p.surface, paddingHorizontal: spacing.md }}>
            <TextInput
              ref={input}
              value={text}
              onChangeText={onChange}
              multiline
              maxLength={info.limits.max_chars}
              placeholder={pending.length ? 'Add a caption' : props.placeholder ?? 'Message'}
              placeholderTextColor={p.textSubtle}
              accessibilityLabel={editing ? 'Edit message' : 'Message'}
              selectionColor={p.primary}
              textAlignVertical="center"
              style={[...inputTextStyle(), { color: p.text, paddingVertical: spacing.sm, maxHeight: 132 }]}
            />
          </View>
          {showMic ? (
            <Pressable onPress={() => void startVoice()} accessibilityRole="button" accessibilityLabel="Record a voice note" accessibilityHint="Starts recording. Send or discard when done."
              style={{ width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', backgroundColor: p.primarySoft }}>
              <Icon name="mic" size={22} color={p.primary} />
            </Pressable>
          ) : (
            <Pressable onPress={() => void send()} disabled={!canSend} accessibilityRole="button" accessibilityLabel={editing ? 'Save edit' : 'Send message'}
              accessibilityState={{ disabled: !canSend }}
              style={{ width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', backgroundColor: p.primaryFill, opacity: canSend ? 1 : 0.4 }}>
              <Icon name={editing ? 'check' : 'send'} size={22} color="#FFFFFF" />
            </Pressable>
          )}
        </View>
      )}

      {error ? <Txt variant="caption" color="danger" accessibilityRole="alert">{error}</Txt> : null}
      {nearLimit ? <Txt variant="caption" color="textMuted" align="right" tabular>{`${text.length}/${info.limits.max_chars}`}</Txt> : null}

      <Sheet visible={attachOpen} onClose={() => setAttachOpen(false)} title="Add to message">
        <ListGroup>
          <Row icon="image" title={media.videos && media.photos ? 'Photos and videos' : media.videos ? 'Videos' : 'Photos'}
            subtitle={`Up to ${room} more${media.videos ? ` · videos up to ${info.limits.video_seconds} s` : ''}`} onPress={() => void addFromLibrary()} />
          {media.photos ? <Row icon="camera" title="Take a photo" onPress={() => void addFromCamera()} /> : null}
        </ListGroup>
        <Txt variant="caption" color="textMuted">Locations are removed from photos and videos before anyone else sees them.</Txt>
      </Sheet>
    </View>
  );
});
