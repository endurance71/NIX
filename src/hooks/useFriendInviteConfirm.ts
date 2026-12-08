import { useEffect, useReducer, useRef } from 'react';
import { router } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  FriendInviteRelationStatus,
  FriendProfile,
  friendErrorTelemetryCode,
  getFriendInviteRelationStatus,
  previewFriendInviteToken,
  previewProfileQr,
  redeemFriendInviteToken,
  sendFriendRequestByProfileQr,
} from '../services/friendService';
import { createSignedAvatarUrl } from '../services/avatarService';
import { fetchNixPublicProfiles } from '../services/nixService';
import { trackEvent } from '../lib/telemetry';
import i18n from '../lib/i18n';
import { notifyDomainError, notifyError, notifyInfo, notifySuccess, notifyShow } from '../lib/appNotify';
import { notify as hapticNotify } from '../lib/haptics';
import { runWithFinally } from '../lib/runWithFinally';
import { queryKeys } from '../lib/queryKeys';
import {
  friendInvitePreviewErrorKey,
  friendInviteResultFeedback,
  isFriendInviteSendSettled,
} from '../lib/friendInviteConfirm';

type FriendInviteConfirmState = {
  loading: boolean;
  error: string | null;
  friendProfile: FriendProfile | null;
  avatarUrl: string | null;
  relationStatus: FriendInviteRelationStatus;
  actionLoading: boolean;
};

type FriendInviteConfirmAction =
  | { type: 'loading' }
  | {
      type: 'loaded';
      friendProfile: FriendProfile;
      avatarUrl: string | null;
      relationStatus: FriendInviteRelationStatus;
    }
  | { type: 'error'; error: string }
  | { type: 'actionLoading'; actionLoading: boolean };

const initialFriendInviteConfirmState: FriendInviteConfirmState = {
  loading: true,
  error: null,
  friendProfile: null,
  avatarUrl: null,
  relationStatus: 'none',
  actionLoading: false,
};

function friendInviteConfirmReducer(
  state: FriendInviteConfirmState,
  action: FriendInviteConfirmAction
): FriendInviteConfirmState {
  switch (action.type) {
    case 'loading':
      return { ...state, loading: true, error: null };
    case 'loaded':
      return {
        ...state,
        loading: false,
        error: null,
        friendProfile: action.friendProfile,
        avatarUrl: action.avatarUrl,
        relationStatus: action.relationStatus,
      };
    case 'error':
      return { ...state, loading: false, error: action.error };
    case 'actionLoading':
      return { ...state, actionLoading: action.actionLoading };
    default:
      return state;
  }
}

type UseFriendInviteConfirmOptions = {
  profileId?: string;
  token?: string;
  username: string;
  avatarStoragePath: string | null;
  avatarEmoji: string | null;
  onDismiss: () => void;
  /** Profile the caller already previewed (scanner): skips a second preview request. */
  initialProfile: FriendProfile | null;
  channel: 'qr' | 'share' | 'legacy';
  /** After a successful add/accept. Defaults to closing and going back (usually to Friends). */
  onCompleted?: () => void;
  /** The invite resolved to something final (redeemed, invalid, own): lets the caller clean up. */
  onSettled?: () => void;
};

function defaultCompleted(onDismiss: () => void) {
  onDismiss();
  // Back to wherever the scanner was opened from (usually Friends), not the Profile root.
  if (router.canGoBack()) router.back();
  else router.replace('/(tabs)/profile/friends');
}

/** Display name for public profiles whose preview RPC returns only the username (tokens). */
async function withDisplayName(profile: FriendProfile): Promise<FriendProfile> {
  if (profile.display_name) return profile;
  try {
    const profiles = await fetchNixPublicProfiles([profile.id]);
    return { ...profile, display_name: profiles.get(profile.id)?.display_name ?? null };
  } catch {
    return profile;
  }
}

/** The previewed profile, or the error the confirmation shows instead (`null` profile). */
async function resolvePreviewProfile({
  initialProfile,
  token,
  profileId,
}: Pick<UseFriendInviteConfirmOptions, 'initialProfile' | 'token' | 'profileId'>): Promise<
  { profile: FriendProfile; errorKey: null } | { profile: null; errorKey: ReturnType<typeof friendInvitePreviewErrorKey> }
> {
  if (initialProfile) return { profile: initialProfile, errorKey: null };
  const preview = token
    ? await previewFriendInviteToken(token)
    : await previewProfileQr(profileId ?? '');
  const errorKey = friendInvitePreviewErrorKey(preview);
  if (errorKey || !preview.profile) return { profile: null, errorKey };
  return { profile: preview.profile, errorKey: null };
}

async function loadFriendInviteProfile(
  previewProfile: FriendProfile,
  avatarStoragePath: string | null,
  avatarEmoji: string | null,
) {
  const baseProfile: FriendProfile = {
    ...previewProfile,
    avatar_storage_path: previewProfile.avatar_storage_path ?? avatarStoragePath,
    avatar_emoji: previewProfile.avatar_emoji ?? avatarEmoji,
  };
  const avatarPath = baseProfile.avatar_storage_path;

  const [friendProfile, avatarUrl, relationStatus] = await Promise.all([
    withDisplayName(baseProfile),
    avatarPath
      ? createSignedAvatarUrl(avatarPath).catch((err: unknown) => {
          console.warn('Failed to load friend avatar signed URL', err);
          return null;
        })
      : Promise.resolve(null),
    getFriendInviteRelationStatus(baseProfile.id).catch(
      (): FriendInviteRelationStatus => 'none',
    ),
  ]);
  return { friendProfile, avatarUrl, relationStatus };
}

function mapConfirmationMessage(result: string, username?: string) {
  const name = username ?? i18n.t('notify.unknownUsername');
  if (result === 'request_sent') return i18n.t('notify.qrInviteSent', { username: name });
  if (result === 'already_requested') return i18n.t('notify.qrInviteAlreadySent');
  if (result === 'already_friends') return username
    ? i18n.t('notify.qrAlreadyFriendsWith', { username }) : i18n.t('notify.qrAlreadyFriends');
  if (result === 'accepted_reverse_request') return i18n.t('notify.qrInviteAccepted', { username: name });
  if (result === 'own_profile' || result === 'own_invite') return i18n.t('notify.cannotAddSelf');
  if (result === 'invalid_or_expired') return i18n.t('notify.expiredQrBody');
  return i18n.t('notify.inviteSendFailed');
}

function confirmationTitle(result: string) {
  if (result === 'request_sent') return i18n.t('notify.inviteSentTitle');
  if (result === 'already_requested') return i18n.t('notify.inviteAlreadySentTitle');
  if (result === 'already_friends') return i18n.t('notify.alreadyFriendsTitle');
  if (result === 'accepted_reverse_request') return i18n.t('notify.inviteAcceptedTitle');
  if (result === 'own_profile' || result === 'own_invite') return i18n.t('notify.ownQr');
  if (result === 'invalid_profile') return i18n.t('notify.profileNotFound');
  return i18n.t('notify.invalidQr');
}

function announceFriendInviteResult(resultCode: string, username: string | undefined) {
  const message = mapConfirmationMessage(resultCode, username);
  const title = confirmationTitle(resultCode);
  const feedback = friendInviteResultFeedback(resultCode);
  if (feedback === 'success') {
    hapticNotify('success');
    notifySuccess(title, { message });
  } else if (feedback === 'info') {
    notifyInfo(title, { message });
  } else if (feedback === 'error') {
    hapticNotify('error');
    notifyError(title, { message });
  } else {
    notifyShow({ title, message });
  }
}

/** Loads the invited profile and its relation, and sends or accepts the friend request. */
export function useFriendInviteConfirm({
  profileId,
  token,
  username,
  avatarStoragePath,
  avatarEmoji,
  onDismiss,
  initialProfile,
  channel,
  onCompleted,
  onSettled,
}: UseFriendInviteConfirmOptions) {
  const onSettledRef = useRef(onSettled);
  useEffect(() => {
    onSettledRef.current = onSettled;
  });
  const queryClient = useQueryClient();

  const [confirmState, dispatchConfirmState] = useReducer(
    friendInviteConfirmReducer,
    initialFriendInviteConfirmState,
  );
  const { friendProfile, relationStatus } = confirmState;

  useEffect(() => {
    const loadProfileData = async () => {
      await runWithFinally(
        async () => {
          try {
            dispatchConfirmState({ type: 'loading' });

            const preview = await resolvePreviewProfile({ initialProfile, token, profileId });
            if (!preview.profile) {
              dispatchConfirmState({
                type: 'error',
                error: i18n.t(preview.errorKey ?? 'invite.confirmProfileUnavailable'),
              });
              onSettledRef.current?.();
              return;
            }

            const loaded = await loadFriendInviteProfile(preview.profile, avatarStoragePath, avatarEmoji);
            dispatchConfirmState({ type: 'loaded', ...loaded });
          } catch (err: unknown) {
            console.warn('Failed to load friend invite profile', err);
            dispatchConfirmState({
              type: 'error',
              error: i18n.t('invite.confirmLoadFailed'),
            });
          }
        },
        () => {},
      );
    };

    const loadProfileDataId = setTimeout(() => {
      void loadProfileData();
    }, 0);

    return () => {
      clearTimeout(loadProfileDataId);
    };
  }, [profileId, token, avatarStoragePath, avatarEmoji, initialProfile]);

  const displayUsername = friendProfile?.username ?? username;

  const handleSend = async () => {
    if (!profileId && !token) {
      notifyError(i18n.t('notify.missingQrData'), { message: i18n.t('notify.qrReadFailed') });
      return;
    }

    if (isFriendInviteSendSettled(relationStatus)) {
      return;
    }

    dispatchConfirmState({ type: 'actionLoading', actionLoading: true });
    await runWithFinally(
      async () => {
        const result = token
          ? await redeemFriendInviteToken(token)
          : await sendFriendRequestByProfileQr(profileId ?? '');
        const resultCode = result.result;
        const resultProfile = 'inviterProfile' in result ? result.inviterProfile : result.profile;
        trackEvent('friend_invite_redeem', {
          channel,
          status: 'success',
          result: resultCode,
        });
        onSettled?.();
        void queryClient.invalidateQueries({ queryKey: queryKeys.acceptedFriends });
        void queryClient.invalidateQueries({ queryKey: queryKeys.incomingFriendRequests });
        void queryClient.invalidateQueries({ queryKey: queryKeys.outgoingFriendRequests });
        announceFriendInviteResult(resultCode, resultProfile?.username ?? displayUsername);
        if (onCompleted) onCompleted();
        else defaultCompleted(onDismiss);
      },
      () => dispatchConfirmState({ type: 'actionLoading', actionLoading: false }),
    ).catch((err: unknown) => {
      trackEvent('friend_invite_redeem', {
        channel,
        status: 'fail',
        errorCode: friendErrorTelemetryCode(err),
      });
      hapticNotify('error');
      notifyDomainError(err, i18n.t('notify.inviteSendFailed'));
    });
  };

  return { ...confirmState, displayUsername, handleSend };
}
