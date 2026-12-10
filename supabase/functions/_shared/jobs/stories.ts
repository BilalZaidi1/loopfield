import { BUCKETS } from '../blobs.ts';
import { isJpeg, jpegDimensions, stripJpegMetadata, UnsupportedImageError } from '../core/index.ts';
import { pgArray } from '../clients.ts';
import { NonRetryableError, type JobHandler } from './context.ts';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_SIDE = 4096;

/**
 * A story's picture is checked before anyone but its author sees it: metadata removed (the phone draws a
 * fresh JPEG, so there should be none) and its size checked. The verdict goes to internal.story_media_result,
 * which publishes the story at once (stories never wait for the publication delay) or ends it and deletes
 * the picture.
 */
export const processStoryMedia: JobHandler = async (payload, ctx) => {
  const storyId = String(payload.story_id ?? '');
  if (!storyId) throw new NonRetryableError('payload.story_id missing');
  const [story] = await ctx.sql`select media_path, status, uploaded_at from public.stories where id = ${storyId}`;
  if (!story || story.status !== 'processing' || !story.uploaded_at) return;
  const path = story.media_path as string;
  let verdict: { ok: boolean; width: number | null; height: number | null } = { ok: false, width: null, height: null };
  const original = await ctx.blobs.get(BUCKETS.storyMedia, path);
  if (original && original.byteLength <= MAX_IMAGE_BYTES && isJpeg(original)) {
    try {
      const { bytes } = stripJpegMetadata(original);
      const dims = jpegDimensions(bytes);
      if (dims && dims.width <= MAX_SIDE && dims.height <= MAX_SIDE) {
        await ctx.blobs.put(BUCKETS.storyMedia, path, bytes, 'image/jpeg');
        verdict = { ok: true, width: dims.width, height: dims.height };
      }
    } catch (e) {
      if (!(e instanceof UnsupportedImageError)) throw e;
    }
  }
  if (!verdict.ok) ctx.log('story picture turned away', { story: storyId });
  await ctx.sql`select internal.story_media_result(${storyId}::uuid, ${verdict.ok}, ${verdict.width}::int, ${verdict.height}::int)`;
};

/**
 * Pictures of stories that ended, were taken down or turned away. A picture held for a moderation case
 * stays, and so does one whose story is up again (a moderator restored it).
 */
export const deleteStoryMedia: JobHandler = async (payload, ctx) => {
  const paths = Array.isArray(payload.paths) ? (payload.paths as unknown[]).filter((p): p is string => typeof p === 'string' && p.length > 0) : [];
  if (!paths.length) return;
  const keep = new Set(
    (await ctx.sql`
      select path from internal.story_held_media where path = any(${pgArray(paths)}::text[])
      union
      select media_path from public.stories where media_path = any(${pgArray(paths)}::text[]) and status in ('processing', 'published')`).map((r) => r.path as string)
  );
  const remove = paths.filter((p) => !keep.has(p));
  if (remove.length) await ctx.blobs.remove(BUCKETS.storyMedia, remove);
};
