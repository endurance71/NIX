/** The peer as the chat header shows it: name, avatar fallback and the username for confirmations. */
export type ChatHeaderPeer = {
  username?: string | null;
  display_name?: string | null;
  avatar_emoji?: string | null;
};

export type ChatHeaderIdentity = {
  /** Display name, else `@username`, else the generic chat title. */
  title: string;
  /** First letter for the avatar placeholder. */
  fallbackInitial: string;
  /** Bare username for „Usunąć rozmowę z …?”, or null for the generic wording. */
  confirmUsername: string | null;
  avatarEmoji: string | null;
};

export function chatHeaderIdentity(
  peer: ChatHeaderPeer | null | undefined,
  fallbackTitle: string,
): ChatHeaderIdentity {
  const displayName = peer?.display_name?.trim() || null;
  const username = peer?.username ? `@${peer.username}` : null;
  return {
    title: displayName || username || fallbackTitle,
    fallbackInitial: (displayName || peer?.username || '?').charAt(0),
    confirmUsername: peer?.username ?? null,
    avatarEmoji: peer?.avatar_emoji ?? null,
  };
}

/** One VoiceOver label for the header: the parts that are present, comma-separated. */
export function chatHeaderAccessibilityLabel(parts: readonly (string | null | undefined)[]): string {
  return parts.filter(Boolean).join(', ');
}
