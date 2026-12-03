import { useState, type ReactNode } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { rpc } from '@/lib/api';
import { track } from '@/lib/analytics';
import { Button, Card, EmptyState, ErrorState, LoadingState, OfflineBanner, Section, Segmented, Txt } from '@/components/ui';
import { HomeActions, TopBar } from '@/components/TopBar';
import { PostCard, useFeed, type PostJson } from '@/features/social/PostCard';
import { useMyClubs } from '@/features/clubs/api';
import { StoriesRow } from '@/features/stories/StoriesRow';
import { useStoriesInvalidate } from '@/features/stories/api';
import { homeFeedDefault, type HomeFeed } from '@/features/social/homeFeed';
import { countryName } from '@/lib/countries';
import { useSession } from '@/state/session';
import { isSuspended, SuspendedNotice } from '@/components/Notices';
import { useLayout } from '@/theme/layout';
import { spacing, usePalette } from '@/theme/tokens';

function greeting(name: string | undefined): string {
  const h = new Date().getHours();
  const part = h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  const first = name?.trim().split(/\s+/)[0];
  return first && first !== 'New' ? `${part}, ${first}` : part;
}

/**
 * S06 Home — stories from people you follow, then the Following / Discover feed with the composer. The header
 * holds Search (people), Groups and Notifications. Running numbers live on Progress; Go starts a run.
 */
export default function Home() {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const { gutter, contentMax } = useLayout();
  const { profile, userId } = useSession();
  const following = useQuery({
    queryKey: ['connections', userId, 'following'],
    enabled: Boolean(userId),
    queryFn: () => rpc<{ user_id: string; handle: string; display_name: string; state: string }[]>('connections', { p_profile: userId, p_kind: 'following', p_limit: 100 })
  });
  const groups = useMyClubs();
  // You start on Discover while you follow nobody and belong to no group; your own choice wins after that.
  const [chosen, setChosen] = useState<HomeFeed | null>(null);
  const fallback = homeFeedDefault({
    following: following.data?.length,
    groups: groups.data?.filter((g) => g.state === 'active').length,
    failed: Boolean(following.error || groups.error)
  });
  const feed: HomeFeed = chosen ?? fallback ?? 'following';
  const decided = Boolean(chosen ?? fallback);
  // Discover: public posts from runners (and public groups) in the city, else the country, on your profile.
  const city = profile?.city_label?.trim() || null;
  const country = profile?.country_code ?? null;
  const place = country ? (city ? { p_country: country, p_city: city } : { p_country: country }) : null;
  const q = useFeed(feed === 'following' ? 'feed_following' : 'feed_discover', feed === 'following' ? {} : place ?? {}, decided && (feed === 'following' || Boolean(place)));
  const items: PostJson[] = q.data?.pages.flat() ?? [];
  const refreshStories = useStoriesInvalidate();

  const choose = (v: HomeFeed) => {
    setChosen(v);
    track('feed_viewed', { feed: v, page: 1 });
  };
  const refresh = () => {
    void q.refetch();
    void following.refetch();
    void groups.refetch();
    refreshStories();
  };

  const header = (
    <View style={{ gap: spacing.lg, paddingTop: insets.top + spacing.xs }}>
      <TopBar title="Home" subtitle={greeting(profile?.display_name)} actions={<HomeActions />} />
      <OfflineBanner />
      {isSuspended(profile?.status) ? <SuspendedNotice what="account" /> : null}
      <StoriesRow />
      <Section title="Feed" icon="chat" action={<Button label="Write" icon="edit" size="sm" variant="secondary" onPress={() => router.push('/compose')} />}>
        <Segmented label="Feed" value={feed} onChange={choose} options={[{ value: 'following', label: 'Following' }, { value: 'discover', label: 'Discover' }]} />
      </Section>
    </View>
  );

  let empty: ReactNode = null;
  if (!decided || q.isLoading) empty = <LoadingState label="Loading posts…" />;
  else if (feed === 'discover' && !place) {
    empty = <EmptyState icon="pin" title="Add your city" body="Discover shows public posts from runners and public groups in your city. Add your city and country to your profile." action={{ label: 'Add city', onPress: () => router.push('/settings/profile') }} />;
  } else if (q.error) empty = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else
    empty =
      feed === 'following' ? (
        <FindPeople onDiscover={() => choose('discover')} />
      ) : (
        <EmptyState icon="globe" title={`No public posts in ${city ?? countryName(country) ?? 'your area'} yet`} body="Posts appear here when runners there share publicly, or post in a public group." action={{ label: 'Find people', onPress: () => router.push('/discover') }} />
      );

  return (
    <FlatList
      style={{ backgroundColor: p.bg }}
      contentContainerStyle={{ paddingHorizontal: gutter, paddingBottom: spacing.huge, gap: spacing.lg, width: '100%', maxWidth: contentMax, alignSelf: 'center' }}
      data={!decided || (feed === 'discover' && !place) ? [] : items}
      keyExtractor={(i) => i.id}
      renderItem={({ item }) => <PostCard post={item} />}
      ListHeaderComponent={header}
      ListEmptyComponent={<View style={{ marginTop: spacing.sm }}>{empty}</View>}
      onEndReached={() => {
        if (q.hasNextPage && !q.isFetchingNextPage) {
          void q.fetchNextPage();
          track('feed_viewed', { feed, page: (q.data?.pages.length ?? 1) + 1 });
        }
      }}
      onEndReachedThreshold={0.5}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={refresh} tintColor={p.primary} colors={[p.primaryFill]} />}
      ListFooterComponent={q.isFetchingNextPage ? <LoadingState variant="spinner" label="Loading more…" /> : undefined}
    />
  );
}

/** Following is empty: ways to find people and groups. */
function FindPeople({ onDiscover }: { onDiscover: () => void }) {
  return (
    <Card>
      <Txt variant="heading">Find people and groups</Txt>
      <Txt color="textMuted">Posts from people you follow and from your groups show here.</Txt>
      <View style={{ gap: spacing.sm }}>
        <Button label="See Discover" icon="globe" onPress={onDiscover} />
        <Button label="Search for people" icon="search" variant="secondary" onPress={() => router.push('/discover')} />
        <Button label="Browse groups" icon="clubs" variant="secondary" onPress={() => router.push('/clubs')} />
      </View>
    </Card>
  );
}
