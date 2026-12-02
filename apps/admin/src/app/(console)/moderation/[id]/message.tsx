import { dateTime, humanize, shortId } from '@/lib/format';
import { CHAT_MEDIA_LINK_SECONDS, type ChatAttachmentEvidence, type ChatContextLine, type MessageEvidence } from '@/lib/chat-evidence';
import { Badge, KeyValue } from '@/components/ui';

function duration(ms: number | null | undefined): string {
  const s = Math.max(0, Math.round((ms ?? 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function who(id: string | null | undefined, subject: string | null): string {
  if (!id) return 'Deleted runner';
  return id === subject ? 'Reported runner' : `Runner ${shortId(id)}`;
}

/** One photo, video or voice note, played from a short-lived link (no download button, no autoplay). */
function Media({ a, urls }: { a: ChatAttachmentEvidence; urls: Record<string, string> }) {
  const src = a.path ? urls[a.path] : undefined;
  const poster = a.thumb_path ? urls[a.thumb_path] : undefined;
  if (!src) {
    return (
      <div className="rounded-md border border-line p-3">
        <p className="type-caption text-muted">{humanize(a.kind === 'image' ? 'photo' : a.kind === 'voice' ? 'voice_note' : 'video')} · no longer available</p>
      </div>
    );
  }
  if (a.kind === 'image') {
    // Signed storage link (short-lived): a plain img keeps it out of the image optimiser and its cache.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt="Reported photo" className="max-h-80 w-auto rounded-md border border-line object-contain" referrerPolicy="no-referrer" />;
  }
  if (a.kind === 'video') {
    return (
      <video src={src} poster={poster} controls preload="metadata" controlsList="nodownload" className="max-h-80 w-full rounded-md border border-line bg-black">
        Video ({duration(a.duration_ms)})
      </video>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <audio src={src} controls preload="none" controlsList="nodownload" className="w-full">Voice note ({duration(a.duration_ms)})</audio>
      <span className="type-caption text-muted">Voice note · {duration(a.duration_ms)}</span>
    </div>
  );
}

/**
 * A reported chat message: how it looks now, what was reported (text, earlier versions, media) and the
 * two messages either side for context. Only moderators reach this page; the media links expire quickly.
 */
export function ReportedMessage({ obj, evidence, subject, urls, tz }: {
  obj: Record<string, unknown>;
  evidence: MessageEvidence | null;
  subject: string | null;
  urls: Record<string, string>;
  tz: string;
}) {
  const reported = evidence?.reported ?? null;
  const nowDeleted = obj.deleted === true;
  const body = reported?.body ?? (typeof obj.body === 'string' ? obj.body : null);
  const attachments = (reported?.attachments ?? (Array.isArray(obj.attachments) ? (obj.attachments as ChatAttachmentEvidence[]) : [])) ?? [];
  const kind = evidence?.conversation.kind ?? (typeof obj.chat === 'string' ? obj.chat : null);
  const context = evidence?.context ?? [];
  const before = context.filter((m) => reported && m.created_at <= reported.created_at && m.id !== reported.id);
  const after = context.filter((m) => reported && m.created_at > reported.created_at);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        {kind ? <Badge label={kind === 'group' ? 'Group chat' : 'Direct message'} tone="info" /> : null}
        {reported?.thread_root_id ? <Badge label="In a thread" tone="muted" /> : null}
        {nowDeleted ? <Badge label={obj.deleted_by === 'moderator' ? 'Removed by a moderator' : 'Deleted by the sender'} tone="warning" /> : null}
        {obj.edited === true || reported?.edited_at ? <Badge label="Edited" tone="muted" /> : null}
      </div>

      {before.length ? (
        <div className="flex flex-col gap-1 opacity-75">
          {before.map((m) => <ContextLine key={m.id} m={m} subject={subject} tz={tz} />)}
        </div>
      ) : null}

      <div className="flex flex-col gap-3 rounded-md border-2 border-danger p-3">
        <p className="type-caption text-muted">
          {who(reported?.sender_id ?? (typeof obj.sender === 'string' ? obj.sender : null), subject)} · {dateTime(reported?.created_at ?? (obj.created_at as string | undefined), tz)}
        </p>
        <blockquote className="type-body whitespace-pre-wrap border-l-4 border-line pl-3">{body || <span className="text-muted">No text</span>}</blockquote>
        {reported?.earlier_text?.length ? (
          <details>
            <summary className="type-caption cursor-pointer text-muted">Earlier versions ({reported.earlier_text.length})</summary>
            <ol className="type-body mt-2 flex list-decimal flex-col gap-1 pl-5">
              {reported.earlier_text.map((t, i) => <li key={i} className="whitespace-pre-wrap">{t}</li>)}
            </ol>
          </details>
        ) : null}
        {attachments.length ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {attachments.map((a, i) => <Media key={a.path ?? i} a={a} urls={urls} />)}
          </div>
        ) : null}
        {attachments.length ? <p className="type-caption text-muted">Media links expire after {Math.round(CHAT_MEDIA_LINK_SECONDS / 60)} minutes; reload the page for new ones. The files are kept with this case until it is closed.</p> : null}
      </div>

      {after.length ? (
        <div className="flex flex-col gap-1 opacity-75">
          {after.map((m) => <ContextLine key={m.id} m={m} subject={subject} tz={tz} />)}
        </div>
      ) : null}

      {!evidence ? (
        <KeyValue items={[{ label: 'Sender', value: <code className="font-mono text-[13px]">{String(obj.sender ?? '—')}</code> }, { label: 'Sent', value: dateTime(obj.created_at as string | undefined, tz) }]} />
      ) : null}
    </div>
  );
}

function ContextLine({ m, subject, tz }: { m: ChatContextLine; subject: string | null; tz: string }) {
  const text = m.kind === 'text' ? m.body : m.kind === 'system' ? 'Group update' : `${humanize(m.kind)}${m.body ? ` · ${m.body}` : ''}`;
  return (
    <p className="type-caption">
      <span className="text-muted">{who(m.sender_id, subject)} · {dateTime(m.created_at, tz)}:</span> <span className="whitespace-pre-wrap">{text || '—'}</span>
    </p>
  );
}
