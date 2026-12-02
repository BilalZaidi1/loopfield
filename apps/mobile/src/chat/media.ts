import * as ImagePicker from 'expo-image-picker';
import * as VideoThumbnails from 'expo-video-thumbnails';
import { ApiError } from '@/lib/api';
import { supabase } from '@/lib/supabase';
import { prepareImage, useSignedUrl } from '@/features/social/media';
import { chatApi } from './api';

/**
 * Photos, videos and voice notes for chat. Photos are re-encoded on the phone (location removed) before
 * upload; the server strips them again and blanks video locations before anyone else sees them. Files go
 * to the private chat-media bucket at a path the server reserved for this sender.
 */
export interface PendingMedia {
  key: string;
  kind: 'image' | 'video';
  uri: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  mime: string;
}

export interface VoiceClip {
  uri: string;
  durationMs: number;
  waveform: number[];
}

const VIDEO_TYPES: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', qt: 'video/quicktime' };

function videoMime(asset: ImagePicker.ImagePickerAsset): string | null {
  if (asset.mimeType === 'video/mp4' || asset.mimeType === 'video/quicktime') return asset.mimeType;
  const ext = (asset.fileName ?? asset.uri).split('?')[0]!.split('.').pop()?.toLowerCase() ?? '';
  return VIDEO_TYPES[ext] ?? null;
}

function toPending(asset: ImagePicker.ImagePickerAsset, i: number): PendingMedia | null {
  const key = `${Date.now()}-${i}-${asset.assetId ?? asset.uri}`;
  if (asset.type === 'video') {
    const mime = videoMime(asset);
    if (!mime) return null;
    return { key, kind: 'video', uri: asset.uri, width: asset.width || null, height: asset.height || null, durationMs: asset.duration ?? null, mime };
  }
  return { key, kind: 'image', uri: asset.uri, width: asset.width || null, height: asset.height || null, durationMs: null, mime: 'image/jpeg' };
}

/** The system picker (no media-library permission needed on Android). */
export async function pickMedia(opts: { limit: number; photos: boolean; videos: boolean; videoSeconds: number }): Promise<{ items: PendingMedia[]; skipped: number }> {
  const types: ImagePicker.MediaType[] = [...(opts.photos ? (['images'] as const) : []), ...(opts.videos ? (['videos'] as const) : [])];
  if (!types.length || opts.limit <= 0) return { items: [], skipped: 0 };
  const res = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: types,
    allowsMultipleSelection: opts.limit > 1,
    selectionLimit: opts.limit,
    quality: 1,
    videoMaxDuration: opts.videoSeconds,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
    exif: false
  });
  if (res.canceled) return { items: [], skipped: 0 };
  const items = res.assets.map(toPending).filter((x): x is PendingMedia => x !== null);
  return { items: items.slice(0, opts.limit), skipped: res.assets.length - items.length };
}

export async function takePhoto(): Promise<PendingMedia | null> {
  const perm = await ImagePicker.requestCameraPermissionsAsync();
  if (!perm.granted) throw new ApiError('camera_denied', 'Allow camera access in Settings to take a photo.');
  const res = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1, exif: false });
  if (res.canceled || !res.assets[0]) return null;
  return toPending(res.assets[0], 0);
}

async function readBytes(uri: string): Promise<ArrayBuffer> {
  return (await fetch(uri)).arrayBuffer();
}

async function put(path: string, body: ArrayBuffer, contentType: string): Promise<void> {
  const { error } = await supabase().storage.from('chat-media').upload(path, body, { contentType, upsert: true });
  if (error) throw new ApiError('upload_failed', 'The upload did not finish. Try sending it again.');
}

/** Prepares and uploads one photo or video; returns the attachment id to send with the message. */
export async function uploadMedia(conversationId: string, m: PendingMedia, limits: { videoMb: number; videoSeconds: number }): Promise<string> {
  if (m.kind === 'image') {
    const img = await prepareImage(m.uri, { maxEdge: 2048 });
    const bytes = await readBytes(img.uri);
    const slot = await chatApi.prepareUpload(conversationId, { kind: 'image', mime: 'image/jpeg', bytes: bytes.byteLength, width: img.width, height: img.height });
    await put(slot.path, bytes, 'image/jpeg');
    return slot.id;
  }
  if (m.durationMs != null && m.durationMs > limits.videoSeconds * 1000 + 999) {
    throw new ApiError('video_too_long', `Videos can be up to ${limits.videoSeconds} seconds.`);
  }
  const bytes = await readBytes(m.uri);
  if (bytes.byteLength > limits.videoMb * 1024 * 1024) {
    throw new ApiError('video_too_large', `Videos can be up to ${limits.videoMb} MB.`);
  }
  // Poster frame, re-encoded small on the phone.
  let poster: ArrayBuffer | null = null;
  try {
    const frame = await VideoThumbnails.getThumbnailAsync(m.uri, { time: 0, quality: 0.7 });
    poster = await readBytes((await prepareImage(frame.uri, { maxEdge: 640 })).uri);
  } catch {
    poster = null;
  }
  const slot = await chatApi.prepareUpload(conversationId, {
    kind: 'video',
    mime: m.mime,
    bytes: bytes.byteLength,
    durationMs: Math.round(m.durationMs ?? 0),
    width: m.width,
    height: m.height
  });
  await put(slot.path, bytes, m.mime);
  if (poster && slot.thumb_path) await put(slot.thumb_path, poster, 'image/jpeg').catch(() => {});
  return slot.id;
}

export async function uploadVoice(conversationId: string, clip: VoiceClip): Promise<string> {
  const bytes = await readBytes(clip.uri);
  const slot = await chatApi.prepareUpload(conversationId, { kind: 'voice', mime: 'audio/mp4', bytes: bytes.byteLength, durationMs: Math.round(clip.durationMs), waveform: clip.waveform });
  await put(slot.path, bytes, 'audio/mp4');
  return slot.id;
}

/** Short-lived signed link for a chat file (storage decides who may get one). */
export function useChatMediaUrl(path: string | null | undefined) {
  return useSignedUrl('chat-media', path);
}
