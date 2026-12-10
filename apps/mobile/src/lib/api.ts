import { env } from '@/config/env';
import type { Database } from './database.types';
import { supabase } from './supabase';

export class ApiError extends Error {
  constructor(public code: string, message: string, public status?: number, public details?: string) {
    super(message);
  }
}

const FRIENDLY: Record<string, string> = {
  forbidden: 'You do not have access to that.',
  unauthenticated: 'Please sign in again.',
  rate_limited: 'Too many requests. Please try again shortly.',
  feature_paused: 'This is switched off for now. Please try again later.',
  'account not active': 'Your account is suspended, so this is paused. You can still record private runs, or message support from Settings.',
  account_inactive: 'Your account is suspended, so competing is paused. You can still record private runs, or message support from Settings.',
  zoom_in: 'Zoom in to load territory for this area.',
  temporarily_unavailable: 'This feature is temporarily unavailable.',
  not_configured: 'This service has not been configured yet.',
  territory_consent_required: 'Turn on territory competition in Privacy settings first.',
  speed_consent_required: 'Turn on speed titles in Privacy settings first.',
  full_private_mode: 'Full private mode is on, so competitive runs are unavailable.',
  no_active_season: 'There is no active season for this competition right now.',
  course_unavailable: 'That route is not accepting attempts.',
  capture_suspended: 'Land capture is temporarily suspended. You can still record privately.',
  speed_suspended: 'Speed titles are temporarily suspended. You can still record privately.',
  messaging_suspended: 'Messaging is temporarily unavailable.',
  not_allowed: 'This runner is not accepting messages from you.',
  blocked: 'Messaging is unavailable with this runner.',
  closed: 'This chat is closed. Messages can no longer be sent.',
  unavailable: 'This runner’s account is not available, so messages cannot be sent.',
  self: 'You cannot message yourself.',
  empty_message: 'Write something or add a photo first.',
  message_deleted: 'That message was deleted.',
  edit_window_closed: 'Messages can only be edited for a short while after sending.',
  thread_not_found: 'That thread is no longer available.',
  thread_closed: 'Replies can only go in threads of messages that are still there.',
  reply_not_found: 'The message you replied to is no longer available.',
  attachment_not_found: 'That photo or video did not finish uploading. Please try again.',
  upload_missing: 'That photo or video did not finish uploading. Please try again.',
  upload_failed: 'The upload did not finish. Check your connection and try again.',
  too_many_attachments: 'That is more photos and videos than one message can hold.',
  unsupported_media: 'That kind of file cannot be sent in chat.',
  voice_alone: 'Voice notes are sent on their own.',
  invalid_reaction: 'That reaction cannot be used.',
  can_only_report_received_messages: 'You can only report messages others sent you.',
  camera_denied: 'Camera access is off. You can turn it on in your phone’s settings.',
  microphone_denied: 'Microphone access is off. You can turn it on in your phone’s settings to record voice notes.',
  network: 'You appear to be offline.',
  insufficient_points: 'You do not have enough movement points for that. Every verified kilometre adds 10.',
  nothing_to_reclaim: 'None of those cells can be reclaimed any more. They may have changed hands.',
  season_closed: 'This season is closed, so ground can no longer be reclaimed.',
  not_participating: 'Turn on territory competition in Privacy settings to reclaim ground.',
  reclaim_suspended: 'Reclaiming is temporarily unavailable.',
  region_suspended: 'Competition in this area is suspended.',
  too_many_cells: 'Choose at most 200 cells at a time.',
  reclaim_conflict: 'The map changed while you were reclaiming. Nothing was charged; please try again.',
  set_city: 'Add your city and country to your profile to see city rankings.',
  no_country: 'Add your country to your profile to see country rankings.',
  already_appealed: 'You have already asked for a review of this. The answer will appear here.',
  'nothing to appeal': 'There is nothing to review here.',
  event_finished: 'This event has finished.',
  event_needs_territory: 'Turn on territory in Privacy settings to join territory events.',
  members_only: 'This challenge is for group members.',
  club_needed: 'Choose a club you belong to.',
  club_locked: 'You run for the same club until the event ends.',
  region_needed: 'Territory challenges need the group\'s area set first.',
  region_unavailable: 'Competition in that area is not available.',
  name_length: 'Use 3 to 60 characters for the name.',
  owner_must_transfer: 'Choose a new owner first: offer ownership in Manage. Once they accept, you can leave.',
  confirm_name: 'Type the name exactly to confirm.',
  story_unavailable: 'This story is no longer available.',
  story_limit: 'That is as many stories as you can post today.',
  caption_too_long: 'That caption is too long.',
  replies_off: 'They don’t take replies from people they haven’t chatted with.',
  request_pending: 'They haven’t answered your message yet. You can send more once they do.',
  admins_only: 'Only admins can send messages in this group.',
  not_a_follower: 'Only people who follow you can be on your list.',
  not_pending: 'This post is no longer waiting for approval.',
  'admins only': 'Only the group’s admins can do that.',
  visibility: 'A private group can’t be open to everyone.',
  'a proposal for this activity already exists': 'You have already proposed this run, or a part of it that overlaps.'
};

/** Server messages that are a key (for example `event_window`) may carry their own explanation. */
const KEY_LIKE = /^[a-z][a-z0-9_]*$/;

export function friendlyError(err: unknown): string {
  if (err instanceof ApiError) {
    const known = FRIENDLY[err.code] ?? FRIENDLY[err.message];
    if (known) return known;
    if (err.code === 'P0429') return FRIENDLY.rate_limited!;
    if (err.details && KEY_LIKE.test(err.message) && err.details.length < 200) return err.details;
    return err.message;
  }
  const e = err as { code?: string; message?: string };
  if (e?.code === '42501') return FRIENDLY.forbidden!;
  if (e?.code === 'P0429') return FRIENDLY.rate_limited!;
  if (e?.code === 'P0413') return FRIENDLY.zoom_in!;
  if (e?.message && /network|fetch failed|Network request failed/i.test(e.message)) return FRIENDLY.network!;
  return e?.message && e.message.length < 160 ? e.message : 'Something went wrong. Please try again.';
}

export type RpcName = keyof Database['public']['Functions'];

/**
 * RPC call. The function name is checked against the generated schema types; the result type is the
 * caller's view of the returned JSON. Authorization is enforced server-side by RLS and SECURITY DEFINER checks.
 */
export async function rpc<T>(fn: RpcName, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase().rpc(fn, args as never);
  if (error) {
    const err = new ApiError(error.code ?? 'rpc_error', error.message, undefined, error.details ?? undefined);
    (err as unknown as { code: string }).code = error.code ?? 'rpc_error';
    throw err;
  }
  return data as T;
}

/** Edge function call with the current session; never sends secrets from the client. */
export async function callFunction<T>(path: string, body: unknown, opts: { timeoutMs?: number } = {}): Promise<T> {
  const { data } = await supabase().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ApiError('unauthenticated', 'Please sign in again.', 401);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 30_000);
  try {
    const res = await fetch(`${env.supabaseUrl}/functions/v1/${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, apikey: env.supabaseAnonKey ?? '', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    if (!res.ok) throw new ApiError(json.error ?? `http_${res.status}`, json.message ?? json.error ?? `Request failed (${res.status})`, res.status);
    return json as T;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError('network', 'You appear to be offline.');
  } finally {
    clearTimeout(timer);
  }
}
