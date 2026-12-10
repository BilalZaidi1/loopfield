import { BUCKETS } from '../blobs.ts';
import { isJpeg, jpegDimensions, scrubVideoLocation, stripJpegMetadata, UnsupportedImageError, UnsupportedVideoError } from '../core/index.ts';
import { pgArray } from '../clients.ts';
import { NonRetryableError, type JobHandler } from './context.ts';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

interface Verdict {
  ok: boolean;
  reason?: string;
  width?: number;
  height?: number;
  bytes?: number;
}

/**
 * Photos and videos sent in chat are checked before anyone else sees them (the sender sees their own
 * copy at once). Photos: metadata stripped again (the phone already re-encodes) and dimensions checked.
 * Videos: location values inside the file's metadata blanked in place; the poster frame is stripped like
 * a photo. Each verdict goes to internal.chat_media_result, which tells the chat once the message is done.
 */
export const processChatMedia: JobHandler = async (payload, ctx) => {
  const messageId = String(payload.message_id ?? '');
  const items = await ctx.sql`
    select id, kind, path, thumb_path from public.chat_attachments
     where message_id = ${messageId} and status = 'processing' order by position`;
  for (const a of items) {
    let verdict: Verdict;
    try {
      verdict = a.kind === 'image' ? await checkImage(ctx, a.path as string) : await checkVideo(ctx, a.path as string, (a.thumb_path as string | null) ?? null);
    } catch (e) {
      if (!(e instanceof UnsupportedImageError) && !(e instanceof UnsupportedVideoError)) throw e;
      verdict = { ok: false, reason: e.message };
    }
    await ctx.sql`select internal.chat_media_result(${a.id}::uuid, ${verdict.ok}, ${verdict.reason ?? null}, ${verdict.width ?? null}::int,
                                                    ${verdict.height ?? null}::int, ${verdict.bytes ?? null}::bigint)`;
  }
};

async function checkImage(ctx: Parameters<JobHandler>[1], path: string): Promise<Verdict> {
  const original = await ctx.blobs.get(BUCKETS.chatMedia, path);
  if (!original) return { ok: false, reason: 'upload missing' };
  if (original.byteLength > MAX_IMAGE_BYTES) return { ok: false, reason: 'image larger than 10 MB' };
  if (!isJpeg(original)) return { ok: false, reason: 'not a JPEG' };
  const { bytes } = stripJpegMetadata(original);
  const dims = jpegDimensions(bytes);
  if (!dims || dims.width > 4096 || dims.height > 4096) return { ok: false, reason: 'image dimensions unsupported' };
  await ctx.blobs.put(BUCKETS.chatMedia, path, bytes, 'image/jpeg');
  return { ok: true, width: dims.width, height: dims.height, bytes: bytes.byteLength };
}

async function checkVideo(ctx: Parameters<JobHandler>[1], path: string, thumbPath: string | null): Promise<Verdict> {
  const video = await ctx.blobs.get(BUCKETS.chatMedia, path);
  if (!video) return { ok: false, reason: 'upload missing' };
  if (video.byteLength > MAX_VIDEO_BYTES) return { ok: false, reason: 'video larger than 50 MB' };
  const scrubbed = scrubVideoLocation(video);
  if (scrubbed > 0) await ctx.blobs.put(BUCKETS.chatMedia, path, video, path.endsWith('.mov') ? 'video/quicktime' : 'video/mp4');
  let dims: { width: number; height: number } | null = null;
  if (thumbPath) {
    const poster = await ctx.blobs.get(BUCKETS.chatMedia, thumbPath);
    if (poster && isJpeg(poster) && poster.byteLength <= MAX_IMAGE_BYTES) {
      const { bytes } = stripJpegMetadata(poster);
      dims = jpegDimensions(bytes);
      await ctx.blobs.put(BUCKETS.chatMedia, thumbPath, bytes, 'image/jpeg');
    } else if (poster) {
      await ctx.blobs.remove(BUCKETS.chatMedia, [thumbPath]);
    }
  }
  if (scrubbed > 0) ctx.log('video location blanked', { values: scrubbed });
  return { ok: true, bytes: video.byteLength, ...(dims ? { width: dims.width, height: dims.height } : {}) };
}

/** Files of deleted chat messages (and rejected or stale uploads). Media held for a moderation case stays. */
export const deleteChatMedia: JobHandler = async (payload, ctx) => {
  const paths = Array.isArray(payload.paths) ? (payload.paths as unknown[]).filter((p): p is string => typeof p === 'string' && p.length > 0) : [];
  if (!paths.length) return;
  const held = new Set((await ctx.sql`select path from internal.chat_held_media where path = any(${pgArray(paths)}::text[])`).map((r) => r.path as string));
  const remove = paths.filter((p) => !held.has(p));
  if (remove.length) await ctx.blobs.remove(BUCKETS.chatMedia, remove);
};

/**
 * Notifications for one message in a big group, in batches of 500 members (the send only queues this job).
 * A very big group continues in a fresh job after 50 batches, so no single run takes too long.
 */
export const chatFanout: JobHandler = async (payload, ctx) => {
  const messageId = String(payload.message_id ?? '');
  if (!messageId) throw new NonRetryableError('payload.message_id missing');
  let after: string | null = typeof payload.after === 'string' ? payload.after : null;
  for (let batch = 0; batch < 50; batch++) {
    const [row] = await ctx.sql`select internal.chat_fanout_batch(${messageId}::uuid, ${after}::uuid, 500) as last`;
    after = (row?.last as string | null) ?? null;
    if (!after) return;
  }
  await ctx.sql`select internal.enqueue_job('notifications', 'chat_fanout', ${ctx.sql.json({ message_id: messageId, after })}::jsonb, null, now())`;
};
