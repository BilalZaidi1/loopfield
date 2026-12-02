import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSession } from '@/state/session';
import { chatApi } from './api';
import { openInboxChannel } from './realtime';

/** The chat list (newest first), refreshed by realtime and on focus. */
export function useInbox() {
  const { userId } = useSession();
  return useQuery({ queryKey: ['chat_inbox', userId], enabled: Boolean(userId), staleTime: 15_000, queryFn: () => chatApi.inbox() });
}

/**
 * Keeps the chat list and the Messages badge current while the app is open: one private realtime
 * channel per signed-in runner (inbox:<id>), carrying only "chat <id> changed".
 */
export function useChatListRealtime(): void {
  const { userId } = useSession();
  const qc = useQueryClient();
  useEffect(() => {
    if (!userId) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void qc.invalidateQueries({ queryKey: ['chat_inbox'] });
        void qc.invalidateQueries({ queryKey: ['badge_counts'] });
      }, 300);
    };
    const close = openInboxChannel(userId, refresh, refresh);
    return () => {
      if (timer) clearTimeout(timer);
      close();
    };
  }, [userId, qc]);
}
