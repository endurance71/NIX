import type { RealtimeChannel } from '@supabase/supabase-js';
import type { supabase } from './supabase';
import {
  CHAT_MESSAGE_SAVED_EVENT,
  CHAT_TYPING_EVENT,
  buildTypingPayload,
  createTypingSender,
  parsePeerTypingPayload,
  type TypingSender,
} from './chatTyping';

type ChatTypingClient = Pick<typeof supabase, 'channel' | 'getChannels' | 'removeChannel' | 'realtime'>;

export type ChatTypingSessionOptions = {
  client: ChatTypingClient;
  /** The pair topic from `chatTypingTopic`. */
  topic: string;
  currentUserId: string;
  peerId: string;
  /** The peer started / stopped typing; also `false` when the join is rejected or lost. */
  onPeerTyping: (typing: boolean) => void;
  /** A participant saved / unsaved a message in this chat (server broadcast on the pair topic). */
  onMessageSaveChanged: () => void;
};

export type ChatTypingSession = {
  /** The composer's typing state machine; it sends only through the joined channel. */
  sender: TypingSender;
  /**
   * Tells the peer we stopped (no-op when they were never told otherwise), drops the sender's
   * timers and leaves the topic. Does not report `onPeerTyping(false)`: the caller resets its own
   * state.
   */
  close: () => void;
};

/**
 * One visit to the pair's private broadcast topic: joins right away and stays joined until
 * `close()`. If the backend rejects the private join (migration not deployed, not friends,
 * blocked) or the channel is lost, the session goes silent: no indicator, no retries, no errors.
 */
export function openChatTypingSession({
  client,
  topic,
  currentUserId,
  peerId,
  onPeerTyping,
  onMessageSaveChanged,
}: ChatTypingSessionOptions): ChatTypingSession {
  let disposed = false;
  let joined = false;
  let channel: RealtimeChannel | null = null;

  const leave = () => {
    const current = channel;
    channel = null;
    joined = false;
    if (current) void client.removeChannel(current).catch(() => undefined);
  };

  const sender = createTypingSender({
    send: (typing) => {
      // Never fall back to the REST broadcast endpoint: only a joined channel sends.
      if (!joined || !channel) return;
      void channel
        .send({
          type: 'broadcast',
          event: CHAT_TYPING_EVENT,
          payload: buildTypingPayload(currentUserId, typing),
        })
        .catch(() => undefined);
    },
  });

  const join = async () => {
    try {
      // `client.channel(topic)` would hand back a channel from an earlier visit that is still
      // leaving; remove leftovers first.
      await Promise.all(
        client
          .getChannels()
          .filter((existing) => existing.topic === `realtime:${topic}`)
          .map((stale) => client.removeChannel(stale).catch(() => undefined)),
      );
      // Private channels are authorized by the JWT sent with the join.
      await client.realtime.setAuth().catch(() => undefined);
      if (disposed) return;
      const next = client
        .channel(topic, { config: { private: true, broadcast: { self: false, ack: false } } })
        .on('broadcast', { event: CHAT_TYPING_EVENT }, ({ payload }) => {
          const typing = parsePeerTypingPayload(payload, peerId);
          if (typing !== null) onPeerTyping(typing);
        })
        .on('broadcast', { event: CHAT_MESSAGE_SAVED_EVENT }, () => {
          onMessageSaveChanged();
        });
      channel = next;
      next.subscribe((status) => {
        if (channel !== next) return;
        if (status === 'SUBSCRIBED') {
          joined = true;
          return;
        }
        joined = false;
        // Rejected (no policy in production yet, not friends) or lost: stay silent until the
        // next focus instead of retrying in a loop.
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          sender.dispose();
          leave();
          onPeerTyping(false);
        }
      });
    } catch {
      leave();
    }
  };
  void join();

  return {
    sender,
    close: () => {
      disposed = true;
      sender.stop();
      sender.dispose();
      leave();
    },
  };
}
