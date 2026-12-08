import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '../../hooks/useAppTheme';
import { useFriendInviteConfirm } from '../../hooks/useFriendInviteConfirm';
import { ThemeColors } from '../../theme/colors';
import type { FriendInviteRelationStatus, FriendProfile } from '../../services/friendService';
import { friendInviteConfirmActions } from '../../lib/friendInviteConfirm';
import { AvatarCircle } from '../ui/avatar-circle';
import { AppIcon } from '../ui/app-icon';
import { ACTION_SHEET_AVATAR_SIZE, ActionSheetSurface } from '../ui/action-sheet-surface';
import { Button } from '../ui/button';
import { APP_ICON_SIZE } from '../../theme/app-icons';
import { radius } from '../../theme/radius';
import { spacing } from '../../theme/spacing';
import { typography } from '../../theme/typography';

export type FriendInviteConfirmContentProps = {
  profileId?: string;
  token?: string;
  username: string;
  avatarStoragePath: string | null;
  avatarEmoji: string | null;
  onDismiss: () => void;
  /** Profile the caller already previewed (scanner): skips a second preview request. */
  initialProfile?: FriendProfile | null;
  /** `sheet` inside a native bottom sheet (scanner), `screen` as a full page (deep link). */
  presentation?: 'sheet' | 'screen';
  channel?: 'qr' | 'share' | 'legacy';
  /** After a successful add/accept. Defaults to closing and going back (usually to Friends). */
  onCompleted?: () => void;
  /** Opens the chat with an existing friend. Defaults to closing, then pushing the chat. */
  onOpenChat?: (peerId: string) => void;
  /** The invite resolved to something final (redeemed, invalid, own): lets the caller clean up. */
  onSettled?: () => void;
};

type InviteChannel = NonNullable<FriendInviteConfirmContentProps['channel']>;

function defaultOpenChat(onDismiss: () => void, peerId: string) {
  onDismiss();
  router.push({ pathname: '/chat/[peerId]', params: { peerId } });
}

export function FriendInviteConfirmContent({
  profileId,
  token,
  username,
  avatarStoragePath,
  avatarEmoji,
  onDismiss,
  initialProfile = null,
  presentation = 'sheet',
  channel = 'qr',
  onCompleted,
  onOpenChat,
  onSettled,
}: FriendInviteConfirmContentProps) {
  const nativeBottomSheet = presentation === 'sheet';
  // The close button belongs to the sheet; the full page (invite link) is left with the back button.
  const onClose = nativeBottomSheet ? onDismiss : undefined;
  const {
    loading,
    error,
    friendProfile,
    avatarUrl,
    relationStatus,
    actionLoading,
    displayUsername,
    handleSend,
  } = useFriendInviteConfirm({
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
  });
  const { t } = useTranslation();

  if (loading) {
    return (
      <FriendInviteConfirmLoading
        channel={channel}
        nativeBottomSheet={nativeBottomSheet}
        onClose={onClose}
      />
    );
  }

  if (error) {
    return (
      <ActionSheetSurface
        title={t('profile.addFriend')}
        message={error}
        nativeBottomSheet={nativeBottomSheet}
        onClose={onClose}
        actions={nativeBottomSheet ? undefined : <Button variant="tertiary" fullWidth title={t('common.close')} onPress={onDismiss} />}
      />
    );
  }

  return (
    <ActionSheetSurface
      title={t('profile.addFriend')}
      onClose={onClose}
      closeDisabled={actionLoading}
      message={
        channel === 'qr'
          ? t('invite.confirmScannedApprovalMessage')
          : t('invite.confirmLinkApprovalMessage')
      }
      contentAlign="stretch"
      nativeBottomSheet={nativeBottomSheet}
      actions={
        <FriendInviteConfirmActions
          relationStatus={relationStatus}
          friendProfile={friendProfile}
          actionLoading={actionLoading}
          nativeBottomSheet={nativeBottomSheet}
          onSend={handleSend}
          onOpenChat={onOpenChat}
          onDismiss={onDismiss}
        />
      }>
      <FriendInviteConfirmIdentity
        avatarUrl={avatarUrl}
        friendProfile={friendProfile}
        displayUsername={displayUsername}
      />

      <FriendRelationStatus relationStatus={relationStatus} />
    </ActionSheetSurface>
  );
}

function FriendInviteConfirmLoading({
  channel,
  nativeBottomSheet,
  onClose,
}: {
  channel: InviteChannel;
  nativeBottomSheet: boolean;
  onClose: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const { colors } = useAppTheme();
  const styles = createSheetStyles(colors);
  return (
    <ActionSheetSurface
      title={t('profile.addFriend')}
      message={channel === 'qr' ? t('invite.confirmScannedMessage') : t('invite.confirmLinkMessage')}
      nativeBottomSheet={nativeBottomSheet}
      onClose={onClose}>
      <View style={styles.loaderContent}>
        <ActivityIndicator color={colors.textPrimary} />
        <Text style={[styles.loaderLabel, { color: colors.textSecondary }]}>
          {t('invite.confirmLoadingProfile')}
        </Text>
      </View>
    </ActionSheetSurface>
  );
}

function FriendInviteConfirmActions({
  relationStatus,
  friendProfile,
  actionLoading,
  nativeBottomSheet,
  onSend,
  onOpenChat,
  onDismiss,
}: {
  relationStatus: FriendInviteRelationStatus;
  friendProfile: FriendProfile | null;
  actionLoading: boolean;
  nativeBottomSheet: boolean;
  onSend: () => Promise<void>;
  onOpenChat: ((peerId: string) => void) | undefined;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const actions = friendInviteConfirmActions(relationStatus);
  return (
    <>
      {actions.showPrimary && (
        <Button
          size="large"
          fullWidth
          title={t(actions.primaryLabelKey)}
          loading={actionLoading}
          onPress={onSend}
        />
      )}
      {actions.showOpenChat && friendProfile ? (
        <Button
          size="large"
          fullWidth
          title={t('invite.confirmOpenChat')}
          onPress={() =>
            onOpenChat
              ? onOpenChat(friendProfile.id)
              : defaultOpenChat(onDismiss, friendProfile.id)
          }
        />
      ) : null}
      {nativeBottomSheet ? null : (
        <Button
          variant="tertiary"
          fullWidth
          title={t(actions.dismissLabelKey)}
          onPress={onDismiss}
          disabled={actionLoading}
        />
      )}
    </>
  );
}

function FriendInviteConfirmIdentity({
  avatarUrl,
  friendProfile,
  displayUsername,
}: {
  avatarUrl: string | null;
  friendProfile: FriendProfile | null;
  displayUsername: string;
}) {
  const { t } = useTranslation();
  const { colors } = useAppTheme();
  const styles = createSheetStyles(colors);
  const displayName = friendProfile?.display_name?.trim() || null;
  return (
    <>
      <View style={styles.avatarContainer}>
        <AvatarCircle
          size={ACTION_SHEET_AVATAR_SIZE}
          url={avatarUrl}
          storagePath={friendProfile?.avatar_storage_path}
          emoji={friendProfile?.avatar_emoji}
          fallbackInitial={displayName || displayUsername}
        />
      </View>

      {displayName ? (
        <Text style={[styles.handle, { color: colors.textPrimary }]} numberOfLines={1}>
          {displayName}
        </Text>
      ) : null}
      <Text
        style={[
          displayName ? styles.secondaryHandle : styles.handle,
          { color: displayName ? colors.textSecondary : colors.textPrimary },
        ]}
        numberOfLines={1}>
        @{displayUsername || t('invite.confirmUnknownUsername')}
      </Text>
    </>
  );
}

function FriendRelationStatus({ relationStatus }: { relationStatus: FriendInviteRelationStatus }) {
  const { t } = useTranslation();
  const { colors } = useAppTheme();
  const styles = createSheetStyles(colors);
  const statusLineKey = relationStatusCopyKey(relationStatus);
  const statusLine = statusLineKey ? t(statusLineKey) : null;
  return statusLine ? (
    <View style={styles.statusBlock}>
      {relationStatus === 'already_friends' ? (
        <AppIcon name="checkCircle" size={APP_ICON_SIZE.xl} color={colors.success} />
      ) : relationStatus === 'outgoing_pending' ? (
        <AppIcon name="clock" size={APP_ICON_SIZE.lg} color={colors.textMuted} />
      ) : (
        <AppIcon name="personAdd" size={APP_ICON_SIZE.lg} color={colors.accentText} />
      )}
      <Text
        style={[
          styles.statusLineText,
          { color: relationStatus === 'already_friends' ? colors.success : colors.textSecondary },
        ]}>
        {statusLine}
      </Text>
    </View>
  ) : null;
}

function relationStatusCopyKey(status: FriendInviteRelationStatus) {
  if (status === 'already_friends') return 'invite.relationAlreadyFriends' as const;
  if (status === 'outgoing_pending') return 'invite.relationOutgoingPending' as const;
  if (status === 'incoming_pending') return 'invite.relationIncomingPending' as const;
  return null;
}

const createSheetStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    loaderContent: {
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.md,
      minHeight: ACTION_SHEET_AVATAR_SIZE + spacing.sm,
      paddingVertical: spacing.xs,
    },
    loaderLabel: {
      ...typography.subheadline,
    },
    avatarContainer: {
      alignItems: 'center',
      marginVertical: spacing.xs,
    },
    secondaryHandle: {
      ...typography.subheadline,
      textAlign: 'center',
      marginTop: -6,
    },
    handle: {
      ...typography.headline,
      textAlign: 'center',
      letterSpacing: -0.2,
    },
    statusBlock: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.md,
      paddingHorizontal: spacing.lg,
      marginVertical: spacing.xxs,
      borderRadius: radius.button,
      borderCurve: 'continuous',
      backgroundColor: colors.secondarySystemFill,
    },
    statusLineText: {
      ...typography.subheadline,
      fontWeight: '500',
      textAlign: 'center',
      paddingHorizontal: spacing.sm,
    },
  });
