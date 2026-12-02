import { ActivityIndicator, ScrollView, View, useWindowDimensions } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Image } from 'expo-image';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { IconButton, Txt } from '@/components/ui';
import { useChatMediaUrl } from '@/chat/media';
import { spacing } from '@/theme/tokens';

function Video({ uri }: { uri: string }) {
  const player = useVideoPlayer({ uri }, (pl) => {
    pl.loop = false;
    pl.play();
  });
  return <VideoView player={player} style={{ flex: 1 }} nativeControls contentFit="contain" allowsPictureInPicture={false} />;
}

/** A chat photo or video on its own, full screen (the link is short-lived and private to the chat). */
export default function ChatMedia() {
  const { kind, path, local } = useLocalSearchParams<{ kind: 'image' | 'video'; path?: string; local?: string }>();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const remote = useChatMediaUrl(path || null);
  const uri = local || remote.data || null;
  const close = () => (router.canGoBack() ? router.back() : router.replace('/inbox'));
  return (
    <View style={{ flex: 1, backgroundColor: '#000000' }}>
      {!uri ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm }}>
          {remote.error ? <Txt style={{ color: '#FFFFFF' }}>This could not be loaded.</Txt> : <ActivityIndicator color="#FFFFFF" />}
        </View>
      ) : kind === 'video' ? (
        <Video uri={uri} />
      ) : (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ width, height, alignItems: 'center', justifyContent: 'center' }}
          maximumZoomScale={4}
          minimumZoomScale={1}
          centerContent
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}>
          <Image source={{ uri }} style={{ width, height }} contentFit="contain" accessibilityLabel="Photo from the chat" />
        </ScrollView>
      )}
      <View style={{ position: 'absolute', top: insets.top + spacing.xs, left: spacing.sm }}>
        <IconButton icon="close" label="Close" onPress={close} color="#FFFFFF" />
      </View>
    </View>
  );
}
