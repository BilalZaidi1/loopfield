import { smoothstep } from '@/story/state';

/** How much the field steps back where the page's own content leads (the board, badges, phone, FAQ). */
export function dimAt(T: number): number {
  const band = (a: number, b: number, c: number, d: number) => smoothstep(a, b, T) * (1 - smoothstep(c, d, T));
  return Math.max(
    band(1.98, 2.2, 2.8, 3.02) * 0.82,
    band(6.98, 7.18, 7.84, 8.04) * 0.8,
    band(8.98, 9.14, 9.86, 10.02) * 0.8,
    smoothstep(11.05, 11.4, T) * 0.75
  );
}
