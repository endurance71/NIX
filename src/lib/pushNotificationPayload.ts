import { replyWithNixHref } from './viewerReactions';

export const PUSH_NOTIFICATION_TYPES = [
  'new_nix',
  'friend_request',
  'friend_accepted',
  'new_text_message',
  'message_reaction',
  'capture_attempt',
  'streak_at_risk',
] as const;

export type PushNotificationType = (typeof PUSH_NOTIFICATION_TYPES)[number];

export type PushNotificationData = {
  version: 1;
  type: PushNotificationType;
  entityId: string;
  actorId: string;
};

const TYPE_SET = new Set<string>(PUSH_NOTIFICATION_TYPES);

export function parsePushNotificationData(
  value: Record<string, unknown> | null | undefined
): PushNotificationData | null {
  if (!value || value.version !== 1 || typeof value.type !== 'string') return null;
  if (!TYPE_SET.has(value.type)) return null;
  if (typeof value.entityId !== 'string' || value.entityId.length === 0) return null;
  if (typeof value.actorId !== 'string' || value.actorId.length === 0) return null;

  return {
    version: 1,
    type: value.type as PushNotificationType,
    entityId: value.entityId,
    actorId: value.actorId,
  };
}

export type PushRouteTarget =
  | '/(tabs)/inbox'
  | '/(tabs)/profile/friends'
  | { pathname: '/chat/[peerId]'; params: { peerId: string } }
  | ReturnType<typeof replyWithNixHref>;

export function routeForPushNotification(
  data: PushNotificationData
): PushRouteTarget {
  if (data.type === 'streak_at_risk') {
    // Keep the streak: the camera with the friend already chosen as the recipient.
    return replyWithNixHref(data.actorId);
  }
  if (data.type === 'new_text_message' || data.type === 'message_reaction' || data.type === 'capture_attempt') {
    return { pathname: '/chat/[peerId]', params: { peerId: data.actorId } };
  }
  if (data.type === 'friend_accepted') {
    return '/(tabs)/profile/friends';
  }
  return '/(tabs)/inbox';
}

/**
 * The camera lives in the `(tabs)` route itself: `dismissTo` pops any modal or chat back to it,
 * while `navigate` from the root stack would push a second `(tabs)` (see `replyWithNixHref`).
 */
export function pushNavigationMethod(data: PushNotificationData): 'navigate' | 'dismissTo' {
  return data.type === 'streak_at_risk' ? 'dismissTo' : 'navigate';
}

/** Pushes about the conversation the user is looking at; `new_nix` arrives in that chat too (NOTIF-11). */
const ACTIVE_CHAT_TYPES = new Set<PushNotificationType>([
  'new_nix',
  'new_text_message',
  'message_reaction',
  'capture_attempt',
]);

/** Foreground banner/sound/badge suppression while the sender's chat is the active screen. */
export function shouldSuppressForegroundPush(
  data: PushNotificationData | null,
  activeChatPeerId: string | null
): boolean {
  return Boolean(data && activeChatPeerId && ACTIVE_CHAT_TYPES.has(data.type) && data.actorId === activeChatPeerId);
}
