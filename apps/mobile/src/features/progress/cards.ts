/**
 * Progress (Activities view), top to bottom: cards that each open their own page, then the range chart,
 * training, personal bests and the activity history link. The cards used to sit on Home.
 */
export const PROGRESS_CARDS = [
  { key: 'week', title: 'This week', href: '/activities' },
  { key: 'ground', title: 'Your ground', href: '/map' },
  { key: 'badges', title: 'Badges and rank', href: '/achievements' },
  { key: 'leaderboard', title: 'Leaderboard', href: '/leaderboard' },
  { key: 'points', title: 'Movement points', href: '/points' },
  { key: 'seasons', title: 'Season history', href: '/seasons' },
  { key: 'goals', title: 'Goals and trends', href: '/goals' }
] as const;

export type ProgressCardKey = (typeof PROGRESS_CARDS)[number]['key'];

/** After the cards: the range chart, training, personal bests and the link to every run. */
export const PROGRESS_TAIL = ['range', 'training', 'bests', 'history'] as const;
