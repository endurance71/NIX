import {
  REDIRECT_SPLASH_TIMEOUT_MS,
  resolveBootstrapFailure,
  resolveBootstrapRedirect,
  shouldReleaseSplash,
} from '../lib/bootstrapPresentation';
import { Stack, router, useNavigationContainerRef, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import * as SplashScreen from 'expo-splash-screen';
import { AuthProvider, useAuth } from '../hooks/useAuth';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { getCurrentUserProfile } from '../services/profileService';
import { DeepLinkHandler } from '../lib/deepLink';
import { useAppTheme } from '../hooks/useAppTheme';
import { AppThemeProvider, useAccentPreferenceReady } from '../theme/theme-context';
import { APP_FONT_FAMILY, typography } from '../theme/typography';
import { AppIcon } from '../components/ui/app-icon';
import { Button } from '../components/ui/button';
import { radius } from '../theme/radius';
import { spacing } from '../theme/spacing';
import { createAppQueryClient } from '../lib/queryClient';
import { bindReactQueryAppLifecycle } from '../lib/reactQueryNetwork';
import { bindSupabaseAuthLifecycle } from '../lib/supabase';
import { AppNotificationsProvider } from '../context/AppNotificationsProvider';
import { VideoDraftProvider } from '../context/VideoDraftContext';
import { PhotoDraftProvider } from '../context/PhotoDraftContext';
import { initMonitoring } from '../lib/monitoring';
import { configureMediaCache } from '../lib/mediaCache';
import { configureForPlayback } from '../lib/audioSession';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useTranslation } from 'react-i18next';
import { AppRealtimeSync } from '../components/sync/AppRealtimeSync';
import { queryKeys } from '../lib/queryKeys';
import { resolveBootstrapState, type BootstrapResolution } from '../lib/profileGate';
import { hasCurrentAgeAttestation } from '../services/safetyService';
import { AGE_POLICY_VERSION } from '../lib/ageGate';
import {
  clearProfileBootstrapSnapshot,
  readProfileBootstrapSnapshot,
  writeProfileBootstrapSnapshot,
} from '../lib/profileBootstrapSnapshot';
import { PushNotificationsProvider } from '../context/PushNotificationsProvider';
import { UploadQueueProvider } from '../context/UploadQueueProvider';
import { getPendingFriendInviteToken, subscribePendingFriendInvite } from '../lib/pendingFriendInvite';
import { TextOutboxSync } from '../components/sync/TextOutboxSync';
import { AppInstallationSync } from '../components/sync/AppInstallationSync';
import { iosRoadmapFeatures } from '../config/iosRoadmapFeatures';
import { trackEvent } from '../lib/telemetry';
import { OfflineCacheProvider, useOfflineCache } from '../context/OfflineCacheProvider';
import type { Session } from '@supabase/supabase-js';
import type { TFunction } from 'i18next';
import { SOFT_SCROLL_EDGE_EFFECTS } from '../theme/scrollEdge';
import {
  isSignedInThisRun,
  isWelcomePending,
  noteAuthState,
  resetWelcome,
  shouldOpenWelcome,
} from '../lib/welcomePresentation';

SplashScreen.preventAutoHideAsync().catch(() => {
  // Catch and ignore in environments where splash screen autohide prevention is unavailable.
});
// Fade from the indigo launch tile into the app instead of cutting.
SplashScreen.setOptions({ duration: 250, fade: true });

/**
 * A deep link straight into a stacked screen (viewer, chat, friend invite) keeps the tabs under it,
 * so back lands there. Expo Router 58 removed `initialRouteName`; where a signed-out or onboarding
 * user belongs is decided by `resolveBootstrapRedirect`, not by the stack.
 */
export const unstable_settings = { anchor: '(tabs)' };

// Initialize monitoring at module load (runs once).
initMonitoring();

function RootLayout() {
  const [queryClient] = useState(() => createAppQueryClient());

  useEffect(() => bindReactQueryAppLifecycle(), []);
  useEffect(() => bindSupabaseAuthLifecycle(), []);
  useEffect(() => configureMediaCache(), []);
  useEffect(() => {
    void configureForPlayback().catch((error) => {
      console.warn('Audio session bootstrap failed', error);
    });
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <AppThemeProvider>
              <AppNotificationsProvider>
                <OfflineCacheProvider>
                  <VideoDraftProvider>
                    <PhotoDraftProvider>
                      <UploadQueueProvider>
                        <DeepLinkHandler />
                        <RootNavigator />
                      </UploadQueueProvider>
                    </PhotoDraftProvider>
                  </VideoDraftProvider>
                </OfflineCacheProvider>
              </AppNotificationsProvider>
            </AppThemeProvider>
          </AuthProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

export default RootLayout;

type AppColors = ReturnType<typeof useAppTheme>['colors'];
type AppStatusBarStyle = ReturnType<typeof useAppTheme>['statusBarStyle'];

/** Continues the launch screen (same tile colour as the splash) while bootstrap finishes. */
function BootstrapLoadingScreen({ backgroundColor }: { backgroundColor: string }) {
  return (
    <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor }}>
      <StatusBar style="light" hidden={false} />
    </View>
  );
}

function BootstrapMessageScreen({
  colors,
  statusBarStyle,
  title,
  hint,
  retryLabel,
  onRetry,
  secondaryLabel,
  onSecondary,
}: {
  colors: AppColors;
  statusBarStyle: AppStatusBarStyle;
  title: string;
  hint: string;
  retryLabel: string;
  onRetry: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
}) {
  return (
    <View style={[bootstrapMessageStyles.container, { backgroundColor: colors.background }]}>
      <StatusBar style={statusBarStyle} hidden={false} />
      <Text selectable style={[bootstrapMessageStyles.title, { color: colors.label }]}>
        {title}
      </Text>
      <Text selectable style={[bootstrapMessageStyles.hint, { color: colors.textMuted }]}>
        {hint}
      </Text>
      <Button
        title={retryLabel}
        onPress={onRetry}
        size="large"
        fullWidth
        style={bootstrapMessageStyles.retry}
      />
      {secondaryLabel && onSecondary ? (
        <Button
          title={secondaryLabel}
          onPress={onSecondary}
          variant="tertiary"
          fullWidth
          style={bootstrapMessageStyles.secondary}
        />
      ) : null}
    </View>
  );
}

type BootstrapMessage = {
  title: string;
  hint: string;
  retryLabel: string;
  onRetry: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
};

/**
 * Same message as `BootstrapMessageScreen`, shown over a Stack that is already mounted. Replacing
 * the Stack would drop the whole navigation history (open chat, composer draft, camera).
 */
function BootstrapMessageBanner({
  colors,
  title,
  hint,
  retryLabel,
  onRetry,
  secondaryLabel,
  onSecondary,
}: BootstrapMessage & { colors: AppColors }) {
  const insets = useSafeAreaInsets();
  return (
    <View
      accessibilityRole="alert"
      style={[
        bannerStyles.container,
        {
          top: insets.top + 8,
          backgroundColor: colors.secondarySystemBackground,
          borderColor: colors.separator,
        },
      ]}
    >
      <View style={bannerStyles.header}>
        <AppIcon name="warning" size={16} color={colors.accentText} />
        <Text maxFontSizeMultiplier={1.4} style={[bannerStyles.title, { color: colors.label }]}>
          {title}
        </Text>
      </View>
      <Text maxFontSizeMultiplier={1.4} style={[bannerStyles.hint, { color: colors.textMuted }]}>
        {hint}
      </Text>
      <View style={bannerStyles.actions}>
        {secondaryLabel && onSecondary ? (
          <Pressable accessibilityRole="button" hitSlop={8} onPress={onSecondary}>
            <Text maxFontSizeMultiplier={1.4} style={[bannerStyles.action, { color: colors.textMuted }]}>
              {secondaryLabel}
            </Text>
          </Pressable>
        ) : null}
        <Pressable accessibilityRole="button" hitSlop={8} onPress={onRetry}>
          <Text maxFontSizeMultiplier={1.4} style={[bannerStyles.action, { color: colors.accentText }]}>
            {retryLabel}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const bootstrapMessageStyles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: spacing.xxxl,
  },
  title: {
    ...typography.title2,
    textAlign: 'center',
  },
  hint: {
    ...typography.subheadline,
    marginTop: spacing.md,
    textAlign: 'center',
  },
  retry: {
    marginTop: spacing.xxl,
  },
  secondary: {
    marginTop: spacing.sm,
  },
});

const bannerStyles = StyleSheet.create({
  container: {
    position: 'absolute',
    left: spacing.lg,
    right: spacing.lg,
    gap: spacing.xs,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radius.lg,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  title: {
    ...typography.headline,
    flex: 1,
  },
  hint: {
    ...typography.footnote,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.xl,
    marginTop: spacing.xxs,
  },
  action: {
    ...typography.callout,
    fontWeight: '600',
  },
});

function AppStack({
  session,
  canUseNetworkSession,
  needsOnboarding,
  canPromptPush,
  animateRootSwitch,
  onRootGroupShown,
  colors,
  statusBarStyle,
  t,
}: {
  session: Session | null;
  canUseNetworkSession: boolean;
  needsOnboarding: boolean;
  canPromptPush: boolean;
  animateRootSwitch: boolean;
  onRootGroupShown: (group: string) => void;
  colors: AppColors;
  statusBarStyle: AppStatusBarStyle;
  t: TFunction;
}) {
  const rootGroupProps = (group: string) => ({
    options: { animation: animateRootSwitch ? 'default' : 'none' } as const,
    listeners: {
      transitionEnd: (event: { data: { closing: boolean } }) => {
        if (!event.data.closing) onRootGroupShown(group);
      },
    },
  });
  const content = (
    <>
      <StatusBar style={statusBarStyle} hidden={false} />
      {session && canUseNetworkSession ? <AppRealtimeSync userId={session.user.id} /> : null}
      {session && canUseNetworkSession ? <TextOutboxSync userId={session.user.id} /> : null}
      {session && canUseNetworkSession && iosRoadmapFeatures.accountData ? <AppInstallationSync /> : null}
      <Stack
        screenOptions={{
          headerShown: false,
          headerBackButtonDisplayMode: 'minimal',
          headerTintColor: colors.accentText,
          headerTitleStyle: { fontFamily: APP_FONT_FAMILY, fontWeight: '700', color: colors.label },
          headerLargeTitleStyle: { fontFamily: APP_FONT_FAMILY, fontWeight: '700', color: colors.label },
          headerStyle: { backgroundColor: colors.background },
          contentStyle: { backgroundColor: colors.background },
          scrollEdgeEffects: SOFT_SCROLL_EDGE_EFFECTS,
          // iOS 26 pops a screen with a swipe from anywhere unless told otherwise; that swipe
          // is taken in NiX (reply by swiping a bubble, filters in the preview), so the back
          // gesture stays on the left edge, as before iOS 26.
          fullScreenGestureEnabled: false,
        }}
      >
        <Stack.Screen name="(tabs)" {...rootGroupProps('(tabs)')} />
        <Stack.Screen name="(auth)" {...rootGroupProps('(auth)')} />
        <Stack.Screen name="preview" options={{ presentation: 'card', headerShown: false, contentStyle: { backgroundColor: colors.cinemaBackground } }} />
        {/*
          Full-screen media over the current screen: fades in/out, and the viewer draws its own
          cinema backdrop so swipe-down to dismiss can reveal the screen underneath.
        */}
        <Stack.Screen
          name="viewer"
          options={{
            headerShown: false,
            presentation: 'transparentModal',
            animation: 'fade',
            contentStyle: { backgroundColor: 'transparent' },
          }}
        />
        {/* The welcome tour: first launch, or every launch with the owner's test switch. */}
        <Stack.Screen
          name="welcome"
          options={{
            presentation: 'fullScreenModal',
            headerShown: false,
            gestureEnabled: false,
            contentStyle: { backgroundColor: colors.cinemaBackground },
          }}
        />
        {/* Profile → Memories: one of the user's own sent NiXes, full screen (no view acks). */}
        <Stack.Screen
          name="memory-viewer"
          options={{
            // Pushed, not presented: the zoom from the Memories cell (Link.AppleZoom) is set up
            // after the screen mounts, which a modal presentation has already outrun.
            headerShown: true,
            headerTransparent: true,
            headerShadowVisible: false,
            headerBackButtonDisplayMode: 'minimal',
            contentStyle: { backgroundColor: colors.cinemaBackground },
          }}
        />
        <Stack.Screen
          name="friend-my-code"
          options={{
            presentation: 'card',
            headerShown: true,
            title: t('profile.myQrCode'),
            headerBackButtonDisplayMode: 'minimal',
            headerTransparent: true,
            headerShadowVisible: false,
            headerStyle: { backgroundColor: 'transparent' },
            headerTintColor: colors.accentText,
            headerTitleStyle: { fontFamily: APP_FONT_FAMILY, fontWeight: '700', color: colors.label },
            contentStyle: { backgroundColor: colors.background },
          }}
        />
        <Stack.Screen
          name="friend-scan-qr"
          options={{
            presentation: 'card',
            headerShown: true,
            title: t('root.qrScan'),
            headerBackButtonDisplayMode: 'minimal',
            headerTransparent: true,
            headerShadowVisible: false,
            headerStyle: { backgroundColor: 'transparent' },
            headerTintColor: colors.cameraControlTint,
            headerTitleStyle: { fontFamily: APP_FONT_FAMILY, fontWeight: '700', color: colors.cameraControlTint },
          }}
        />
        <Stack.Screen name="friend-invite" options={{ presentation: 'card', headerShown: true, title: t('root.invite') }} />
        <Stack.Screen
          name="chat/[peerId]"
          options={{
            presentation: 'card',
            headerShown: true,
            headerBackButtonDisplayMode: 'minimal',
            headerTransparent: true,
            headerShadowVisible: false,
            headerStyle: { backgroundColor: 'transparent' },
            headerBackground: () => null,
            headerTintColor: colors.accentText,
            contentStyle: { backgroundColor: colors.systemBackground },
          }}
        />
        <Stack.Screen
          name="friend/[id]"
          options={{
            presentation: 'card',
            headerShown: true,
            headerBackButtonDisplayMode: 'minimal',
            headerTransparent: true,
            headerShadowVisible: false,
            headerStyle: { backgroundColor: 'transparent' },
            headerTintColor: colors.accentText,
            headerTitleStyle: { color: colors.label },
            contentStyle: { backgroundColor: colors.background },
          }}
        />
        <Stack.Screen
          name="new-chat"
          options={{
            presentation: 'formSheet',
            sheetGrabberVisible: true,
            sheetInitialDetentIndex: 0,
            sheetAllowedDetents: [0.55, 0.9],
            contentStyle: { backgroundColor: 'transparent' },
          }}
        />
        <Stack.Screen
          name="send-to"
          options={{
            presentation: 'formSheet',
            sheetGrabberVisible: true,
            sheetInitialDetentIndex: 0,
            sheetAllowedDetents: [0.55, 0.9],
            contentStyle: { backgroundColor: 'transparent' },
          }}
        />
        <Stack.Screen
          name="forward-message"
          options={{
            presentation: 'formSheet',
            sheetGrabberVisible: true,
            sheetInitialDetentIndex: 0,
            sheetAllowedDetents: [0.6, 0.9],
            contentStyle: { backgroundColor: 'transparent' },
          }}
        />
      </Stack>
    </>
  );

  return (
    <PushNotificationsProvider
      userId={session?.user.id ?? null}
      enabled={Boolean(session) && canUseNetworkSession}
      canNavigate={!needsOnboarding}
      canPromptPush={canPromptPush}
    >
      {content}
    </PushNotificationsProvider>
  );
}

function useRootBootstrap({
  userId,
  canUseNetworkSession,
  authStatus,
  session,
  lastBootstrapResult,
}: {
  userId: string | null;
  canUseNetworkSession: boolean;
  authStatus: ReturnType<typeof useAuth>['status'];
  session: ReturnType<typeof useAuth>['session'];
  lastBootstrapResult: ReturnType<typeof useAuth>['lastBootstrapResult'];
}) {
  const queryClient = useQueryClient();
  const {
    data: profile,
    isPending: profilePending,
    isError: profileError,
    isSuccess: profileSuccess,
    refetch: refetchProfile,
  } = useQuery({
    queryKey: queryKeys.currentUserProfile(userId),
    queryFn: getCurrentUserProfile,
    enabled: canUseNetworkSession,
    // A valid snapshot already opens the app; a failure is shown instead of retrying for seconds.
    retry: 1,
  });
  const {
    data: ageAttested,
    isPending: ageAttestationPending,
    isError: ageAttestationError,
    isSuccess: ageAttestationSuccess,
    refetch: refetchAgeAttestation,
  } = useQuery({
    queryKey: queryKeys.currentAgeAttestation(userId, AGE_POLICY_VERSION),
    queryFn: hasCurrentAgeAttestation,
    enabled: canUseNetworkSession,
    retry: 1,
  });
  const {
    data: bootstrapSnapshot,
    isPending: snapshotPending,
    isError: snapshotError,
    refetch: refetchSnapshot,
  } = useQuery({
    queryKey: ['profileBootstrapSnapshot', userId],
    queryFn: () => readProfileBootstrapSnapshot(userId!),
    enabled: !!userId,
    staleTime: Infinity,
    retry: false,
    networkMode: 'always',
  });
  const bootstrap = resolveBootstrapState({
    authStatus,
    hasSession: !!session,
    profile,
    profilePending: Boolean(canUseNetworkSession && profilePending),
    profileError,
    ageAttested,
    agePending: Boolean(canUseNetworkSession && ageAttestationPending),
    ageError: ageAttestationError,
    snapshotPending: Boolean(session && snapshotPending),
    snapshotError,
    hasValidSnapshot: bootstrapSnapshot?.userId === userId,
  });
  const bootstrapFailure = resolveBootstrapFailure({
    storageError: lastBootstrapResult === 'storage_error',
    snapshotError,
    profileError,
    ageError: ageAttestationError,
    status: bootstrap.status,
  });
  const bootstrapFailureStage = bootstrapFailure.stage;
  useEffect(() => {
    if (!userId || !profileSuccess || !ageAttestationSuccess) return;
    if (profile?.username && ageAttested === true) {
      void writeProfileBootstrapSnapshot(userId, profile).then((snapshot) => {
        queryClient.setQueryData(['profileBootstrapSnapshot', userId], snapshot);
      }).catch((error) => {
        // The previous snapshot (if any) stays valid; the next verified start retries the write.
        console.warn('Profile bootstrap snapshot write failed', error);
      });
    } else {
      void clearProfileBootstrapSnapshot(userId).then(() => {
        queryClient.setQueryData(['profileBootstrapSnapshot', userId], null);
      }).catch((error) => {
        console.warn('Profile bootstrap snapshot cleanup failed', error);
      });
    }
  }, [ageAttestationSuccess, ageAttested, profile, profileSuccess, queryClient, userId]);

  useEffect(() => {
    if (!userId || canUseNetworkSession || !bootstrapSnapshot?.profile) return;
    const profileKey = queryKeys.currentUserProfile(userId);
    if (queryClient.getQueryData(profileKey) === undefined) {
      queryClient.setQueryData(profileKey, bootstrapSnapshot.profile);
    }
  }, [bootstrapSnapshot, canUseNetworkSession, queryClient, userId]);

  return {
    bootstrap,
    bootstrapFailure,
    bootstrapFailureStage,
    refetchProfile,
    refetchAgeAttestation,
    refetchSnapshot,
  };
}

/**
 * Online, the network refreshes everything anyway and hydration never overwrites newer data, so
 * only an offline start waits for the disk cache. Once the Stack is mounted for an account it
 * stays mounted: a later retry (loading), auth error or verification prompt is shown over it
 * instead of resetting navigation.
 */
function useRootStackVisibility({
  bootstrapStatus,
  sessionUserId,
  canUseNetworkSession,
  offlineCacheHydrated,
}: {
  bootstrapStatus: BootstrapResolution['status'];
  sessionUserId: string | null;
  canUseNetworkSession: boolean;
  offlineCacheHydrated: boolean;
}) {
  const appReady = bootstrapStatus !== 'loading'
    && (!sessionUserId || canUseNetworkSession || offlineCacheHydrated);
  const blockingStatus = bootstrapStatus === 'recoverableError'
    || bootstrapStatus === 'offlineNeedsVerification';
  const [mountedStackOwner, setMountedStackOwner] = useState<string | null | undefined>(undefined);
  const keepStackMounted = mountedStackOwner !== undefined && mountedStackOwner === sessionUserId;
  const showStack = keepStackMounted || (appReady && !blockingStatus);
  if (showStack && !keepStackMounted) setMountedStackOwner(sessionUserId);
  return { appReady, blockingStatus, showStack };
}

/**
 * Replaces the route now, or once the navigation container is ready. A freshly (re)mounted root
 * can ask before the container is ready; `router.replace` would then throw "Attempted to navigate
 * before mounting the Root Layout", which unmounts the whole root (no boundary above it) and feeds
 * a remount loop. Returns the cleanup for the pending wait, if any.
 */
function replaceWhenNavigationReady(
  navigationRef: ReturnType<typeof useNavigationContainerRef>,
  destination: NonNullable<ReturnType<typeof resolveBootstrapRedirect>>,
): (() => void) | undefined {
  if (navigationRef.isReady()) {
    router.replace(destination);
    return undefined;
  }
  const unsubscribe = navigationRef.addListener('state', () => {
    if (!navigationRef.isReady()) return;
    unsubscribe();
    router.replace(destination);
  });
  return unsubscribe;
}

/**
 * Hides the splash once the first screen is the right one: the Stack mounts on the tabs, the
 * redirect to sign-in or onboarding only follows in an effect, and the route changes before the
 * native screen does. A redirect that never lands holds the splash for
 * `REDIRECT_SPLASH_TIMEOUT_MS` at most.
 */
function useSplashRelease(ready: boolean, redirectPending: boolean, rootGroup: string | undefined) {
  const [released, setReleased] = useState(false);
  const [redirected, setRedirected] = useState(false);
  const [shownGroup, setShownGroup] = useState<string | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  if (redirectPending && !redirected) setRedirected(true);
  const redirectLanded = !redirected || shownGroup === rootGroup;
  if (!released && shouldReleaseSplash({ ready, redirectPending, redirectLanded, timedOut })) {
    setReleased(true);
  }

  useEffect(() => {
    if (released) {
      SplashScreen.hideAsync().catch(() => {});
      return undefined;
    }
    if (!ready) return undefined;
    const timeout = setTimeout(() => setTimedOut(true), REDIRECT_SPLASH_TIMEOUT_MS);
    return () => clearTimeout(timeout);
  }, [ready, released]);

  return { released, onRootGroupShown: setShownGroup };
}

/**
 * Sends the user where the bootstrap says they belong, with the splash up until they are there.
 * `atHome`: routing may run and has nothing left to redirect.
 */
function useBootstrapRedirect({
  appReady,
  blockingStatus,
  segments,
  ...bootstrap
}: Parameters<typeof resolveBootstrapRedirect>[0] & { blockingStatus: boolean }) {
  // The Stack can now stay mounted under a verification prompt; routing must wait for it
  // (an offline user mid-onboarding must not be sent to the tabs).
  const canRoute = appReady && !blockingStatus;
  const destination = resolveBootstrapRedirect({ ...bootstrap, appReady: canRoute, segments });

  // PERF-6: also wait for the persisted accent (bounded by a short timeout) so the first frame
  // after the splash already has it.
  const accentReady = useAccentPreferenceReady();
  const { released, onRootGroupShown } = useSplashRelease(
    appReady && accentReady,
    destination !== null,
    segments[0],
  );

  const navigationRef = useNavigationContainerRef();
  useEffect(() => {
    if (!destination) return undefined;
    return replaceWhenNavigationReady(navigationRef, destination);
    // `segments`: a navigation that moves elsewhere before the redirect lands must not cancel it.
  }, [destination, navigationRef, segments]);

  // A redirect under the splash must not slide in through its fade; later switches animate.
  return { atHome: canRoute && !destination, animateRootSwitch: released, onRootGroupShown };
}

/**
 * The one place an invite link opens its screen: from the saved token, once the app can show it.
 * A token opens once per link — later segment changes (before the screen settles and clears it)
 * must not stack a second invite screen; opening the link again does open it again.
 */
function usePendingFriendInviteRedirect(enabled: boolean, segments: string[]) {
  const [linkCount, setLinkCount] = useState(0);
  const [openedToken, setOpenedToken] = useState<string | null>(null);
  useEffect(
    () =>
      subscribePendingFriendInvite(() => {
        setOpenedToken(null);
        setLinkCount((count) => count + 1);
      }),
    [],
  );

  useEffect(() => {
    if (!iosRoadmapFeatures.shareInvites || !enabled) return;
    let cancelled = false;
    void getPendingFriendInviteToken().then((token) => {
      if (cancelled || !token || token === openedToken || segments[0] === 'friend-invite') return;
      setOpenedToken(token);
      router.push({ pathname: '/friend-invite', params: { token } });
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, linkCount, openedToken, segments]);
}

/**
 * Sign in first, then the welcome tour: it opens on the tabs after every sign-in or sign-up (not
 * for a session restored at launch), so signing out and back in shows it again. Not over the
 * post-signup profile step, and only once the redirects are done (see `shouldOpenWelcome`).
 */
function useWelcomePresentation(
  enabled: boolean,
  segments: string[],
  userId: string | null,
  signedInNow: boolean,
  signedOut: boolean
) {
  useEffect(() => {
    if (!userId) {
      // Only a real sign-out forgets the tour; the session also reads as empty for a moment while
      // the app mounts again after sign-up.
      if (signedOut) resetWelcome();
      return;
    }
    if (!enabled || !signedInNow) return;
    if (shouldOpenWelcome(userId, segments[0])) router.push('/welcome');
  }, [enabled, segments, signedInNow, signedOut, userId]);
}

/** The push prompt waits for the main app: not over the profile step, activation or the tour. */
function canOfferPushPrompt(
  needsOnboarding: boolean,
  topRoute: string | undefined,
  userId: string | null,
  signedInNow: boolean
) {
  return !needsOnboarding && topRoute === '(tabs)' && !isWelcomePending(userId, signedInNow);
}

/** True once a session appears after this run has seen the signed-out state (a fresh sign-in). */
function useSignedInThisRun(signedOut: boolean, userId: string | null) {
  // Noted during render, so the first render with the new session already counts it.
  if (signedOut) noteAuthState(true);
  return isSignedInThisRun(userId);
}

function RootNavigator() {
  const { t } = useTranslation();
  const { colors, statusBarStyle } = useAppTheme();
  const {
    session,
    status: authStatus,
    lastBootstrapResult,
    canUseNetworkSession,
    signOut,
    retryBootstrap,
  } = useAuth();
  const { isHydrated: offlineCacheHydrated } = useOfflineCache();
  const userId = session?.user.id ?? null;
  const segments = useSegments() as string[];
  const {
    bootstrap,
    bootstrapFailure,
    bootstrapFailureStage,
    refetchProfile,
    refetchAgeAttestation,
    refetchSnapshot,
  } = useRootBootstrap({ userId, canUseNetworkSession, authStatus, session, lastBootstrapResult });
  const needsOnboarding = bootstrap.status === 'needsOnboarding';
  const { appReady, blockingStatus, showStack } = useRootStackVisibility({
    bootstrapStatus: bootstrap.status,
    sessionUserId: userId,
    canUseNetworkSession,
    offlineCacheHydrated,
  });

  useEffect(() => {
    if (bootstrap.status !== 'loading') {
      trackEvent('bootstrap_resolution', {
        resolution: bootstrap.status,
        failure_stage: bootstrapFailureStage,
      });
    }
  }, [bootstrap.status, bootstrapFailureStage]);

  const { atHome, animateRootSwitch, onRootGroupShown } = useBootstrapRedirect({
    appReady,
    blockingStatus,
    status: bootstrap.status,
    hasSession: Boolean(session),
    needsOnboarding,
    segments,
  });

  const signedOut = authStatus === 'anonymous' && !userId;
  const signedInNow = useSignedInThisRun(signedOut, userId);
  useWelcomePresentation(
    atHome,
    segments,
    userId,
    signedInNow,
    signedOut,
  );

  usePendingFriendInviteRedirect(
    appReady && bootstrap.status !== 'recoverableError' && Boolean(session) && canUseNetworkSession && !needsOnboarding,
    segments,
  );

  const recoverableErrorMessage: BootstrapMessage = {
    title: t(bootstrapFailure.title),
    hint: t(bootstrapFailure.hint),
    retryLabel: t('common.retry'),
    onRetry: () =>
      void (async () => {
        const result = await retryBootstrap();
        if (result.category !== 'online') return;
        await Promise.all([refetchProfile(), refetchAgeAttestation(), refetchSnapshot()]);
      })(),
    secondaryLabel: t('root.useAnotherAccount'),
    onSecondary: () =>
      void (async () => {
        await signOut();
        router.replace('/(auth)/login');
      })(),
  };
  const offlineVerificationMessage: BootstrapMessage = {
    title: t('root.offlineVerificationRequired'),
    hint: t('root.offlineVerificationHint'),
    retryLabel: t('common.retry'),
    onRetry: () => void retryBootstrap(),
  };
  const message = bootstrap.status === 'recoverableError'
    ? recoverableErrorMessage
    : bootstrap.status === 'offlineNeedsVerification'
      ? offlineVerificationMessage
      : null;

  if (!showStack) {
    if (!appReady || !message) return <BootstrapLoadingScreen backgroundColor={colors.launchBackground} />;
    return <BootstrapMessageScreen colors={colors} statusBarStyle={statusBarStyle} {...message} />;
  }

  return (
    <>
      <AppStack
        session={session}
        canUseNetworkSession={canUseNetworkSession}
        needsOnboarding={needsOnboarding}
        canPromptPush={canOfferPushPrompt(needsOnboarding, segments[0], userId, signedInNow)}
        animateRootSwitch={animateRootSwitch}
        onRootGroupShown={onRootGroupShown}
        colors={colors}
        statusBarStyle={statusBarStyle}
        t={t}
      />
      {message ? <BootstrapMessageBanner colors={colors} {...message} /> : null}
    </>
  );
}
