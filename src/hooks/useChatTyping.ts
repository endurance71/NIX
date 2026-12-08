import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { supabase } from '../lib/supabase';
import { PEER_TYPING_TIMEOUT_MS, chatTypingTopic, type TypingSender } from '../lib/chatTyping';
import { openChatTypingSession } from '../lib/chatTypingChannel';

/**
 * Typing indicator for the open 1:1 chat only: joins the pair's private broadcast topic while the
 * screen is focused and leaves on blur. Nothing is written to the database.
 *
 * If the backend rejects the private join (migration not deployed, not friends, blocked) the hook
 * stays silent: no indicator, no retries until the next focus, no errors shown.
 */
export function useChatTyping({
  peerId,
  currentUserId,
  enabled,
  onMessageSaveChanged,
}: {
  peerId: string;
  currentUserId: string;
  enabled: boolean;
  /** A participant saved / unsaved a message in this chat (server broadcast on the pair topic). */
  onMessageSaveChanged?: () => void;
}) {
  const onSaveChangedRef = useRef(onMessageSaveChanged);
  useEffect(() => {
    onSaveChangedRef.current = onMessageSaveChanged;
  }, [onMessageSaveChanged]);
  const [typingState, setTypingState] = useState<{ peerId: string; typing: boolean }>({
    peerId,
    typing: false,
  });
  const senderRef = useRef<TypingSender | null>(null);
  const peerTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearPeerTimeout = useCallback(() => {
    if (peerTimeoutRef.current !== null) clearTimeout(peerTimeoutRef.current);
    peerTimeoutRef.current = null;
  }, []);

  const setPeerTyping = useCallback(
    (typing: boolean) => {
      clearPeerTimeout();
      setTypingState((current) =>
        current.peerId === peerId && current.typing === typing ? current : { peerId, typing },
      );
      if (typing) {
        peerTimeoutRef.current = setTimeout(() => {
          peerTimeoutRef.current = null;
          setTypingState((current) => (current.typing ? { peerId, typing: false } : current));
        }, PEER_TYPING_TIMEOUT_MS);
      }
    },
    [clearPeerTimeout, peerId],
  );

  useFocusEffect(
    useCallback(() => {
      const topic = enabled ? chatTypingTopic(currentUserId, peerId) : null;
      if (!topic) return undefined;

      const session = openChatTypingSession({
        client: supabase,
        topic,
        currentUserId,
        peerId,
        onPeerTyping: setPeerTyping,
        onMessageSaveChanged: () => {
          onSaveChangedRef.current?.();
        },
      });
      senderRef.current = session.sender;

      return () => {
        // Tells the peer we stopped before leaving the topic.
        session.close();
        senderRef.current = null;
        setPeerTyping(false);
      };
    }, [currentUserId, enabled, peerId, setPeerTyping]),
  );

  useEffect(() => clearPeerTimeout, [clearPeerTimeout]);

  const onComposerInput = useCallback((text: string) => {
    senderRef.current?.input(text);
  }, []);
  const onComposerStop = useCallback(() => {
    senderRef.current?.stop();
  }, []);

  return {
    peerTyping: typingState.peerId === peerId && typingState.typing,
    onComposerInput,
    onComposerStop,
  };
}
