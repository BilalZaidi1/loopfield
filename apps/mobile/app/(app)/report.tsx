import { useState } from 'react';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { friendlyError, rpc } from '@/lib/api';
import { chatApi } from '@/chat/api';
import { storiesApi } from '@/features/stories/api';
import { track } from '@/lib/analytics';
import { Banner, Button, Card, ChipGroup, Screen, TextField, Txt } from '@/components/ui';
import { Icon } from '@/components/icons';

const CATEGORIES = [
  { value: 'harassment', label: 'Harassment' },
  { value: 'spam', label: 'Spam' },
  { value: 'unsafe_area', label: 'Unsafe area' },
  { value: 'privacy', label: 'Privacy' },
  { value: 'impersonation', label: 'Impersonation' },
  { value: 'hate', label: 'Hate' },
  { value: 'sexual', label: 'Sexual content' },
  { value: 'violence', label: 'Violence' },
  { value: 'self_harm', label: 'Self-harm' },
  { value: 'cheating', label: 'Cheating' },
  { value: 'other', label: 'Other' }
] as const;

const TYPE_LABEL: Record<string, string> = { post: 'post', comment: 'comment', profile: 'profile', club: 'group', route: 'route', area: 'area', media: 'photo', message: 'message', story: 'story' };

/** S47 Report a problem — affected object, category, explanation and submission state. */
export default function Report() {
  const { type, id } = useLocalSearchParams<{ type: string; id: string }>();
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]['value']>('harassment');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (type === 'message') {
        // Chat messages: moderators see the message, a little context around it and any photos or voice note.
        await chatApi.report(id, category, details.trim() || undefined);
        track('message_action', { action: 'reported', outcome: 'ok' });
      } else if (type === 'story') {
        // Stories: the picture is kept for the moderators until the case closes, even after the story ends.
        await storiesApi.report(id, category, details.trim() || null);
        track('story_reported', {});
      } else {
        await rpc('submit_report', { p_object_type: type, p_object_id: id, p_category: category, p_details: details.trim() || null });
        track('social_action', { action: 'reported', audience_class: 'none', outcome: 'ok' });
      }
      setDone(true);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Screen>
      <Stack.Screen options={{ title: 'Report' }} />
      {done ? (
        <Card tone="green">
          <Icon name="check" color="#121318" size={32} strokeWidth={2.6} />
          <Txt variant="headline">Report received</Txt>
          <Txt color="textMuted">A moderator will review it. The person you reported is not told who reported them. If you feel unsafe, you can also block them.</Txt>
          <Button label="Done" arrow onPress={() => router.back()} />
        </Card>
      ) : (
        <>
          <Txt variant="headline">{`Report a ${TYPE_LABEL[type] ?? 'item'}`}</Txt>
          <Txt color="textMuted">Moderators review every report. The person you report is not told who reported them.</Txt>
          <ChipGroup label="What is the problem?" value={category} onChange={setCategory} options={CATEGORIES.map((c) => ({ value: c.value, label: c.label }))} />
          <TextField label="Explanation (optional)" value={details} onChangeText={setDetails} multiline maxLength={1000} hint="Do not include anyone’s private details." />
          {category === 'self_harm' ? <Banner tone="info" text="If someone may be in immediate danger, contact local emergency services now." /> : null}
          {error ? <Banner tone="danger" text={error} /> : null}
          <Button label="Submit report" size="lg" arrow icon="flag" onPress={() => void submit()} loading={busy} disabled={!type || !id} />
        </>
      )}
    </Screen>
  );
}
