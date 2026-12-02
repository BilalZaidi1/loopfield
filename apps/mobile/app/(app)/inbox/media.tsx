import { useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, ScrollView, View, useWindowDimensions } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Image } from 'expo-image';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { IconButton, Txt } from '@/components/ui';
import { Icon } from '@/components/icons';
import { useChatMediaUrl } from '@/chat/media';
import type { ViewerItem } from '@/features/chat/Attachments';
import { spacing } from '@/theme/tokens';

function parseItems(raw: string | undefined): ViewerItem[] {
  try {
    const list = JSON.parse(raw ?? '[]') as ViewerItem[];
    return Array.isArray(list) ? list.filter((x) => x && (x.k === 'image' || x.k === 'video') && (x.p || x.l)) : [];
  } catch {
    return [];
  }
}

function Video({ uri }: { uri: string }) {
  const player = useVideoPlayer({ uri }, (pl) => {
    pl.loop = false;
    pl.play();
  });
  return <VideoView player={player} style={{ flex: 1 }} nativeControls contentFit="contain" allowsPictureInPicture={false} />;
}

/** One page: a zoomable photo, or a video that plays only while its page is showing. */
function Page({ item, active, width, height }: { item: ViewerItem; active: boolean; width: number; height: number }) {
  const remote = useChatMediaUrl(item.l ? null : item.p || null);
  const poster = useChatMediaUrl(item.k === 'video' && !active && item.t ? item.t : null);
  const uri = item.l || remote.data || null;
  return (
    <View style={{ width, height, alignItems: 'center', justifyContent: 'center' }}>
      {!uri ? (
        remote.error ? <Txt style={{ color: '#FFFFFF' }}>This could not be loaded.</Txt> : <ActivityIndicator color="#FFFFFF" />
      ) : item.k === 'video' ? (
        active ? (
          <View style={{ width, height }}>
            <Video uri={uri} />
          </View>
        ) : (
          <View style={{ width, height, alignItems: 'center', justifyContent: 'center' }}>
            {poster.data ? <Image source={{ uri: poster.data }} style={{ width, height }} contentFit="contain" accessible={false} /> : null}
            <View style={{ position: 'absolute', width: 64, height: 64, borderRadius: 32, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="play" color="#FFFFFF" size={30} />
            </View>
          </View>
        )
      ) : (
        <ScrollView
          style={{ width, height }}
          contentContainerStyle={{ width, height, alignItems: 'center', justifyContent: 'center' }}
          maximumZoomScale={4}
          minimumZoomScale={1}
          centerContent
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}>
          <Image source={{ uri }} style={{ width, height }} contentFit="contain" accessibilityLabel="Photo from the chat" />
        </ScrollView>
      )}
    </View>
  );
}

/** A message's photos and videos, full screen and swipeable (links are short-lived and private to the chat). */
export default function ChatMedia() {
  const params = useLocalSearchParams<{ items?: string; index?: string }>();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const items = useMemo(() => parseItems(params.items), [params.items]);
  const start = Math.min(Math.max(Number(params.index) || 0, 0), Math.max(items.length - 1, 0));
  const [index, setIndex] = useState(start);
  const close = () => (router.canGoBack() ? router.back() : router.replace('/inbox'));

  return (
    <View style={{ flex: 1, backgroundColor: '#000000' }}>
      {items.length ? (
        <FlatList
          data={items}
          horizontal
          pagingEnabled
          initialScrollIndex={start}
          getItemLayout={(_d, i) => ({ length: width, offset: width * i, index: i })}
          keyExtractor={(it, i) => `${i}:${it.p || it.l.slice(-24)}`}
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={(e) => setIndex(Math.round(e.nativeEvent.contentOffset.x / Math.max(width, 1)))}
          onScroll={(e) => {
            const i = Math.round(e.nativeEvent.contentOffset.x / Math.max(width, 1));
            if (i !== index && Math.abs(e.nativeEvent.contentOffset.x - i * width) < 2) setIndex(i);
          }}
          scrollEventThrottle={64}
          renderItem={({ item, index: i }) => <Page item={item} active={i === index} width={width} height={height} />}
        />
      ) : (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <Txt style={{ color: '#FFFFFF' }}>Nothing to show.</Txt>
        </View>
      )}
      <View style={{ position: 'absolute', top: insets.top + spacing.xs, left: spacing.sm, right: spacing.lg, flexDirection: 'row', alignItems: 'center' }}>
        <IconButton icon="close" label="Close" onPress={close} color="#FFFFFF" />
        <View style={{ flex: 1 }} />
        {items.length > 1 ? (
          <Txt variant="label" style={{ color: '#FFFFFF' }} accessibilityLabel={`${index + 1} of ${items.length}`}>
            {`${index + 1} / ${items.length}`}
          </Txt>
        ) : null}
      </View>
    </View>
  );
}
