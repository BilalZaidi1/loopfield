import { describe, expect, it } from 'vitest';
import { isIsoVideo, scrubVideoLocation, topLevelBoxes, UnsupportedVideoError } from '../src/media/video.ts';
import { chatPushPreview } from '../src/notifications/policy.ts';

const enc = new TextEncoder();
const dec = new TextDecoder('latin1');

function box(type: string, ...children: Uint8Array[]): Uint8Array {
  const body = children.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(8 + body);
  new DataView(out.buffer).setUint32(0, 8 + body);
  out.set(enc.encode(type), 4);
  let at = 8;
  for (const c of children) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
const concat = (...parts: Uint8Array[]) => box('xxxx', ...parts).subarray(8);
const text = (s: string) => enc.encode(s);

/** A small QuickTime-shaped file: ftyp, moov with ©xyz and an Apple location item, mdat with look-alike bytes. */
function sampleVideo(): Uint8Array {
  const xyz = box('©xyz', text('\u0000\u0012\u0015Ç+37.3318-122.0312+010.000/'));
  const meta = box('meta', box('keys', text('mdtacom.apple.quicktime.location.ISO6709')), box('ilst', box('data', text('+51.5007-000.1246/'))));
  const xmp = box('uuid', text('<x:xmpmeta><rdf:Description exif:GPSLatitude="51,30.042N" exif:GPSLongitude="0,7.476W"/></x:xmpmeta>'));
  const moov = box('moov', box('mvhd', new Uint8Array(20)), box('udta', xyz, meta));
  const mdat = box('mdat', text('+12.3456-012.3456/ frames look like this but are not metadata'));
  return concat(box('ftyp', text('qt  \u0000\u0000\u0000\u0000qt  ')), moov, xmp, mdat);
}

describe('video location scrubbing (PRD §9/§11)', () => {
  it('blanks ISO 6709 locations and XMP GPS values without changing the file length', () => {
    const v = sampleVideo();
    const length = v.length;
    expect(isIsoVideo(v)).toBe(true);
    expect(scrubVideoLocation(v)).toBe(4);
    expect(v.length).toBe(length);
    const s = dec.decode(v);
    expect(s).not.toContain('37.3318');
    expect(s).not.toContain('51.5007');
    expect(s).not.toContain('30.042N');
    expect(s).toContain('+00.0000+000.0000+000.000/');
    // Media data is never touched.
    expect(s).toContain('+12.3456-012.3456/ frames');
    // The box structure still holds.
    expect(topLevelBoxes(v).map((b) => b.type)).toEqual(['ftyp', 'moov', 'uuid', 'mdat']);
  });

  it('is idempotent and leaves clean files alone', () => {
    const v = sampleVideo();
    scrubVideoLocation(v);
    const once = v.slice();
    expect(scrubVideoLocation(v)).toBe(0);
    expect(v).toEqual(once);
    const clean = concat(box('ftyp', text('isom')), box('moov', box('mvhd', new Uint8Array(20))), box('mdat', text('data')));
    expect(scrubVideoLocation(clean)).toBe(0);
  });

  it('refuses files that are not MP4 or QuickTime', () => {
    expect(() => scrubVideoLocation(text('GIF89a not a video at all'))).toThrow(UnsupportedVideoError);
    expect(() => scrubVideoLocation(concat(box('ftyp', text('isom')), box('mdat', text('no moov'))))).toThrow(UnsupportedVideoError);
    const truncated = sampleVideo().subarray(0, 40);
    expect(isIsoVideo(truncated)).toBe(false);
  });
});

describe('chat push previews (FR45)', () => {
  it('names the sender and the kind of message, never the text', () => {
    expect(chatPushPreview('message', 'Ali', {})).toEqual({ title: 'New message', body: 'Ali sent you a message' });
    expect(chatPushPreview('message', 'Ali', { media: 'voice' })).toEqual({ title: 'New message', body: 'Ali sent you a voice note' });
    expect(chatPushPreview('message', null, { count: 3 })).toEqual({ title: 'New messages', body: 'Someone sent you 3 messages' });
  });

  it('uses the group name for group chats and says when you are mentioned or replied to', () => {
    expect(chatPushPreview('group_message', 'Bea', { group: 'Dawn Crew', media: 'photo' })).toEqual({ title: 'Dawn Crew', body: 'Bea sent a photo' });
    expect(chatPushPreview('group_message', 'Bea', { group: 'Dawn Crew', count: 5 })).toEqual({ title: 'Dawn Crew', body: '5 new messages' });
    expect(chatPushPreview('chat_mention', 'Bea', { group: 'Dawn Crew' })).toEqual({ title: 'Dawn Crew', body: 'Bea mentioned you' });
    expect(chatPushPreview('thread_reply', 'Bea', {})).toEqual({ title: 'New reply', body: 'Bea replied in a thread' });
    expect(chatPushPreview('story_reply', 'Ali', {})).toEqual({ title: 'Story reply', body: 'Ali replied to your story' });
    expect(chatPushPreview('story_reply', 'Ali', { count: 2 })).toEqual({ title: 'New messages', body: 'Ali sent you 2 messages' });
    expect(chatPushPreview('group_message', 'Bea', { group: 'A'.repeat(60) }).title).toHaveLength(40);
  });
});
