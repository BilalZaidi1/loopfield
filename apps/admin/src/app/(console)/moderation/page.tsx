import type { Metadata } from 'next';
import { requirePermission } from '@/lib/auth';
import { rpc } from '@/lib/rpc';
import { age, humanize } from '@/lib/format';
import type { ModerationQueueRow } from '@/lib/types';
import { AutoRefresh } from '@/components/client';
import { Badge, Card, EmptyState, PageHeader, Row, SegmentedLinks } from '@/components/ui';

export const metadata: Metadata = { title: 'Moderation' };

const KINDS = [
  { value: 'all', label: 'Everything' },
  { value: 'story', label: 'Stories' },
  { value: 'message', label: 'Messages' },
  { value: 'post', label: 'Posts' },
  { value: 'comment', label: 'Comments' },
  { value: 'profile', label: 'Profiles' },
  { value: 'club', label: 'Groups' },
  { value: 'route', label: 'Routes' }
];
const KIND_LABEL: Record<string, string> = { club: 'Group' };

const STATUSES = [
  { value: 'open', label: 'Open' },
  { value: 'in_review', label: 'In review' },
  { value: 'actioned', label: 'Actioned' },
  { value: 'dismissed', label: 'Dismissed' }
];

export default async function ModerationPage({ searchParams }: { searchParams: Promise<{ status?: string; kind?: string }> }) {
  await requirePermission('moderation');
  const { status: raw, kind: rawKind } = await searchParams;
  const status = STATUSES.some((s) => s.value === raw) ? raw! : 'open';
  const kind = KINDS.some((k) => k.value === rawKind) ? rawKind! : 'all';
  const all = await rpc<ModerationQueueRow[]>('ops_moderation_queue', { p_status: status, p_limit: kind === 'all' ? 200 : 500 });
  const rows = kind === 'all' ? all : all.filter((r) => r.object_type === kind);
  const href = (s: string, k: string) => `/moderation?status=${s}${k === 'all' ? '' : `&kind=${k}`}`;
  return (
    <>
      <AutoRefresh seconds={45} />
      <PageHeader title="Moderation" description="Reports grouped into cases. Urgent cases first, then oldest. Every decision needs a reason and notifies the runner." />
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedLinks label="Case status" value={status} options={STATUSES.map((s) => ({ ...s, href: href(s.value, kind) }))} />
        <SegmentedLinks label="What was reported" value={kind} options={KINDS.map((k) => ({ ...k, href: href(status, k.value) }))} />
      </div>
      <Card>
        {rows.length ? (
          <div className="flex flex-col">
            {rows.map((r) => (
              <Row
                key={r.id}
                href={`/moderation/${r.id}`}
                title={<span className="flex items-center gap-2">{KIND_LABEL[r.object_type] ?? humanize(r.object_type)} <span className="type-caption text-muted font-normal">#{r.object_id.slice(0, 8)}</span></span>}
                subtitle={`${r.report_count} report${r.report_count === 1 ? '' : 's'} · ${(r.categories ?? []).map(humanize).join(', ') || 'no category'} · waiting ${age(r.created_at)}`}
                right={
                  <span className="flex items-center gap-2">
                    {r.priority === 'urgent' ? <Badge label="Urgent" tone="danger" /> : null}
                    <Badge label={humanize(r.status)} tone={r.status === 'open' ? 'warning' : 'muted'} />
                  </span>
                }
              />
            ))}
          </div>
        ) : (
          <EmptyState title={status === 'open' ? (kind === 'all' ? 'No open cases' : `No open cases about ${KINDS.find((k) => k.value === kind)!.label.toLowerCase()}`) : 'Nothing here'} body={status === 'open' ? 'New reports appear here automatically.' : undefined} />
        )}
      </Card>
    </>
  );
}
