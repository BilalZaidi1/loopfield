import { useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Image } from 'expo-image';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Avatar, Button, IconButton, ListGroup, LoadingState, Row, Sheet, Txt, confirm } from '@/components/ui';
import { Icon } from '@/components/icons';
import { useSignedUrl } from '@/features/social/media';
import { QUICK_REACTIONS, storiesApi, useStoriesInvalidate, useStoriesOf, useStoryViewers } from '@/features/stories/api';
import { firstUnseenIndex, nextAuthor, previousAuthor, storyAge } from '@/features/stories/order';
import type { ReplyBlock, StoriesOf, StoryItem } from '@/features/stories/types';
import { friendlyError } from '@/lib/api';
import { track } from '@/lib/analytics';
import { useReducedMotion } from '@/theme/motion';
import { spacing } from '@/theme/tokens';

/** How long each story stays up before the next one. */
const DURATION_MS = 5000;
const TICK_MS = 50;

function blockText(block: ReplyBlock, name: string): string {
  switch (block) {
    case 'request_pending': return `Waiting for ${name} to answer your message.`;
    case 'replies_off': return `${name} doesn't take messages.`;
    case 'messaging_suspended': return 'Messaging is paused for your account.';
    case 'closed': return `You can't message ${name} right now.`;
    default: return `You can't reply to this story.`;
  }
}

/**
 * The story viewer: full screen, a bar per story, tap right or left for next or previous, hold to pause, swipe
 * down to close and swipe left for the next person. Someone else's story has a reply field and a row of emoji
 * (replies arrive in their Messages); your own shows who has seen it.
 */
export default function StoryViewer() {
  const params = useLocalSearchParams<{ author: string; queue?: string }>();
  const queue = useMemo(() => (params.queue ? params.queue.split(',').filter(Boolean) : []), [params.queue]);
  const [author, setAuthor] = useState(params.author);
  const q = useStoriesOf(author);
  const data: StoriesOf | null | undefined = q.data;
  const stories = data?.stories ?? [];
  // Where you are in this person's stories; until you move, their first one you haven't seen.
  const [picked, setPicked] = useState<{ author: string; index: number } | null>(null);
  const index: number | null = picked?.author === author ? picked.index : data && data.stories.length ? firstUnseenIndex(data.stories) : null;
  const setIndex = (i: number) => setPicked({ author, index: i });
  const story: StoryItem | null = index != null ? stories[index] ?? null : null;
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const invalidate = useStoriesInvalidate();

  const [progress, setProgress] = useState(0);
  const progressRef = useRef(0);
  const restart = () => {
    progressRef.current = 0;
    setProgress(0);
  };
  const [held, setHeld] = useState(false);
  const [typing, setTyping] = useState(false);
  const [sheet, setSheet] = useState<'menu' | 'viewers' | null>(null);
  const [loadedUri, setLoadedUri] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const picture = useSignedUrl('story-media', story?.path);
  const viewers = useStoryViewers(sheet === 'viewers' ? story?.id : null);
  const seenHere = useRef(new Set<string>());

  const name = data?.author?.display_name ?? 'Runner';
  const first = name.split(/\s+/)[0] ?? name;
  const paused = held || typing || sheet !== null || sending || !picture.data || loadedUri !== picture.data;

  const close = () => {
    invalidate(author);
    if (router.canGoBack()) router.back();
    else router.replace('/home');
  };
  const goAuthor = (next: string | null) => {
    if (!next) return close();
    invalidate(author);
    setAuthor(next);
    setPicked(null);
    restart();
    setNote(null);
    setReply('');
  };
  const next = () => {
    if (index != null && index < stories.length - 1) {
      setIndex(index + 1);
      restart();
    } else goAuthor(nextAuthor(queue, author));
  };
  const previous = () => {
    if (index != null && index > 0) {
      setIndex(index - 1);
      restart();
    } else {
      const before = previousAuthor(queue, author);
      if (before) goAuthor(before);
      else restart();
    }
  };

  // Count a view once per story (never your own), as soon as it shows.
  useEffect(() => {
    if (!story || !data || loadedUri !== picture.data || seenHere.current.has(story.id)) return;
    seenHere.current.add(story.id);
    track('story_viewed', { own: data.is_me });
    if (!data.is_me && !story.seen) void storiesApi.view(story.id).catch(() => undefined);
  }, [story?.id, loadedUri, picture.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // The clock: each story stays up for DURATION_MS unless held, typing, a sheet is open or the picture loads.
  useEffect(() => {
    if (paused || !story) return;
    const t = setInterval(() => {
      progressRef.current = Math.min(1, progressRef.current + TICK_MS / DURATION_MS);
      setProgress(progressRef.current);
      if (progressRef.current >= 1) {
        clearInterval(t);
        next();
      }
    }, TICK_MS);
    return () => clearInterval(t);
  }, [paused, story?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const swipe = usePanGesture({
    runOnJS: true,
    minDistance: 24,
    onDeactivate: (e) => {
      if (e.translationY > 90 && e.translationY > Math.abs(e.translationX)) close();
      else if (e.translationX < -70 && -e.translationX > Math.abs(e.translationY)) goAuthor(nextAuthor(queue, author));
      else if (e.translationX > 70 && e.translationX > Math.abs(e.translationY)) {
        const before = previousAuthor(queue, author);
        if (before) goAuthor(before);
      }
    }
  });

  const send = async (body: string, kind: 'text' | 'emoji') => {
    if (!story || !body.trim()) return;
    setSending(true);
    setNote(null);
    try {
      const res = await storiesApi.reply(story.id, body.trim());
      track('story_replied', { kind, request: res.request });
      setReply('');
      setNote(res.request ? `Sent as a message request. You can send more once ${first} answers.` : 'Sent. Your reply is in Messages.');
      if (res.request) void q.refetch();
    } catch (e) {
      setNote(friendlyError(e));
    } finally {
      setSending(false);
    }
  };

  const remove = () => {
    if (!story) return;
    setSheet(null);
    confirm('Delete this story?', 'It disappears for everyone now.', 'Delete', () => {
      void (async () => {
        try {
          await storiesApi.remove(story.id);
          invalidate(author);
          if (stories.length <= 1) close();
          else {
            await q.refetch();
            setIndex(Math.max(0, Math.min(index ?? 0, stories.length - 2)));
            restart();
          }
        } catch (e) {
          setNote(friendlyError(e));
        }
      })();
    });
  };
  const toggleMute = async () => {
    if (!data?.author) return;
    setSheet(null);
    try {
      await storiesApi.muteStories(data.author.id, !data.muted);
      invalidate(author);
      if (!data.muted) close();
    } catch (e) {
      setNote(friendlyError(e));
    }
  };

  if (q.isLoading) {
    return <View style={styles.root}><LoadingState variant="spinner" label="Loading the story…" /></View>;
  }
  if (!data || !story) {
    // Their stories ended (or were removed) since the row loaded: move on, or close.
    const after = nextAuthor(queue, author);
    return (
      <View style={[styles.root, styles.center, { paddingTop: insets.top }]}>
        <Txt style={{ color: '#FFFFFF' }} align="center">{q.error ? friendlyError(q.error) : 'This story is no longer available.'}</Txt>
        {after ? <Button label="Next story" onPress={() => goAuthor(after)} /> : null}
        <Button label="Close" variant="secondary" onPress={close} />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <GestureDetector gesture={swipe}>
        <View style={{ flex: 1 }}>
          {picture.data ? (
            <Image source={{ uri: picture.data }} style={StyleSheet.absoluteFill} contentFit="contain" transition={reduceMotion ? 0 : 120}
              accessibilityLabel={`Story from ${name}${story.caption ? `: ${story.caption}` : ''}`} accessible
              onLoad={() => setLoadedUri(picture.data!)} onError={() => setLoadedUri(picture.data!)} />
          ) : null}
          {loadedUri !== picture.data ? <View style={[StyleSheet.absoluteFill, styles.center]} pointerEvents="none"><LoadingState variant="spinner" label="Loading the picture…" /></View> : null}
          <View style={[StyleSheet.absoluteFill, { flexDirection: 'row' }]}>
            <Pressable style={{ flex: 1 }} onPress={previous} onLongPress={() => setHeld(true)} onPressOut={() => setHeld(false)} delayLongPress={220}
              accessibilityRole="button" accessibilityLabel="Previous story" />
            <Pressable style={{ flex: 2 }} onPress={next} onLongPress={() => setHeld(true)} onPressOut={() => setHeld(false)} delayLongPress={220}
              accessibilityRole="button" accessibilityLabel="Next story" />
          </View>
          <View style={[styles.top, { paddingTop: insets.top + spacing.xs }]} pointerEvents="box-none">
            <View style={styles.bars} accessible accessibilityLabel={`Story ${index! + 1} of ${stories.length}`}>
              {stories.map((s, i) => (
                <View key={s.id} style={styles.bar}>
                  <View style={[styles.barFill, { width: `${i < index! ? 100 : i === index ? Math.round(progress * 100) : 0}%` }]} />
                </View>
              ))}
            </View>
            <View style={styles.head}>
              <Pressable style={styles.who} onPress={() => { if (data.author && !data.is_me) router.push({ pathname: '/profile/[id]', params: { id: data.author.id } }); }}
                accessibilityRole="button" accessibilityLabel={data.is_me ? 'Your story' : `Open ${name}'s profile`}>
                <AuthorPicture name={name} path={data.author?.avatar_path ?? null} />
                <Txt variant="label" style={{ color: '#FFFFFF', flexShrink: 1 }} numberOfLines={1}>{data.is_me ? 'Your story' : name}</Txt>
                <Txt variant="caption" style={{ color: 'rgba(255,255,255,0.72)' }}>{storyAge(story.created_at)}</Txt>
              </Pressable>
              <IconButton icon="more" label="Story options" color="#FFFFFF" onPress={() => setSheet('menu')} />
              <IconButton icon="close" label="Close stories" color="#FFFFFF" onPress={close} />
            </View>
          </View>
        </View>
      </GestureDetector>

      <View style={[styles.bottom, { paddingBottom: Math.max(insets.bottom, spacing.sm) }]}>
        {note ? <Txt variant="caption" style={{ color: '#FFFFFF' }} align="center">{note}</Txt> : null}
        {data.is_me ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
            <Pressable onPress={() => setSheet('viewers')} accessibilityRole="button" accessibilityLabel={`Seen by ${story.view_count ?? 0}. Open the list`} style={styles.seen}>
              <Icon name="eye" color="#FFFFFF" size={18} />
              <Txt variant="label" style={{ color: '#FFFFFF' }}>{`Seen by ${story.view_count ?? 0}`}</Txt>
            </Pressable>
            {story.status === 'processing' ? <Txt variant="caption" style={{ color: 'rgba(255,255,255,0.72)', flex: 1 }}>Getting it ready: only you can see it for now.</Txt> : null}
          </View>
        ) : data.reply_block ? (
          <Txt variant="caption" style={{ color: 'rgba(255,255,255,0.8)' }} align="center">{blockText(data.reply_block, first)}</Txt>
        ) : (
          <>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }} keyboardShouldPersistTaps="handled">
              {QUICK_REACTIONS.map((e) => (
                <Pressable key={e} onPress={() => void send(e, 'emoji')} disabled={sending} accessibilityRole="button" accessibilityLabel={`Reply with ${e}`} style={styles.emoji}>
                  <Txt style={{ fontSize: 26, lineHeight: 32 }}>{e}</Txt>
                </Pressable>
              ))}
            </ScrollView>
            <View style={styles.replyRow}>
              <TextInput value={reply} onChangeText={setReply} placeholder={`Reply to ${first}…`} placeholderTextColor="rgba(255,255,255,0.6)" maxLength={2000}
                onFocus={() => setTyping(true)} onBlur={() => setTyping(false)} style={styles.input} accessibilityLabel={`Reply to ${first}`} returnKeyType="send"
                onSubmitEditing={() => void send(reply, 'text')} />
              <IconButton icon="send" label="Send reply" color="#FFFFFF" onPress={() => void send(reply, 'text')} disabled={!reply.trim() || sending} />
            </View>
          </>
        )}
      </View>

      <Sheet visible={sheet === 'menu'} title={data.is_me ? 'Your story' : `${first}'s stories`} onClose={() => setSheet(null)}>
        {data.is_me ? (
          <>
            <Button label={`Seen by ${story.view_count ?? 0}`} icon="eye" variant="secondary" onPress={() => setSheet('viewers')} />
            <Button label="Edit My list" icon="edit" variant="secondary" onPress={() => { setSheet(null); router.push('/settings/story-list'); }} />
            <Button label="Delete story" icon="trash" variant="danger" onPress={remove} />
          </>
        ) : (
          <>
            <Button label={data.muted ? `Show ${first}'s stories again` : `Mute ${first}'s stories`} icon="volume-off" variant="secondary" onPress={() => void toggleMute()} />
            <Button label="Report story" icon="flag" variant="secondary" onPress={() => { setSheet(null); router.push({ pathname: '/report', params: { type: 'story', id: story.id } }); }} />
          </>
        )}
      </Sheet>

      <Sheet visible={sheet === 'viewers'} title={`Seen by ${story.view_count ?? 0}`} onClose={() => setSheet(null)}>
        {viewers.isLoading ? <LoadingState rows={2} /> : viewers.data?.length ? (
          <ListGroup>
            {viewers.data.map((v) => (
              <Row key={v.user_id} leading={<Avatar name={v.display_name} size={36} />} title={v.display_name} subtitle={`@${v.handle} · ${storyAge(v.viewed_at)}`}
                onPress={() => { setSheet(null); router.push({ pathname: '/profile/[id]', params: { id: v.user_id } }); }} />
            ))}
          </ListGroup>
        ) : <Txt color="textMuted">Nobody has seen it yet.</Txt>}
        <Txt variant="caption">Only you see who viewed your story.</Txt>
      </Sheet>
    </KeyboardAvoidingView>
  );
}

function AuthorPicture({ name, path }: { name: string; path: string | null }) {
  const uri = useSignedUrl('avatars', path);
  return <Avatar name={name} uri={uri.data} size={32} />;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000' },
  center: { alignItems: 'center', justifyContent: 'center', gap: spacing.lg, padding: spacing.xl },
  top: { position: 'absolute', left: 0, right: 0, top: 0, paddingHorizontal: spacing.sm, gap: spacing.xs },
  bars: { flexDirection: 'row', gap: 4, paddingHorizontal: spacing.xs },
  bar: { flex: 1, height: 3, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.35)', overflow: 'hidden' },
  barFill: { height: 3, backgroundColor: '#FFFFFF' },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  who: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.xs },
  bottom: { gap: spacing.sm, paddingHorizontal: spacing.md, paddingTop: spacing.sm, backgroundColor: '#000000' },
  seen: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.md, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.14)' },
  emoji: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.1)' },
  replyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  input: { flex: 1, minHeight: 44, borderRadius: 22, borderWidth: 1, borderColor: 'rgba(255,255,255,0.45)', color: '#FFFFFF', paddingHorizontal: spacing.lg, fontSize: 16 }
});
