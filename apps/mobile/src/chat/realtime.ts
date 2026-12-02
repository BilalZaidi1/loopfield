import type { RealtimeChannel } from '@supabase/supabase-js';
import { log } from '@/lib/log';
import { supabase } from '@/lib/supabase';

/**
 * Realtime carries signals only, never message content (docs/CHAT.md): `change` (a version), `read`
 * (who read up to which message) and `typing` on chat:<id>; `inbox` on inbox:<own id>. Channels are
 * private: the server lets only members join. Whatever arrives, the phone fetches through RPCs, and it
 * also syncs whenever a channel (re)connects, so a missed signal is only a delay.
 */
export type ChatSignal =
  | { type: 'change'; version: number }
  | { type: 'read'; userId: string; seq: number }
  | { type: 'typing'; userId: string; typing: boolean };

async function privateChannel(topic: string): Promise<RealtimeChannel> {
  const sb = supabase();
  // Private channels authorize with the signed-in session's token.
  await sb.realtime.setAuth();
  return sb.channel(topic, { config: { private: true, broadcast: { self: false, ack: false } } });
}

export interface ConversationChannel {
  sendTyping(userId: string, typing: boolean): void;
  close(): void;
}

export function openConversationChannel(
  conversationId: string,
  onSignal: (s: ChatSignal) => void,
  onConnected: () => void
): ConversationChannel {
  let channel: RealtimeChannel | null = null;
  let closed = false;
  void privateChannel(`chat:${conversationId}`)
    .then((ch) => {
      if (closed) {
        void supabase().removeChannel(ch);
        return;
      }
      channel = ch
        .on('broadcast', { event: 'change' }, ({ payload }) => onSignal({ type: 'change', version: Number((payload as { v?: number })?.v ?? 0) }))
        .on('broadcast', { event: 'read' }, ({ payload }) => {
          const p = payload as { u?: string; s?: number };
          if (p?.u) onSignal({ type: 'read', userId: p.u, seq: Number(p.s ?? 0) });
        })
        .on('broadcast', { event: 'typing' }, ({ payload }) => {
          const p = payload as { u?: string; t?: boolean };
          if (p?.u) onSignal({ type: 'typing', userId: p.u, typing: Boolean(p.t) });
        })
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') onConnected();
          else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') log.warn(`chat channel not connected: ${status}`);
        });
    })
    .catch((e) => log.warn(`chat channel failed: ${String((e as Error)?.message ?? e)}`));
  return {
    sendTyping(userId, typing) {
      void channel?.send({ type: 'broadcast', event: 'typing', payload: { u: userId, t: typing } });
    },
    close() {
      closed = true;
      if (channel) void supabase().removeChannel(channel);
      channel = null;
    }
  };
}

/** The signed-in runner's chat list topic: "something changed in chat <id>". */
export function openInboxChannel(userId: string, onChange: (conversationId: string) => void, onConnected: () => void): () => void {
  let channel: RealtimeChannel | null = null;
  let closed = false;
  void privateChannel(`inbox:${userId}`)
    .then((ch) => {
      if (closed) {
        void supabase().removeChannel(ch);
        return;
      }
      channel = ch
        .on('broadcast', { event: 'inbox' }, ({ payload }) => {
          const c = (payload as { c?: string })?.c;
          if (c) onChange(c);
        })
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') onConnected();
        });
    })
    .catch((e) => log.warn(`inbox channel failed: ${String((e as Error)?.message ?? e)}`));
  return () => {
    closed = true;
    if (channel) void supabase().removeChannel(channel);
    channel = null;
  };
}
