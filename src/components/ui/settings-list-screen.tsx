import { PropsWithChildren } from 'react';
import { ActivityIndicator, StyleSheet } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { FieldGroup, RNHostView } from '@expo/ui';
import { frame, refreshable, scrollEdgeEffectStyle } from '@expo/ui/swift-ui/modifiers';
import { useAppTheme } from '../../hooks/useAppTheme';
import { AppHost } from './app-host';
import { OfflineStatusBanner } from '../auth/OfflineStatusBanner';
import { useConnectionBanner } from '../../hooks/useConnectionBanner';
import { useTranslation } from 'react-i18next';

type SettingsListScreenProps = PropsWithChildren<{
  loading?: boolean;
  onRefresh?: () => Promise<void>;
}>;

export function SettingsListScreen({ children, loading, onRefresh }: SettingsListScreenProps) {
  const { colors, statusBarStyle } = useAppTheme();
  const connectionBannerVisible = useConnectionBanner() !== null;
  const { t } = useTranslation();

  if (loading) {
    return (
      <AppHost
        style={[styles.container, styles.centered, { backgroundColor: colors.background }]}>
        <StatusBar style={statusBarStyle} />
        <ActivityIndicator color={colors.label} accessibilityLabel={t('common.loading')} />
      </AppHost>
    );
  }

  return (
    <AppHost
      style={[styles.container, { backgroundColor: colors.background }]}
      useViewportSizeMeasurement>
      <StatusBar style={statusBarStyle} />
      <FieldGroup
        style={{ backgroundColor: colors.background }}
        modifiers={[
          frame({ maxWidth: Infinity, maxHeight: Infinity, alignment: 'topLeading' }),
          scrollEdgeEffectStyle('soft'),
          ...(onRefresh ? [refreshable(onRefresh)] : []),
        ]}>
        {connectionBannerVisible ? (
          <FieldGroup.Section>
            <FieldGroup.SectionHeader>
              <RNHostView matchContents>
                <OfflineStatusBanner style={styles.offlineBanner} />
              </RNHostView>
            </FieldGroup.SectionHeader>
          </FieldGroup.Section>
        ) : null}
        {children}
      </FieldGroup>
    </AppHost>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  centered: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  offlineBanner: {
    marginHorizontal: 0,
    marginVertical: 0,
  },
});
