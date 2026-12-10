export type HomeFeed = 'following' | 'discover';

/**
 * Which feed Home opens on: Discover while you follow nobody and belong to no group, Following otherwise.
 * Null while either count is still loading; Following when they could not be loaded.
 */
export function homeFeedDefault({ following, groups, failed }: { following: number | undefined; groups: number | undefined; failed: boolean }): HomeFeed | null {
  if (following !== undefined && groups !== undefined) return following === 0 && groups === 0 ? 'discover' : 'following';
  return failed ? 'following' : null;
}
