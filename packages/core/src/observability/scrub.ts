/**
 * Scrubbing for error reports and server logs (PostHog error tracking, edge/worker logs).
 * Removes secrets, credentials, email addresses, precise coordinates, health values and message
 * or post text before anything leaves the device or server.
 */

const SENSITIVE_KEY =
  /^(lat|lng|lon|latitude|longitude|coords?|coordinates|location|locations|samples?|trace|polygon|ring|geometry|geojson|heart.?rate|hr|hrv|sleep|vo2.?max|steps|calories|energy|body|text|message_text|content|caption|comment|bio|email|phone|password|passcode|token|access_token|refresh_token|id_token|authorization|cookie|set-cookie|secret|api.?key|signature|x-signature|svix-signature|webhook-signature|stream.?token|jwt|address)$/i;

const PATTERNS: Array<[RegExp, string]> = [
  [/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[jwt]'],
  [/\b(sk|pk|rk|whsec|re|phc|phx|sbp)_[A-Za-z0-9_]{12,}\b/g, '[key]'],
  [/\b(sk|pk)\.[A-Za-z0-9._-]{20,}\b/g, '[mapbox-token]'],
  [/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'],
  // Decimal coordinate pairs such as "24.86071, 67.00113" or "lat=24.8 lng=67.0"
  [/-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}/g, '[coords]'],
  [/\b(lat|lng|lon|latitude|longitude)\s*[=:]\s*-?\d{1,3}\.\d+/gi, '$1=[redacted]'],
  [/POINT\s*\([^)]*\)|POLYGON\s*\(\([^)]*\)\)|LINESTRING\s*\([^)]*\)/gi, '[wkt]']
];

export function scrubText(input: string): string {
  let out = input;
  for (const [re, replacement] of PATTERNS) out = out.replace(re, replacement);
  return out;
}

export function scrubValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[depth]';
  if (typeof value === 'string') return scrubText(value);
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => scrubValue(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) ? '[redacted]' : scrubValue(v, depth + 1);
    }
    return out;
  }
  return value;
}
