import { useState } from 'react';
import { View } from 'react-native';
import { router, Stack } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { friendlyError, rpc } from '@/lib/api';
import { useFeature } from '@/lib/appConfig';
import { PausedNote, SuspendedNotice, useSuspended } from '@/components/Notices';
import { track } from '@/lib/analytics';
import { Badge, Banner, Button, Screen, Segmented, TextField, Txt } from '@/components/ui';
import { CHAT_OPTIONS, POSTING_OPTIONS, type ChatPolicy, type JoinPolicy, type PostingPolicy } from '@/features/clubs/api';
import { useDistricts } from '@/features/profile/districts';
import { placeText } from '@/features/profile/location';
import { useSession } from '@/state/session';
import { spacing } from '@/theme/tokens';

/**
 * Start a group: a private crew or a public running club, with who can see it, how people join, how members
 * post and who writes in its chat. The creator becomes the owner. Logo, cover and colour are added afterwards
 * in Manage.
 */
export default function CreateGroup() {
  const qc = useQueryClient();
  const { profile } = useSession();
  const districts = useDistricts();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [rules, setRules] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'private'>('private');
  const [joinPolicy, setJoinPolicy] = useState<JoinPolicy>('invite_only');
  const [posting, setPosting] = useState<PostingPolicy>('members');
  const [chat, setChat] = useState<ChatPolicy>('everyone');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const district = districts.data?.find((d) => d.id === profile?.district_id) ?? null;
  const creationOn = useFeature('club_creation_enabled');
  const suspended = useSuspended();

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const id = await rpc<string>('create_club', {
        p_kind: 'group',
        p_name: name.trim(),
        p_visibility: visibility,
        p_join_policy: visibility === 'private' && joinPolicy === 'open' ? 'request' : joinPolicy,
        p_description: description.trim() || null,
        p_rules: rules.trim() || null,
        p_posting_policy: posting,
        p_chat_policy: chat,
        // The group's race runs in the playing area the phone found the creator in, if any; its home city is
        // the creator's (the server adds the country).
        p_region: district?.region_id ?? null,
        p_district: district?.id ?? null,
        p_city_label: profile?.city_label?.trim() || null
      });
      track('club_action', { action: 'created', club_kind: 'group', visibility });
      void qc.invalidateQueries({ queryKey: ['my_clubs'] });
      router.replace({ pathname: '/club/[id]', params: { id } });
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen footer={<Button label="Start the group" size="lg" arrow onPress={create} loading={busy} disabled={name.trim().length < 3 || busy || !creationOn || suspended} />}>
      <Stack.Screen options={{ title: 'New group' }} />
      {!creationOn ? <PausedNote feature="club_creation_enabled" text="Creating groups is paused for now. Please try again later." /> : suspended ? <SuspendedNotice what="club" /> : null}
      <Txt color="textMuted">A private crew or a public running club: its own chat, posts, a members’ race and challenges.</Txt>
      <TextField label="Name" value={name} onChangeText={setName} maxLength={60} placeholder="Harbour Runners" />
      <TextField label="Description (optional)" value={description} onChangeText={setDescription} multiline maxLength={1000} />
      <TextField label="Rules (optional)" value={rules} onChangeText={setRules} multiline maxLength={2000} />
      <View style={{ gap: spacing.sm }}>
        <Txt variant="label">Who can see it</Txt>
        <Segmented label="Who can see it" value={visibility} onChange={(v) => { setVisibility(v); if (v === 'private' && joinPolicy === 'open') setJoinPolicy('request'); }} options={[{ value: 'private', label: 'Members only' }, { value: 'public', label: 'Anyone' }]} />
        <Txt variant="caption">{visibility === 'public' ? 'Anyone can find it and see the posts made in it; they also reach Discover in your city. The chat stays for members.' : 'Only members see the group, its posts and its chat.'}</Txt>
      </View>
      <View style={{ gap: spacing.sm }}>
        <Txt variant="label">How people join</Txt>
        <Segmented label="How people join" value={joinPolicy} onChange={setJoinPolicy} options={[...(visibility === 'public' ? [{ value: 'open' as const, label: 'Open' }] : []), { value: 'request', label: 'Request' }, { value: 'invite_only', label: 'Invite only' }]} />
      </View>
      <View style={{ gap: spacing.sm }}>
        <Txt variant="label">Members’ posts</Txt>
        <Segmented label="Members’ posts" value={posting} onChange={setPosting} options={POSTING_OPTIONS} />
      </View>
      <View style={{ gap: spacing.sm }}>
        <Txt variant="label">Who writes in the chat</Txt>
        <Segmented label="Who writes in the chat" value={chat} onChange={setChat} options={CHAT_OPTIONS} />
      </View>
      <Badge icon="pin" tone={profile?.city_label ? 'violet' : 'muted'} label={profile?.city_label ? `Home city: ${placeText(profile.city_label, profile.country_code) ?? profile.city_label}` : 'Add your city to your profile so runners near you can find this group'} />
      {district ? <Txt variant="caption">{"It also gets its own members' race on the map where you run."}</Txt> : null}
      <Txt variant="caption">There is no member limit. You can change any of this later in Manage.</Txt>
      {error ? <Banner tone="danger" text={error} /> : null}
    </Screen>
  );
}
