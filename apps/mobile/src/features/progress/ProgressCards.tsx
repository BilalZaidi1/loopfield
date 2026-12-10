import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLink, Avatar, Badge, BigNumber, Button, Card, ProgressBar, ProgressRing, Row, Segmented, Skeleton, Txt } from '@/components/ui';
import { BarChart } from '@/components/charts';
import { Icon } from '@/components/icons';
import { BadgeMedal } from '@/features/achievements/Badges';
import { progressText, TIER_LABEL, useAchievementProfile, useMyChallenges } from '@/features/achievements/api';
import { useMovement } from '@/features/movement/api';
import { localDayKey, thisWeekByDay, useActivities, weeklyTotals } from '@/features/results/useActivities';
import { daysLeft, useLeaderboard, useMyTerritorySummary } from '@/features/territory/useTerritoryStats';
import { getGoals } from '@/health/cache';
import { rpc } from '@/lib/api';
import { fmtArea, fmtDistance, fmtDuration, splitValue } from '@/lib/format';
import { useNow } from '@/lib/useNow';
import { layerTitle, useCompetition } from '@/state/competition';
import { useSession, useUnits } from '@/state/session';
import { spacing, usePalette } from '@/theme/tokens';

/** This week's distance, runs and goal, with daily bars against the same days last week. Opens every run. */
export function WeekCard({ acts }: { acts: ReturnType<typeof useActivities> }) {
  const units = useUnits();
  const goals = getGoals();
  const now = useNow(60_000);
  const week = useMemo(() => thisWeekByDay(acts.data ?? [], now), [acts.data, now]);
  const totals = useMemo(() => {
    let runs = 0, moving = 0;
    const start = week[0]!.date.getTime();
    for (const r of acts.data ?? []) {
      const t = Date.parse(r.started_at);
      if (t >= start && t <= now) {
        runs++;
        moving += r.moving_ms ?? r.elapsed_ms ?? 0;
      }
    }
    return { runs, moving, distance: week.reduce((s, d) => s + d.distanceM, 0), last: week.reduce((s, d) => s + d.lastWeekM, 0) };
  }, [acts.data, week, now]);
  const factor = units === 'metric' ? 1000 : 1609.344;
  const unit = units === 'metric' ? 'km' : 'mi';
  const dist = splitValue(fmtDistance(totals.distance, units, 1));
  const delta = (totals.distance - totals.last) / factor;
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'narrow' });
  const weekdayShort = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
  const todayKey = localDayKey(new Date(now));
  return (
    <Card tone="violet" onPress={() => router.push('/activities')} accessibilityLabel="This week. Open activity history">
      <View style={styles.head}>
        <Icon name="record" color="#FFFFFF" size={22} />
        <Txt variant="heading" style={{ flex: 1 }}>This week</Txt>
        <Icon name="arrow-right" color="#FFFFFF" size={22} />
      </View>
      {acts.isLoading ? (
        <View style={{ gap: spacing.md }} accessibilityRole="progressbar" accessibilityLabel="Loading your week">
          <Skeleton width="55%" height={64} round={12} style={{ opacity: 0.35 }} />
          <Skeleton height={90} round={12} style={{ opacity: 0.25 }} />
        </View>
      ) : acts.error ? (
        <View style={{ gap: spacing.sm }}>
          <Txt>Your runs could not be loaded.</Txt>
          <Button label="Try again" variant="secondary" size="sm" onPress={() => void acts.refetch()} />
        </View>
      ) : (
        <>
          <View>
            <BigNumber value={dist.value} unit={dist.unit} />
            <Txt color="textMuted">
              {totals.runs === 0 ? 'No runs yet this week' : `${totals.runs} ${totals.runs === 1 ? 'run' : 'runs'} · ${fmtDuration(totals.moving)}`}
              {totals.last > 0 || totals.distance > 0 ? `   ${delta >= 0 ? '▲' : '▼'} ${Math.abs(delta).toFixed(1)} ${unit} vs last week` : ''}
            </Txt>
          </View>
          {goals.weeklyRuns ? (
            <View style={{ gap: spacing.xs }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Txt variant="label">Weekly goal</Txt>
                <Txt variant="label" tabular>{`${Math.min(totals.runs, goals.weeklyRuns)} / ${goals.weeklyRuns} runs`}</Txt>
              </View>
              <ProgressBar value={totals.runs / goals.weeklyRuns} label={`Weekly goal: ${totals.runs} of ${goals.weeklyRuns} runs`} />
            </View>
          ) : null}
          <BarChart
            title={`Distance per day this week (${unit}), next to last week`}
            unit={unit}
            height={84}
            data={week.map((d) => ({ label: weekday.format(d.date), long: weekdayShort.format(d.date), value: d.distanceM / factor, current: d.day === todayKey }))}
            compare={week.map((d) => d.lastWeekM / factor)}
            format={(v) => v.toFixed(1)}
            table={{ period: 'Day', series: 'This week', compareSeries: 'Last week', currentTag: 'Today', total: true }}
          />
        </>
      )}
    </Card>
  );
}

/** The land you hold now (all-time map), your place on it, and this season's race clock. Opens the map. */
export function GroundCard() {
  const units = useUnits();
  const { settings } = useSession();
  const { competition, season, home, homeSeason, loading } = useCompetition();
  const summary = useMyTerritorySummary('home');
  const board = useLeaderboard(null, 100, 'home');
  const me = board.data?.find((r) => r.is_me);
  const left = daysLeft(season?.ends_at);
  const participating = Boolean(settings?.territory_competition_enabled);
  if (!competition) {
    if (loading) return <Skeleton height={190} round={28} />;
    return (
      <Card>
        <Txt variant="heading">No competition near you yet</Txt>
        <Txt color="textMuted">You can still record private runs and track your progress. The map shows competitions as they open.</Txt>
      </Card>
    );
  }
  const s = summary.data;
  const area = splitValue(fmtArea(s?.published_area_m2 ?? 0, units));
  return (
    <Card tone="orange" onPress={() => router.push('/map')} accessibilityLabel={`Your ground: ${home ? layerTitle(home, homeSeason) : competition.name}. Open the map`}>
      <View style={{ gap: spacing.sm }}>
        <View style={styles.head}>
          <Icon name="hexagon" color="#121318" size={22} />
          <Txt variant="heading" style={{ flex: 1 }} numberOfLines={2}>Your ground</Txt>
          <Icon name="arrow-right" color="#121318" size={22} />
        </View>
        {season ? <Badge icon="calendar" label={left === 0 ? `Season ${season.number} race · last day` : `Season ${season.number} race · ${left} days left`} /> : null}
      </View>
      {!homeSeason ? (
        <Txt>No active season right now. Land opens again when the next season starts.</Txt>
      ) : !participating ? (
        <>
          <Txt variant="headline">Your runs are private</Txt>
          <Txt color="textMuted">Turn on territory to let eligible loops claim land on the shared map.</Txt>
          <Button label="Take part" arrow onPress={() => router.push('/settings/privacy')} />
        </>
      ) : summary.isLoading ? (
        <Skeleton width="60%" height={48} round={12} style={{ opacity: 0.3 }} />
      ) : (
        <>
          <View>
            <Txt variant="label" color="textMuted">{home ? layerTitle(home, homeSeason) : competition.name}</Txt>
            <BigNumber value={area.value} unit={area.unit} size={56} />
            <Txt color="textMuted">
              {`${s?.published_cells ?? 0} cells`}
              {me ? ` · #${me.rank} ${home?.kind === 'permanent' ? 'on the all-time map' : 'in the group race'}` : ' · not ranked yet'}
            </Txt>
          </View>
          {s?.provisional_cells ? <Badge icon="clock" label={`${s.provisional_cells} more cells publishing soon`} /> : null}
        </>
      )}
    </Card>
  );
}

/** The challenge closest to done, badges earned and the global rank (badges, never points). */
export function BadgesCard() {
  const p = usePalette();
  const challenges = useMyChallenges();
  const profile = useAchievementProfile();
  const next = useMemo(
    () => [...(challenges.data ?? [])].filter((c) => !c.completed_at).sort((a, b) => b.progress / b.target - a.progress / a.target || a.sort - b.sort)[0],
    [challenges.data]
  );
  if (challenges.isLoading) return <Skeleton height={132} />;
  if (!challenges.data?.length) return null;
  const earned = challenges.data.filter((c) => c.completed_at).length;
  const rank = profile.data?.global_rank ?? null;
  return (
    <Card onPress={() => router.push('/achievements')} accessibilityLabel={next ? `Badges and rank. Next badge: ${next.title}, ${progressText(next)}. ${earned} badges earned. Open challenges and badges` : 'Badges and rank. Every badge earned. Open challenges and badges'}>
      <View style={styles.head}>
        <Icon name="medal" color={p.primary} size={22} />
        <Txt variant="heading" style={{ flex: 1 }}>Badges and rank</Txt>
        <Icon name="chevron-right" color={p.textSubtle} size={20} />
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
        {next ? <BadgeMedal tier={next.tier} category={next.category} size={56} earned={false} /> : null}
        <View style={{ flex: 1, gap: 4 }}>
          <Txt variant="label" color="textMuted">{next ? `Next badge · ${TIER_LABEL[next.tier]}` : 'Every badge earned'}</Txt>
          <Txt variant="headline" numberOfLines={1}>{next?.title ?? 'Challenges complete'}</Txt>
          {next ? <ProgressBar value={next.progress / next.target} label={`${next.title} progress`} /> : null}
          {next ? <Txt variant="micro" color="textMuted" tabular>{progressText(next)}</Txt> : null}
        </View>
      </View>
      <View style={[styles.foot, { borderTopColor: p.border }]}>
        <Txt variant="label" tabular style={{ flex: 1 }}>{`${earned} of ${challenges.data.length} badges`}</Txt>
        <ArrowLink label={rank ? `Global rank #${rank}` : 'Global ranking'} onPress={() => router.push('/achievements/ranking')} accessibilityLabel={rank ? `Global rank ${rank}. Open the global ranking` : 'Open the global ranking'} />
      </View>
    </Card>
  );
}

/** Top three and you, on the all-time map or in this season's race. */
export function LeaderboardCard() {
  const units = useUnits();
  const p = usePalette();
  const { season } = useCompetition();
  const [scope, setScope] = useState<'home' | 'race'>('home');
  const board = useLeaderboard(null, 100, scope);
  const rows = useMemo(() => {
    const top = (board.data ?? []).slice(0, 3);
    const me = board.data?.find((r) => r.is_me);
    return me && me.rank > 3 ? [...top, me] : top;
  }, [board.data]);
  return (
    <Card accessibilityLabel="Leaderboard">
      <View style={styles.head}>
        <Icon name="trophy" color={p.primary} size={22} />
        <Txt variant="heading" style={{ flex: 1 }}>Leaderboard</Txt>
      </View>
      {season ? <Segmented label="Leaderboard" value={scope} onChange={setScope} options={[{ value: 'home', label: 'All-time' }, { value: 'race', label: 'Season' }]} /> : null}
      {board.isLoading ? <Skeleton height={120} /> : rows.length ? (
        <View>
          {rows.map((r) => (
            <Row key={r.user_id} rank={r.rank} title={r.is_me ? 'You' : r.display_name} value={fmtArea(r.area_m2, units)} highlight={r.is_me}
              leading={<Avatar name={r.display_name} size={34} />}
              onPress={r.is_me ? undefined : () => router.push({ pathname: '/profile/[id]', params: { id: r.user_id } })} />
          ))}
        </View>
      ) : <Txt color="textMuted">Nobody holds land here yet.</Txt>}
      <ArrowLink label="Open the leaderboard" onPress={() => router.push('/leaderboard')} />
    </Card>
  );
}

/** Movement points: earned on every verified run, spent to reclaim lost ground. */
export function PointsCard() {
  const p = usePalette();
  const movement = useMovement();
  return (
    <Card onPress={() => router.push('/points')} accessibilityLabel={movement.data ? `Movement points: ${movement.data.balance}. Open movement points` : 'Movement points. Open'}>
      <View style={styles.head}>
        <Icon name="bolt" color={p.greenText} size={22} />
        <Txt variant="heading" style={{ flex: 1 }}>Movement points</Txt>
        <Icon name="chevron-right" color={p.textSubtle} size={20} />
      </View>
      {movement.isLoading ? <Skeleton width="40%" height={36} /> : (
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm }}>
          <Txt variant="metric" tabular style={{ fontSize: 34, lineHeight: 40 }}>{movement.data ? movement.data.balance.toLocaleString() : '–'}</Txt>
          <Txt color="textMuted">points to spend</Txt>
        </View>
      )}
    </Card>
  );
}

interface SeasonRow { season_id: string; number: number; status: string; my_area_m2: number | null; my_rank: number | null; participants: number }

/** How you finished last season's race. */
export function SeasonCard() {
  const p = usePalette();
  const units = useUnits();
  const { competition } = useCompetition();
  const seasons = useQuery({ queryKey: ['season_history', competition?.id], enabled: Boolean(competition), queryFn: () => rpc<SeasonRow[]>('season_history', { p_competition: competition!.id }) });
  const last = (seasons.data ?? []).find((s) => s.status === 'settled');
  return (
    <Card onPress={() => router.push('/seasons')} accessibilityLabel="Season history. Open">
      <View style={styles.head}>
        <Icon name="calendar" color={p.primary} size={22} />
        <Txt variant="heading" style={{ flex: 1 }}>Season history</Txt>
        <Icon name="chevron-right" color={p.textSubtle} size={20} />
      </View>
      {seasons.isLoading && competition ? <Skeleton width="60%" height={20} /> : last ? (
        <Txt>{last.my_rank ? `Season ${last.number}: you finished #${last.my_rank} of ${last.participants} with ${fmtArea(last.my_area_m2 ?? 0, units)}.` : `Season ${last.number}: you held no land in that race.`}</Txt>
      ) : <Txt color="textMuted">Past race standings and your route titles are kept here.</Txt>}
    </Card>
  );
}

/** This week against your weekly goal, with 12-week trends behind it. */
export function GoalsCard() {
  const p = usePalette();
  const units = useUnits();
  const goals = getGoals();
  const acts = useActivities(28);
  const thisWeek = useMemo(() => weeklyTotals(acts.data ?? [], 1)[0], [acts.data]);
  const goalRuns = goals.weeklyRuns ?? 0;
  const runs = thisWeek?.runs ?? 0;
  return (
    <Card onPress={() => router.push('/goals')} accessibilityLabel={`Goals and trends. ${runs} of ${goalRuns || 'no'} runs this week. Open goals and trends`}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.lg }}>
        <ProgressRing value={goalRuns ? runs / goalRuns : 0} size={76} tone="green" label="Weekly run goal">
          <Txt variant="metric" style={{ fontSize: 22, lineHeight: 26 }}>{goalRuns ? `${runs}/${goalRuns}` : String(runs)}</Txt>
        </ProgressRing>
        <View style={{ flex: 1, gap: 2 }}>
          <Txt variant="headline">Goals and trends</Txt>
          <Txt color="textMuted">
            {goalRuns ? `${runs} of ${goalRuns} runs this week` : `${runs} runs this week · no goal set`}
            {goals.weeklyDistanceM ? ` · ${fmtDistance(thisWeek?.distanceM ?? 0, units, 1)} of ${fmtDistance(goals.weeklyDistanceM, units, 0)}` : ''}
          </Txt>
        </View>
        <Icon name="chevron-right" color={p.textSubtle} size={22} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  foot: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.md }
});
