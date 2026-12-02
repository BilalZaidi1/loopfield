import 'server-only';
import { supabaseServer } from '@/lib/supabase/server';
import { fixturesEnabled } from '@/lib/fixtures';
import { CHAT_MEDIA_LINK_SECONDS } from './chat-evidence';

/**
 * Short-lived links to a reported message's photos, video or voice note. Reporting holds the files for the
 * case, and storage lets only moderators read held files, with their own session (the console never uses a
 * secret key). Paths that cannot be signed are left out; the page says the file is no longer available.
 */
export async function signChatMedia(paths: (string | null | undefined)[]): Promise<Record<string, string>> {
  const list = [...new Set(paths.filter((p): p is string => Boolean(p)))];
  if (!list.length || fixturesEnabled) return {};
  try {
    const sb = await supabaseServer();
    const { data, error } = await sb.storage.from('chat-media').createSignedUrls(list, CHAT_MEDIA_LINK_SECONDS);
    if (error || !data) return {};
    const out: Record<string, string> = {};
    for (const row of data) if (row.path && row.signedUrl && !row.error) out[row.path] = row.signedUrl;
    return out;
  } catch (e) {
    console.error(e);
    return {};
  }
}
