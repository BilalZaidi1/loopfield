import { useMemo, useState } from 'react';
import { Stack } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Avatar, Badge, Banner, Button, EmptyState, ErrorState, ListGroup, LoadingState, Row, Screen, Section, TextField, Txt } from '@/components/ui';
import { useSignedUrl } from '@/features/social/media';
import { storiesApi, useStoryList } from '@/features/stories/api';
import type { StoryListMember } from '@/features/stories/types';
import { friendlyError, rpc } from '@/lib/api';
import { useSession } from '@/state/session';

interface Follower { user_id: string; handle: string; display_name: string; avatar_path: string | null }

function Face({ name, path }: { name: string; path: string | null }) {
  const uri = useSignedUrl('avatars', path);
  return <Avatar name={name} uri={uri.data} size={40} />;
}

/**
 * My list: the followers who see stories shared with My list. Only followers can be added; someone who stops
 * following you stays listed but sees nothing until they follow you again.
 */
export default function StoryList() {
  const { userId } = useSession();
  const list = useStoryList();
  const followers = useQuery({
    queryKey: ['connections', userId, 'followers'],
    enabled: Boolean(userId),
    queryFn: () => rpc<Follower[]>('connections', { p_profile: userId, p_kind: 'followers', p_limit: 500 })
  });
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const onList = useMemo(() => new Set((list.data ?? []).map((m) => m.user_id)), [list.data]);
  const needle = filter.trim().toLowerCase().replace(/^@/, '');
  const candidates = (followers.data ?? []).filter((f) => !onList.has(f.user_id) && (!needle || f.handle.toLowerCase().includes(needle) || f.display_name.toLowerCase().includes(needle)));

  const set = async (user: string, on: boolean) => {
    setBusy(user);
    setError(null);
    try {
      await storiesApi.setListMember(user, on);
      await list.refetch();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Screen onRefresh={() => { void list.refetch(); void followers.refetch(); }} refreshing={list.isRefetching}>
      <Stack.Screen options={{ title: 'My list' }} />
      <Txt color="textMuted">Stories you share with My list go only to these people. You choose for each story: all your followers, or My list. People aren’t told when you add or remove them.</Txt>
      {error ? <Banner tone="danger" text={error} /> : null}
      <Section title={list.data ? `On your list (${list.data.length})` : 'On your list'} icon="clubs">
        {list.isLoading ? <LoadingState rows={2} /> : list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : list.data?.length ? (
          <ListGroup>
            {list.data.map((m: StoryListMember) => (
              <Row key={m.user_id} leading={<Face name={m.display_name} path={m.avatar_path} />} title={m.display_name} subtitle={`@${m.handle}`}
                right={m.follows_me ? <Button size="sm" variant="ghost" label="Remove" onPress={() => void set(m.user_id, false)} loading={busy === m.user_id} />
                  : <Badge label="Not following you" tone="muted" />}
                onPress={m.follows_me ? undefined : () => void set(m.user_id, false)}
                accessibilityLabel={m.follows_me ? undefined : `${m.display_name} no longer follows you, so they see nothing. Tap to remove them from your list`} />
            ))}
          </ListGroup>
        ) : <EmptyState icon="clubs" title="Your list is empty" body="Add followers below. Stories shared with My list go only to them." />}
      </Section>
      <Section title="Add followers" icon="plus">
        <TextField label="Search your followers" value={filter} onChangeText={setFilter} autoCapitalize="none" placeholder="Name or @handle" />
        {followers.isLoading ? <LoadingState rows={2} /> : followers.error ? <ErrorState error={followers.error} onRetry={() => void followers.refetch()} /> : candidates.length ? (
          <ListGroup>
            {candidates.slice(0, 100).map((f) => (
              <Row key={f.user_id} leading={<Face name={f.display_name} path={f.avatar_path} />} title={f.display_name} subtitle={`@${f.handle}`}
                right={<Button size="sm" variant="secondary" label="Add" onPress={() => void set(f.user_id, true)} loading={busy === f.user_id} />} />
            ))}
          </ListGroup>
        ) : <Txt color="textMuted">{followers.data?.length ? (needle ? 'No follower matches that.' : 'Everyone who follows you is on your list.') : 'Nobody follows you yet. Only followers can be added.'}</Txt>}
      </Section>
    </Screen>
  );
}
