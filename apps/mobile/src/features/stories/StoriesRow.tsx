import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Avatar, Button, Sheet, Txt } from '@/components/ui';
import { Icon } from '@/components/icons';
import { useSignedUrl } from '@/features/social/media';
import { useFeature } from '@/lib/appConfig';
import { useSession } from '@/state/session';
import { spacing, usePalette } from '@/theme/tokens';
import { useStoriesRow } from './api';
import { orderStoriesRow } from './order';
import type { StoryRowItem } from './types';

const SIZE = 62;

/** Open someone's stories; swiping left moves on through the rest of the row. */
export function openStories(author: string, queue: string[]) {
  router.push({ pathname: '/stories/[author]', params: { author, queue: queue.join(',') } });
}

function Bubble({ item, label, onPress, ring, children }: { item: Pick<StoryRowItem, 'display_name' | 'avatar_path'>; label: string; onPress: () => void; ring: string; children?: React.ReactNode }) {
  const avatar = useSignedUrl('avatars', item.avatar_path);
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [styles.bubble, { opacity: pressed ? 0.7 : 1 }]}>
      <View>
        <Avatar name={item.display_name} uri={avatar.data} size={SIZE} ring={ring} />
        {children}
      </View>
      <Txt variant="caption" color="text" numberOfLines={1} align="center">{item.display_name.split(/\s+/)[0]}</Txt>
    </Pressable>
  );
}

/**
 * The stories row at the top of Home: your story first (add one, or open yours), then people you follow with
 * stories you can see, unseen first, then the newest. A coloured ring means unseen; grey means seen.
 */
export function StoriesRow() {
  const p = usePalette();
  const { profile, userId } = useSession();
  const row = useStoriesRow();
  const storiesOn = useFeature('stories_enabled');
  const photosOn = useFeature('photo_uploads_enabled');
  const canPost = storiesOn && photosOn;
  const [adding, setAdding] = useState(false);
  const items = useMemo(() => orderStoriesRow(row.data ?? []), [row.data]);
  const mine = items.find((i) => i.is_me);
  const others = items.filter((i) => !i.is_me);
  const queue = others.map((o) => o.author_id);
  const add = (source: 'camera' | 'library') => {
    setAdding(false);
    router.push({ pathname: '/stories/new', params: { source } });
  };

  return (
    <View accessibilityLabel="Stories">
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.md, paddingVertical: spacing.xs }}>
        <Bubble
          item={{ display_name: 'Your story', avatar_path: profile?.avatar_path ?? null }}
          label={mine ? 'Your story. Open it' : canPost ? 'Add to your story' : 'Your story'}
          ring={mine ? p.primary : 'transparent'}
          onPress={() => (mine && userId ? openStories(userId, []) : canPost ? setAdding(true) : undefined)}>
          {canPost ? (
            <Pressable onPress={() => setAdding(true)} accessibilityRole="button" accessibilityLabel="Add to your story" hitSlop={8}
              style={[styles.plus, { backgroundColor: p.primaryFill, borderColor: p.bg }]}>
              <Icon name="plus" color="#FFFFFF" size={14} strokeWidth={2.6} />
            </Pressable>
          ) : null}
        </Bubble>
        {others.map((o) => (
          <Bubble key={o.author_id} item={o} ring={o.unseen_count > 0 ? p.primary : p.borderStrong}
            label={`${o.display_name}'s story${o.story_count > 1 ? `, ${o.story_count} parts` : ''}${o.unseen_count > 0 ? ', not seen yet' : ', seen'}`}
            onPress={() => openStories(o.author_id, queue)} />
        ))}
      </ScrollView>
      <Sheet visible={adding} title="Add to your story" onClose={() => setAdding(false)}>
        <Txt color="textMuted">A photo, with a run sticker and a caption if you like. Your followers, or only the people on your list, see it for a day.</Txt>
        <Button label="Take a photo" icon="camera" onPress={() => add('camera')} />
        <Button label="Choose a photo" icon="image" variant="secondary" onPress={() => add('library')} />
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  bubble: { width: SIZE + 16, alignItems: 'center', gap: spacing.xs },
  plus: { position: 'absolute', right: -2, bottom: -2, width: 24, height: 24, borderRadius: 12, borderWidth: 2, alignItems: 'center', justifyContent: 'center' }
});
