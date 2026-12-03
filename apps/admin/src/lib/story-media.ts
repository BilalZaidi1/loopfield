import 'server-only';
import { supabaseServer } from '@/lib/supabase/server';
import { fixturesEnabled } from '@/lib/fixtures';
import { STORY_LINK_SECONDS } from './story';

/**
 * A short-lived link to a reported story's picture. Reporting holds the picture for the case, and storage
 * lets moderators read a held picture with their own session (the console never uses a secret key). Null
 * when it cannot be signed; the page then says the picture is no longer available.
 */
export async function signStoryPicture(path: string | null | undefined): Promise<string | null> {
  if (!path || fixturesEnabled) return null;
  try {
    const sb = await supabaseServer();
    const { data, error } = await sb.storage.from('story-media').createSignedUrl(path, STORY_LINK_SECONDS);
    return error || !data ? null : data.signedUrl;
  } catch (e) {
    console.error(e);
    return null;
  }
}
