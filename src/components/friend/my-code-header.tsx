import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '../../hooks/useAppTheme';
import type { CurrentUserProfileRow } from '../../services/profileService';
import { typography } from '../../theme/typography';
import { MyProfileQrCard } from './my-profile-qr-card';

type MyCodeQrState = {
  payload: string | null;
  loading: boolean;
  error: string | null;
};

type MyCodeHeaderProps = {
  canUseNetworkSession: boolean;
  qrPayload: MyCodeQrState;
  qrSize: number;
  profileRow: CurrentUserProfileRow | null;
  avatarUrl: string | null;
  fallbackInitial: string;
  codeVisible: boolean;
  minutesLeft: number | null;
};

/** The "My code" section header: description, the QR (or its loader), who it belongs to, validity. */
export function MyCodeHeader({
  canUseNetworkSession,
  qrPayload,
  qrSize,
  profileRow,
  avatarUrl,
  fallbackInitial,
  codeVisible,
  minutesLeft,
}: MyCodeHeaderProps) {
  const { t } = useTranslation();
  const { colors } = useAppTheme();
  return (
    <View style={styles.header}>
      <Text style={[styles.description, { color: colors.secondaryLabel }]}>
        {t('profile.qrDescription')}
      </Text>
      <View style={styles.qrSlot}>
        <MyCodeQrSlot
          canUseNetworkSession={canUseNetworkSession}
          qrPayload={qrPayload}
          qrSize={qrSize}
          profileRow={profileRow}
          avatarUrl={avatarUrl}
          fallbackInitial={fallbackInitial}
        />
      </View>
      <MyCodeIdentity profileRow={profileRow} />
      {codeVisible && minutesLeft !== null ? <MyCodeValidity minutesLeft={minutesLeft} /> : null}
    </View>
  );
}

function MyCodeQrSlot({
  canUseNetworkSession,
  qrPayload,
  qrSize,
  profileRow,
  avatarUrl,
  fallbackInitial,
}: Pick<
  MyCodeHeaderProps,
  'canUseNetworkSession' | 'qrPayload' | 'qrSize' | 'profileRow' | 'avatarUrl' | 'fallbackInitial'
>) {
  const { t } = useTranslation();
  const { colors } = useAppTheme();
  // Background token refreshes keep the current code on screen.
  if (canUseNetworkSession && qrPayload.loading && !qrPayload.payload) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator color={colors.label} />
        <Text style={[styles.loadingText, { color: colors.secondaryLabel }]}>
          {t('profile.qrGenerating')}
        </Text>
      </View>
    );
  }
  return (
    <MyProfileQrCard
      payload={qrPayload.payload}
      colors={colors}
      error={canUseNetworkSession ? qrPayload.error : t('root.offlineActionUnavailable')}
      size={qrSize}
      centerOverlayRatio={0.28}
      avatarUrl={avatarUrl}
      avatarStoragePath={profileRow?.avatar_storage_path ?? null}
      avatarEmoji={profileRow?.avatar_emoji}
      fallbackInitial={fallbackInitial}
    />
  );
}

function MyCodeIdentity({ profileRow }: { profileRow: CurrentUserProfileRow | null }) {
  const { colors } = useAppTheme();
  const displayName = profileRow?.display_name?.trim() || null;
  const username = profileRow?.username ?? null;
  if (!username) return null;
  return (
    <View style={styles.identity}>
      <Text numberOfLines={1} style={[styles.identityName, { color: colors.label }]}>
        {displayName ?? `@${username}`}
      </Text>
      {displayName ? (
        <Text numberOfLines={1} style={[styles.identityUsername, { color: colors.secondaryLabel }]}>
          @{username}
        </Text>
      ) : null}
    </View>
  );
}

function MyCodeValidity({ minutesLeft }: { minutesLeft: number }) {
  const { t } = useTranslation();
  const { colors } = useAppTheme();
  return (
    <Text style={[styles.validity, { color: colors.secondaryLabel }]}>
      {minutesLeft > 0 ? t('profile.qrValidFor', { count: minutesLeft }) : t('profile.qrRefreshing')}
    </Text>
  );
}

const styles = StyleSheet.create({
  header: {
    width: '100%',
    alignItems: 'center',
    paddingTop: 8,
    paddingBottom: 14,
  },
  description: {
    ...typography.subheadline,
    maxWidth: 340,
    textAlign: 'center',
    marginBottom: 20,
  },
  qrSlot: {
    minHeight: 276,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loading: {
    minHeight: 260,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingText: {
    ...typography.footnote,
    marginTop: 12,
  },
  identity: {
    marginTop: 14,
    alignItems: 'center',
    gap: 2,
    maxWidth: 320,
  },
  identityName: {
    ...typography.headline,
  },
  identityUsername: {
    ...typography.callout,
  },
  validity: {
    ...typography.footnote,
    marginTop: 8,
    fontVariant: ['tabular-nums'],
  },
});
