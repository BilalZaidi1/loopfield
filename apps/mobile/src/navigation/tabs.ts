import type { IconName } from '@/components/icons';

/**
 * The five main tabs, in order (docs/DESIGN.md "Navigation"): Home · Progress · Go · Map · Messages, with Go
 * as the raised middle button that opens the recorder. Route names stay as they were (`record`, `inbox`) so
 * links, invitations and pushes keep working.
 */
export const MAIN_TABS = [
  { name: 'home', title: 'Home', icon: 'home' },
  { name: 'progress', title: 'Progress', icon: 'progress' },
  { name: 'record', title: 'Go', icon: 'record' },
  { name: 'map', title: 'Map', icon: 'map' },
  { name: 'inbox', title: 'Messages', icon: 'chat' }
] as const satisfies readonly { name: string; title: string; icon: IconName }[];

export type MainTab = (typeof MAIN_TABS)[number]['name'];

/** The raised middle button: it opens the recorder over any tab instead of switching tabs. */
export const GO_TAB: MainTab = 'record';

export const TAB_ICONS: Record<string, IconName> = Object.fromEntries(MAIN_TABS.map((t) => [t.name, t.icon]));

/** What a tab's badge counts: unread chats on Messages; nothing elsewhere (invitations sit on Home's Groups button). */
export function tabBadge(name: string, counts: { messages?: number } | null | undefined): number {
  return name === 'inbox' ? Math.max(0, counts?.messages ?? 0) : 0;
}
