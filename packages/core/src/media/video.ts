/**
 * Location scrubbing for chat videos (MP4 and QuickTime), PRD §9/§11: no location metadata reaches
 * other people. Phones store where a video was shot as ISO 6709 text, e.g. "+37.3318-122.0312+010.000/",
 * in the QuickTime `©xyz` atom (Android and older iPhones) and in the `com.apple.quicktime.location.ISO6709`
 * metadata item (iPhone); editing apps can add XMP with `exif:GPS…` values.
 *
 * The file is changed in place and never changes length, so no box size or chunk offset moves and the
 * video still plays: every digit of a location becomes 0 (and a minus sign a plus), XMP GPS values
 * become zeros. Media data (`mdat`) is not scanned, so sample bytes can never be touched.
 * Runs in Deno and Node without native dependencies.
 */

export class UnsupportedVideoError extends Error {}

/** ISO 6709 point with decimals (as phones write it), with optional altitude and trailing slash. */
const ISO6709 = /[+-]\d{2}\.\d{2,}[+-]\d{3}\.\d{2,}(?:[+-]\d+(?:\.\d+)?)?\/?/g;
/** XMP GPS fields in attribute (`exif:GPSLatitude="…"`) or element (`<exif:GPSLatitude>…<`) form. */
const XMP_GPS = /exif:GPS[A-Za-z]*(?:="|>)([^"<]{1,80})/g;

interface Box {
  type: string;
  start: number;
  end: number;
}

function readUint32(b: Uint8Array, at: number): number {
  return ((b[at]! << 24) >>> 0) + (b[at + 1]! << 16) + (b[at + 2]! << 8) + b[at + 3]!;
}

/** Top-level boxes of an ISO BMFF file; throws if the structure does not hold together. */
export function topLevelBoxes(bytes: Uint8Array): Box[] {
  const boxes: Box[] = [];
  let at = 0;
  while (at + 8 <= bytes.length) {
    let size = readUint32(bytes, at);
    const type = String.fromCharCode(bytes[at + 4]!, bytes[at + 5]!, bytes[at + 6]!, bytes[at + 7]!);
    if (size === 1) {
      if (at + 16 > bytes.length) throw new UnsupportedVideoError('truncated box header');
      const high = readUint32(bytes, at + 8);
      const low = readUint32(bytes, at + 12);
      size = high * 2 ** 32 + low;
    } else if (size === 0) {
      size = bytes.length - at;
    }
    if (size < 8 || at + size > bytes.length) throw new UnsupportedVideoError('box runs past the end of the file');
    boxes.push({ type, start: at, end: at + size });
    at += size;
  }
  if (at !== bytes.length) throw new UnsupportedVideoError('trailing bytes after the last box');
  return boxes;
}

/** True for MP4/QuickTime files: a well-formed box list that has a `moov` box. */
export function isIsoVideo(bytes: Uint8Array): boolean {
  try {
    const boxes = topLevelBoxes(bytes);
    return boxes.some((b) => b.type === 'moov') && boxes.some((b) => b.type === 'ftyp' || b.type === 'wide' || b.type === 'mdat');
  } catch {
    return false;
  }
}

function latin1(bytes: Uint8Array, start: number, end: number): string {
  let s = '';
  for (let i = start; i < end; i += 8192) s += String.fromCharCode(...bytes.subarray(i, Math.min(end, i + 8192)));
  return s;
}

function zeroDigits(bytes: Uint8Array, start: number, end: number): void {
  for (let i = start; i < end; i++) {
    const c = bytes[i]!;
    if (c >= 0x30 && c <= 0x39) bytes[i] = 0x30;
    else if (c === 0x2d) bytes[i] = 0x2b; // '-' to '+', so the point reads +00.0000+000.0000
  }
}

/**
 * Blanks location metadata in place. Returns how many location values were blanked (values that are
 * already blank are not counted, so a second pass returns 0).
 * Throws UnsupportedVideoError when the bytes are not an MP4/QuickTime file.
 */
export function scrubVideoLocation(bytes: Uint8Array): number {
  const boxes = topLevelBoxes(bytes);
  if (!boxes.some((b) => b.type === 'moov')) throw new UnsupportedVideoError('not an MP4 or QuickTime video');
  let count = 0;
  for (const box of boxes) {
    if (box.type === 'mdat' || box.type === 'free' || box.type === 'skip') continue;
    const text = latin1(bytes, box.start, box.end);
    for (const m of text.matchAll(ISO6709)) {
      if (!/[1-9-]/.test(m[0])) continue; // already blank
      zeroDigits(bytes, box.start + m.index!, box.start + m.index! + m[0].length);
      count++;
    }
    for (const m of text.matchAll(XMP_GPS)) {
      if (/^0+$/.test(m[1]!)) continue; // already blank
      const valueStart = box.start + m.index! + m[0].length - m[1]!.length;
      for (let i = valueStart; i < valueStart + m[1]!.length; i++) bytes[i] = 0x30;
      count++;
    }
  }
  return count;
}
