import { useState } from 'react';
import { FlatList, StyleSheet, useWindowDimensions, View } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { friendlyError, rpc } from '@/lib/api';
import { track } from '@/lib/analytics';
import { fmtArea, fmtDistance } from '@/lib/format';
import { chatApi } from '@/chat/api';
import { useUnits } from '@/state/session';
import { supabase } from '@/lib/supabase';
import { Badge, Banner, Button, Card, confirm, EmptyState, ErrorState, LoadingState, PressableScale, Screen, Section, Txt } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { ClubHeaderArt } from '@/features/clubs/ClubBits';
import { useLayout } from '@/theme/layout';
import { PostCard, useFeed, type PostJson } from '@/features/social/PostCard';
import { chatText, joinText, postingText, roleLabel, useClub, useClubAdmin, useClubStats, useMembershipActions, usePendingPosts, type ClubDetail } from '@/features/clubs/api';
import { useCompetition } from '@/state/competition';
import { EventCard } from '@/features/events/EventCard';
import { useClubEvents } from '@/features/events/api';
import { radius, spacing, usePalette } from '@/theme/tokens';

/** S29 Invitation or join request — identity, visibility, rules and Accept / Request / Join / Decline. */
function JoinPanel({ club }: { club: ClubDetail }) {
  const { join, respond } = useMembershipActions(club.id, club.visibility);
  return (
    <Card accessibilityLabel="Membership">
      <Txt variant="headline">{club.my_state === 'invited' ? 'You are invited' : club.my_state === 'requested' ? 'Request sent' : 'Join this group'}</Txt>
      <Txt color="textMuted">{club.visibility === 'private' ? 'Private group: only members see its posts, members and chat.' : 'Public group: anyone can see it and the posts made in it. Its chat is for members.'}</Txt>
      {club.rules ? (
        <View style={{ gap: spacing.xs }}>
          <Txt variant="label">Rules</Txt>
          <Txt variant="caption">{club.rules}</Txt>
        </View>
      ) : null}
      {club.my_state === 'invited' ? (
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <Button label="Accept" arrow onPress={() => respond.mutate(true)} loading={respond.isPending} style={{ flex: 1 }} />
          <Button label="Decline" variant="ghost" onPress={() => respond.mutate(false)} />
        </View>
      ) : club.my_state === 'requested' ? (
        <Badge icon="clock" label="An admin will review your request" tone="muted" />
      ) : club.join_policy === 'invite_only' ? (
        <Badge icon="lock" label="Joining is by invitation only" tone="muted" />
      ) : (
        <Button label={club.join_policy === 'open' ? 'Join' : 'Request to join'} size="lg" arrow onPress={() => join.mutate()} loading={join.isPending} />
      )}
    </Card>
  );
}

/** The owner offered me ownership: accept (I become owner, they stay as an admin) or decline. */
function OwnershipOffer({ club }: { club: ClubDetail }) {
  const admin = useClubAdmin(club);
  return (
    <Card tone="violet" accessibilityLabel="Ownership offer">
      <Txt variant="headline">{`You are offered ownership of ${club.name}`}</Txt>
      <Txt>{'As owner you can manage admins, branding and settings, and delete the group. The current owner stays as an admin.'}</Txt>
      {admin.respondOffer.error ? <Banner tone="danger" text={friendlyError(admin.respondOffer.error)} /> : null}
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <Button label="Accept" arrow style={{ flex: 1 }} loading={admin.respondOffer.isPending} onPress={() => admin.respondOffer.mutate(true)} />
        <Button label="Decline" variant="ghost" onPress={() => admin.respondOffer.mutate(false)} />
      </View>
    </Card>
  );
}

/** This week in the group (members only): runs, distance and land its members hold now. */
function ClubStatsCard({ clubId }: { clubId: string }) {
  const units = useUnits();
  const stats = useClubStats(clubId);
  const s = stats.data;
  if (!s) return null;
  return (
    <Card>
      <Txt variant="heading">This week</Txt>
      <View style={{ flexDirection: 'row', gap: spacing.md }}>
        {[
          { label: 'Runs', value: String(s.runs_this_week) },
          { label: 'Distance', value: fmtDistance(s.distance_this_week_m, units, 0) },
          { label: 'Runners', value: `${s.runners_this_week}/${s.members}` }
        ].map((x) => (
          <View key={x.label} style={{ flex: 1, gap: 2 }}>
            <Txt variant="metric" tabular numberOfLines={1} style={{ fontSize: 26, lineHeight: 30 }}>{x.value}</Txt>
            <Txt variant="caption">{x.label}</Txt>
          </View>
        ))}
      </View>
      {s.land_held_m2 > 0 ? <Txt color="textMuted">{`Members hold ${fmtArea(s.land_held_m2, units)} on the all-time map right now.`}</Txt> : null}
    </Card>
  );
}

function ActionTile({ icon, label, onPress, count }: { icon: IconName; label: string; onPress: () => void; count?: number | null }) {
  const p = usePalette();
  return (
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel={count ? `${label}, ${count} waiting` : label} style={[styles.tile, { backgroundColor: p.surface }]}>
      <View style={[styles.tileIcon, { backgroundColor: p.primarySoft }]}>
        <Icon name={icon} color={p.primary} size={22} />
      </View>
      <Txt variant="label" numberOfLines={2} align="center">{label}</Txt>
      {count ? <View style={[styles.count, { backgroundColor: p.orange }]}><Txt variant="micro" style={{ color: '#121318' }}>{String(count)}</Txt></View> : null}
    </PressableScale>
  );
}

/** The club's challenges (members only): running and upcoming ones, and a way for organisers to add one. */
function ClubChallenges({ clubId, organizer }: { clubId: string; organizer: boolean }) {
  const events = useClubEvents(clubId);
  const current = (events.data ?? []).filter((e) => e.phase === 'live' || e.phase === 'upcoming' || e.phase === 'finishing');
  if (!organizer && !current.length) return null;
  return (
    <Section title="Challenges" icon="flag">
      {current.map((e) => <EventCard key={e.id} event={e} />)}
      {!current.length ? <Txt color="textMuted">No challenge running. Set one for your members: a distance goal or a land race.</Txt> : null}
      {organizer ? <Button label="Create a challenge" variant="secondary" icon="plus" onPress={() => router.push({ pathname: '/events/new', params: { club: clubId } })} /> : null}
    </Section>
  );
}

/** S30 Group home — chat, posts (as the group's posting rule allows), pinned announcements, members, its race and challenges. */
export default function ClubHome() {
  const p = usePalette();
  const { gutter, contentMax } = useLayout();
  const { id } = useLocalSearchParams<{ id: string }>();
  const club = useClub(id);
  const c = club.data;
  const member = c?.my_state === 'active';
  // Members read everything; anyone may read the posts made in a public group since 3 Dec.
  const readable = Boolean(member || (c && c.visibility === 'public'));
  const feed = useFeed('club_feed', { p_club: id }, readable);
  const mine = usePendingPosts(id, Boolean(member && (c?.my_pending_posts ?? 0) > 0 && c?.my_role === 'member'));
  const pins = useQuery({
    queryKey: ['club_pins', id],
    enabled: Boolean(member),
    queryFn: async () => {
      const { data, error } = await supabase().from('club_pins').select('post_id').eq('club_id', id!).limit(3);
      if (error) throw error;
      const posts = await Promise.all((data ?? []).map((r) => rpc<PostJson | null>('post_detail', { p_post: r.post_id })));
      return posts.filter((x): x is PostJson => Boolean(x));
    }
  });
  const { competitions, select } = useCompetition();
  const clubCompetition = competitions.find((x) => x.club_id === id);
  const { leave } = useMembershipActions(id!, c?.visibility ?? 'public');
  const { width } = useWindowDimensions();
  const [chatError, setChatError] = useState<string | null>(null);
  const openChat = async () => {
    setChatError(null);
    try {
      const conversation = await chatApi.openGroup(id!);
      track('club_action', { action: 'chat_opened', club_kind: 'group', visibility: c?.visibility ?? 'private' });
      router.push({ pathname: '/inbox/[id]', params: { id: conversation } });
    } catch (e) {
      setChatError(friendlyError(e));
    }
  };

  if (club.isLoading) return <Screen><Stack.Screen options={{ title: 'Group' }} /><LoadingState variant="cards" /></Screen>;
  if (club.error) return <Screen><Stack.Screen options={{ title: 'Group' }} /><ErrorState error={club.error} onRetry={() => void club.refetch()} /></Screen>;
  if (!c) return <Screen><Stack.Screen options={{ title: 'Group' }} /><EmptyState icon="clubs" title="This group is not available" body="It may be private, removed, or you may have been removed from it." /></Screen>;
  const organizer = c.my_role === 'owner' || c.my_role === 'organizer';
  const canPost = c.posting_policy !== 'organizers' || organizer;
  const waiting = (c.pending_posts ?? 0) + (c.pending_requests ?? 0);
  const coverWidth = Math.min(contentMax, width) - gutter * 2;

  const header = (
    <View style={{ gap: spacing.lg, marginBottom: spacing.sm }}>
      <Stack.Screen options={{ title: 'Group' }} />
      <ClubHeaderArt club={c} width={coverWidth} height={148} ring={p.bg} />
      <View style={{ gap: spacing.sm }}>
        <Txt variant="display" style={{ fontSize: 32, lineHeight: 36 }}>{c.name}</Txt>
        <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
          <Badge tone="violet" icon="clubs" label="Group" />
          <Badge tone="muted" icon={c.visibility === 'private' ? 'lock' : 'eye'} label={c.visibility === 'private' ? 'Private' : 'Public'} />
          <Badge tone="muted" icon="user" label={joinText(c.join_policy)} />
          {c.city_label ? <Badge tone="muted" icon="pin" label={c.city_label} /> : null}
          <Badge tone="muted" icon="user" label={`${c.member_count} members`} />
        </View>
        {c.description ? <Txt>{c.description}</Txt> : null}
        {c.organizers.length ? <Txt variant="caption">{c.organizers.map((o) => `${o.display_name} (${roleLabel(o.role as 'owner' | 'organizer')})`).join(', ')}</Txt> : null}
      </View>
      {c.status !== 'active' ? <Banner tone="warning" text="This group is suspended." /> : null}
      {c.ownership_offer?.to_me ? <OwnershipOffer club={c} /> : null}
      {!member ? <JoinPanel club={c} /> : null}
      {member ? (
        <View style={styles.tiles}>
          <ActionTile icon="chat" label="Chat" onPress={() => void openChat()} />
          {canPost ? <ActionTile icon="edit" label="Post" onPress={() => router.push({ pathname: '/compose', params: { club: c.id } })} /> : null}
          <ActionTile icon="user" label="Members" onPress={() => router.push({ pathname: '/club/[id]/members', params: { id: c.id } })} />
          <ActionTile icon="medal" label="Rankings" onPress={() => router.push({ pathname: '/club/[id]/rankings', params: { id: c.id } })} />
          {organizer ? <ActionTile icon="settings" label="Manage" count={waiting} onPress={() => router.push({ pathname: '/club/[id]/organizer', params: { id: c.id } })} /> : null}
        </View>
      ) : null}
      {member ? <Txt variant="caption">{`${postingText(c.posting_policy)} · ${chatText(c.chat_policy)}`}</Txt> : null}
      {organizer && c.pending_posts ? (
        <Banner tone="info" text={`${c.pending_posts} ${c.pending_posts === 1 ? 'post is' : 'posts are'} waiting for approval.`}
          action={{ label: 'Review', onPress: () => router.push({ pathname: '/club/[id]/organizer', params: { id: c.id, section: 'approval' } }) }} />
      ) : null}
      {!organizer && mine.data?.length ? (
        <Section title="Waiting for approval" icon="clock" subtitle="Only you and the group's admins can see these until an admin approves them.">
          {mine.data.map((post) => <PostCard key={post.id} post={post} />)}
        </Section>
      ) : null}
      {chatError ? <Banner tone="danger" text={chatError} /> : null}
      {member ? <ClubStatsCard clubId={c.id} /> : null}
      {member && clubCompetition ? (
        <Card tone="orange">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <Icon name="hexagon" color="#121318" size={22} />
            <Txt variant="heading" style={{ flex: 1 }}>Group race</Txt>
          </View>
          <Txt color="textMuted">{`Land and route titles in ${clubCompetition.name} are separate from the all-time map and the public race.`}</Txt>
          <Button label="Open on the map" arrow onPress={() => { select(clubCompetition.id); router.push('/map'); }} />
        </Card>
      ) : null}
      {member ? <ClubChallenges clubId={c.id} organizer={organizer} /> : null}
      {member && pins.data?.length ? (
        <Section title="Announcements" icon="bell">
          {pins.data.slice(0, 3).map((post) => <PostCard key={post.id} post={post} />)}
        </Section>
      ) : null}
      {readable ? <Txt variant="headline">Posts</Txt> : null}
      {!member && readable ? <Txt variant="caption">{'Posts made in this public group since 3 December. Join to post, and to see the chat.'}</Txt> : null}
    </View>
  );

  const items = feed.data?.pages.flat() ?? [];
  return (
    <FlatList
      style={{ backgroundColor: p.bg }}
      contentContainerStyle={{ paddingHorizontal: gutter, paddingTop: spacing.sm, paddingBottom: spacing.huge, gap: spacing.lg, width: '100%', maxWidth: contentMax, alignSelf: 'center' }}
      data={readable ? items : []}
      keyExtractor={(i) => i.id}
      renderItem={({ item }) => <PostCard post={item} />}
      ListHeaderComponent={header}
      ListEmptyComponent={readable ? (feed.isLoading ? <LoadingState /> : <EmptyState icon="chat" title="No posts yet" body={member ? 'Be the first to post in this group.' : 'Posts made here appear in this list.'} />) : undefined}
      onEndReached={() => feed.hasNextPage && !feed.isFetchingNextPage && void feed.fetchNextPage()}
      ListFooterComponent={
        member ? (
          <Button variant="ghost" icon="logout" label="Leave group" onPress={() => c.my_role === 'owner' && c.member_count > 1
            ? confirm('Choose a new owner first',
                'You own this group. Offer ownership to a member in Manage; once they accept you become an admin and can leave. Everyone else stays.',
                'Open Manage', () => router.push({ pathname: '/club/[id]/organizer', params: { id: c.id } }), false)
            : confirm(
                'Leave this group?',
                c.my_role === 'owner' ? 'You are the only member, so leaving closes the group for good.' : c.join_policy === 'invite_only' ? 'Only a member can invite you back.' : 'You can rejoin later.',
                'Leave', () => leave.mutate())} />
        ) : undefined
      }
    />
  );
}

const styles = StyleSheet.create({
  tiles: { flexDirection: 'row', gap: spacing.sm },
  tile: { flex: 1, minHeight: 96, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center', gap: spacing.sm, padding: spacing.sm },
  tileIcon: { width: 44, height: 44, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  count: { position: 'absolute', top: 8, right: 8, minWidth: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5 }
});
