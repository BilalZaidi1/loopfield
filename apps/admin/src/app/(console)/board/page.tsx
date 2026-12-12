import type { Metadata } from 'next';
import { requirePermission } from '@/lib/auth';
import { rpc } from '@/lib/rpc';
import { viewerTimeZone } from '@/lib/tz';
import { ageMinutes, dateTime, num, relativeTime } from '@/lib/format';
import type { BoardStatus, BoardTile } from '@/lib/types';
import { ActionButton, AutoRefresh } from '@/components/client';
import { Badge, Banner, Card, EmptyState, PageHeader, StatTile, Table } from '@/components/ui';
import { prepareLandTiles, retryFailedTiles, retryTile } from './actions';

export const metadata: Metadata = { title: 'Board data' };

const KINDS = [['water', 'Water'], ['military', 'Military'], ['airport', 'Airports'], ['railway', 'Railways'], ['motorway', 'Motorways']] as const;
const STATUS: Record<BoardTile['status'], { label: string; tone: 'success' | 'warning' | 'danger' }> = {
  ready: { label: 'Ready', tone: 'success' },
  pending: { label: 'Waiting', tone: 'warning' },
  failed: { label: 'Failing', tone: 'danger' }
};

function areaSummary(t: BoardTile): string {
  const parts = KINDS.map(([k, label]) => [label, t.counts[k] ?? 0] as const).filter(([, n]) => n > 0).map(([label, n]) => `${label.toLowerCase()} ${n}`);
  return parts.length ? parts.join(' · ') : t.status === 'ready' ? 'none' : '—';
}

/** Overture names releases by date ("2026-11-18.0"); the tile shows the day. */
function releaseDay(release: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(release);
  if (!m) return release;
  return new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** When the tile's job runs: due now (waiting for the worker) or after a retry's backoff. */
function nextRun(t: BoardTile): string {
  if (!t.job) return '—';
  if (t.job.status === 'running') return 'Running';
  return new Date(t.job.run_at).getTime() > Date.now() ? `Next try ${relativeTime(t.job.run_at)}` : `Queued ${relativeTime(t.job.run_at)}`;
}

function place(t: BoardTile): string | null {
  const countries = t.countries.join(', ');
  return [t.city, countries].filter(Boolean).join(', ') || null;
}

export default async function BoardPage() {
  await requirePermission('territory');
  const [s, tz] = await Promise.all([rpc<BoardStatus>('ops_board_status', { p_limit: 200 }), viewerTimeZone()]);
  // A tile that has waited ten minutes with its job due means nothing is working the "board" queue.
  const stalled = s.list.filter((t) => t.status !== 'ready' && t.job?.status === 'queued' && ageMinutes(t.job.run_at) > 10).length;
  const zone = tz ?? 'UTC';
  return (
    <>
      <AutoRefresh seconds={30} />
      <PageHeader
        title="Board data"
        description="Where land can count. The world is split into board tiles (about 250 km² each), prepared from Overture Maps the first time they are needed: water, military land, airports, railways and motorways in them are kept off the board, and every block gets its country and city."
        actions={
          <div className="flex flex-wrap gap-2">
            {s.land_tiles.not_ready ? (
              <ActionButton label="Prepare tiles under held land" variant="secondary" requireReason={false} icon="grid" action={prepareLandTiles}
                description="Asks the worker for every tile under land that runners hold today. Safe to repeat." />
            ) : null}
            {s.tiles.failed ? (
              <ActionButton label="Retry failing tiles" variant="primary" requireReason={false} icon="refresh" action={retryFailedTiles}
                description="Queues every failing tile again with fresh retries. Fix the cause first if the error is not transient." />
            ) : null}
          </div>
        }
      />
      {stalled ? (
        <Banner tone="warning" text={`${stalled} tile${stalled === 1 ? ' has' : 's have'} waited more than ten minutes. The job worker (queue "board") may not be running.`} />
      ) : null}
      {s.tiles.failed ? <Banner tone="danger" text={`${s.tiles.failed} tile${s.tiles.failed === 1 ? ' is' : 's are'} failing. The worker retries with backoff; the error is in the list below.`} /> : null}

      <div className="flex flex-wrap gap-3">
        <StatTile label="Overture release" value={s.release ? releaseDay(s.release.release) : '—'} icon="database"
          note={s.release ? `${s.release.release}, pinned ${dateTime(s.release.adopted_at, zone)}` : 'No release is pinned'} />
        <StatTile label="Tiles ready" value={num(s.tiles.ready)} icon="check"
          note={s.tiles.older_release ? `${num(s.tiles.older_release)} from an older release` : `${num(s.tiles.total)} known`} />
        <StatTile label="Waiting" value={num(s.tiles.pending)} icon="clock" />
        <StatTile label="Failing" value={num(s.tiles.failed)} icon="alert" />
        <StatTile label="Under held land" value={`${num(s.land_tiles.total - s.land_tiles.not_ready)} of ${num(s.land_tiles.total)}`} icon="hexagon" note="tiles ready" />
      </div>

      <Card title="Off-board areas from the data">
        <div className="flex flex-wrap gap-3">
          {KINDS.map(([k, label]) => <StatTile key={k} label={label} value={num(s.areas[k] ?? 0)} />)}
        </div>
      </Card>

      <Card title="Tiles">
        {s.list.length ? (
          <Table head={['Tile', 'Status', 'Off-board areas', 'Release', 'Prepared', 'Attempts', 'Last error', '']}>
            {s.list.map((t) => (
              <tr key={t.tile}>
                <td className="whitespace-nowrap">
                  <code className="font-mono text-[12px]">{t.tile}</code>
                  {place(t) ? <div className="type-caption text-muted">{place(t)}</div> : null}
                </td>
                <td><Badge label={STATUS[t.status].label} tone={STATUS[t.status].tone} /></td>
                <td className="type-caption">{areaSummary(t)}{t.counts.blocks ? <div className="text-muted">{t.counts.blocks} blocks</div> : null}</td>
                <td className="whitespace-nowrap">{t.release ?? '—'}</td>
                <td className="whitespace-nowrap" title={t.prepared_at ? dateTime(t.prepared_at, zone) : undefined}>
                  {t.prepared_at ? relativeTime(t.prepared_at) : nextRun(t)}
                </td>
                <td className="tabular">{t.attempts}</td>
                <td className="max-w-[360px]">{t.last_error ? <code className="font-mono text-[12px] text-danger break-words">{t.last_error}</code> : '—'}</td>
                <td className="text-right">
                  <ActionButton label="Retry" size="sm" variant={t.status === 'failed' ? 'secondary' : 'ghost'} requireReason={false} action={retryTile.bind(null, t.tile)}
                    description={t.status === 'ready' ? 'Prepares this tile again from the pinned release.' : 'Resets its attempts and queues it now.'} />
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <EmptyState title="No board tiles yet" icon="grid"
            body="Tiles are prepared the first time a run needs them. Prepare the tiles under held land to start." />
        )}
      </Card>
    </>
  );
}
