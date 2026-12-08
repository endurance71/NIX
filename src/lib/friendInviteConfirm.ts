import type { FriendInviteRelationStatus } from '../services/friendService';

/**
 * Why a previewed invite cannot be confirmed (i18n key), or `null` when it can. An unavailable
 * profile wins over "own profile": without a profile there is nothing to show either way.
 */
export function friendInvitePreviewErrorKey(preview: { status: string; profile: unknown }) {
  if (
    preview.status === 'invalid_profile' ||
    preview.status === 'invalid_or_expired' ||
    !preview.profile
  ) {
    return 'invite.confirmProfileUnavailable' as const;
  }
  if (preview.status === 'own_profile' || preview.status === 'own_invite') {
    return 'invite.confirmOwnProfile' as const;
  }
  return null;
}

/** Already friends or already asked: there is nothing to send, only to close. */
export function isFriendInviteSendSettled(relationStatus: FriendInviteRelationStatus): boolean {
  return relationStatus === 'already_friends' || relationStatus === 'outgoing_pending';
}

/** Which buttons the confirmation shows for the current relation. */
export function friendInviteConfirmActions(relationStatus: FriendInviteRelationStatus) {
  return {
    showPrimary: relationStatus === 'none' || relationStatus === 'incoming_pending',
    primaryLabelKey:
      relationStatus === 'incoming_pending'
        ? ('invite.confirmAcceptInvite' as const)
        : ('profile.addFriend' as const),
    showOpenChat: relationStatus === 'already_friends',
    dismissLabelKey: isFriendInviteSendSettled(relationStatus)
      ? ('common.close' as const)
      : ('common.cancel' as const),
  };
}

type FriendInviteResultFeedback = 'success' | 'info' | 'error' | 'neutral';

/** How a redeem/send result is announced (toast style plus haptic for success and error). */
export function friendInviteResultFeedback(resultCode: string): FriendInviteResultFeedback {
  switch (resultCode) {
    case 'request_sent':
    case 'already_friends':
    case 'accepted_reverse_request':
      return 'success';
    case 'already_requested':
      return 'info';
    case 'own_profile':
    case 'invalid_profile':
    case 'invalid_or_expired':
    case 'own_invite':
      return 'error';
    default:
      return 'neutral';
  }
}
