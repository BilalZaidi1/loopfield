import { activityLines, chatLines } from '@/lib/chat';
import type { ChatActivity, ChatStatus } from '@/lib/types';
import { Badge } from './ui';

/**
 * A runner's chat as staff see it: whether it works for them and their own choices, and on the runner page the
 * counts that help judge a report. Never whom they write to, their chats or anything they wrote.
 */
export function ChatDetails({ chat, runnerStatus, activity }: {
  chat?: ChatStatus;
  /** The account's status, which decides whether chat works for them. */
  runnerStatus?: string;
  /** The runner page's counts; left out on support conversations. */
  activity?: ChatActivity;
}) {
  const s = chatLines(chat, runnerStatus);
  const rows = [
    { label: 'Chat', value: s.works ? <span className="type-body">{s.chat}</span> : <Badge label={s.chat} tone={chat ? 'warning' : 'muted'} /> },
    { label: 'Who can message them', value: <span className="type-body">{s.from}</span> },
    { label: 'Read receipts', value: <span className="type-body">{s.receipts}</span> },
    { label: 'Typing', value: <span className="type-body">{s.typing}</span> },
    ...(activity ? activityLines(activity).map((l) => ({
      label: l.label,
      value: l.flag ? <Badge label={l.value} tone="warning" /> : <span className="type-body tabular-nums">{l.value}</span>
    })) : [])
  ];
  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2">
        {rows.map((it) => (
          <div key={it.label} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <dt className="type-caption text-muted">{it.label}</dt>
            <dd>{it.value}</dd>
          </div>
        ))}
      </dl>
      {s.note ? <p className="type-caption text-muted">{s.note}</p> : null}
      <p className="type-caption text-muted">
        What they write, whom they write to and their chats are never shown here. A reported message is on its moderation case.
      </p>
    </div>
  );
}
