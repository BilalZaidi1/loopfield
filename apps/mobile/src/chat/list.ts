import type { InboxItem } from './types';

/**
 * The chat list's own rules (tested in __tests__/chat.test.ts): which chats sit in Archived, what
 * pressing and holding a chat offers, and how the list looks at once after an action, before the
 * server confirms.
 */

export type ChatListAction = 'read' | 'archive' | 'unarchive' | 'mute' | 'unmute' | 'delete' | 'clear';
export type ChatOption = ChatListAction | 'details';

export function chatItemName(c: Pick<InboxItem, 'kind' | 'group' | 'other'>): string {
  return c.kind === 'group' ? c.group?.name ?? 'Group chat' : c.other?.name ?? 'Runner';
}

/** Archived chats stay apart, whatever arrives, until moved back. */
export function splitInbox(items: InboxItem[]): { main: InboxItem[]; archived: InboxItem[]; archivedUnread: number; requests: InboxItem[]; requestsUnread: number } {
  const main: InboxItem[] = [];
  const archived: InboxItem[] = [];
  const requests: InboxItem[] = [];
  let archivedUnread = 0;
  let requestsUnread = 0;
  for (const c of items) {
    // Message requests waiting for you sit behind the Requests row until you accept or reply.
    if (c.request === 'incoming') {
      requests.push(c);
      if (c.unread > 0) requestsUnread++;
    } else if (c.archived) {
      archived.push(c);
      if (c.unread > 0) archivedUnread++;
    } else {
      main.push(c);
    }
  }
  return { main, archived, archivedUnread, requests, requestsUnread };
}

/** Matches a chat's name or the other runner's handle. */
export function matchesChat(c: InboxItem, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return chatItemName(c).toLowerCase().includes(q) || (c.other?.handle ?? '').toLowerCase().includes(q);
}

/**
 * Pressing and holding a chat, in this order. A one-to-one chat can be deleted (for this runner only);
 * a group chat can be cleared instead, since the runner stays in the group.
 */
export function chatOptions(c: Pick<InboxItem, 'kind' | 'unread' | 'muted' | 'archived' | 'last'>): ChatOption[] {
  const out: ChatOption[] = [];
  if (c.unread > 0 && c.last) out.push('read');
  out.push(c.archived ? 'unarchive' : 'archive', c.muted ? 'unmute' : 'mute', 'details');
  if (c.kind === 'dm') out.push('delete');
  else if (c.last) out.push('clear');
  return out;
}

/** The two actions a swipe shows: move to or from Archived, and delete (one-to-one) or clear (group). */
export function swipeActions(c: Pick<InboxItem, 'kind' | 'archived' | 'last'>): ChatListAction[] {
  const second: ChatListAction[] = c.kind === 'dm' ? ['delete'] : c.last ? ['clear'] : [];
  return [c.archived ? 'unarchive' : 'archive', ...second];
}

/** The list right after an action, shown while the server confirms (and put back if it says no). */
export function applyListAction(items: InboxItem[], id: string, action: ChatListAction): InboxItem[] {
  if (action === 'delete') return items.filter((c) => c.id !== id);
  return items.map((c) => {
    if (c.id !== id) return c;
    switch (action) {
      case 'archive':
        return { ...c, archived: true };
      case 'unarchive':
        return { ...c, archived: false };
      case 'mute':
        return { ...c, muted: true };
      case 'unmute':
        return { ...c, muted: false };
      case 'read':
        return { ...c, unread: 0, mentioned: false };
      case 'clear':
        return { ...c, last: null, unread: 0, mentioned: false };
      default:
        return c;
    }
  });
}
