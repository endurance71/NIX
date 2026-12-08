import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Session, User } from '@supabase/supabase-js';
import { useQueryClient } from '@tanstack/react-query';
import { AppState } from 'react-native';
import { SUPABASE_AUTH_STORAGE_KEY, supabase } from '../lib/supabase';
import { authStorage, isSessionAccessTokenExpired, readPersistedSessionCandidate } from '../lib/authStorage';
import {
  authReconnectRetryDelayMs,
  authStatusForResult,
  classifyAuthBootstrap,
  type AuthBootstrapResult,
  type AuthStatus,
  lookupSessionWithOfflineFallback,
} from '../lib/authBootstrap';
import { clearUserCache } from '../services/profileService';
import {
  signInWithPassword as requestPasswordSignIn,
  signUpWithPassword as requestPasswordSignUp,
  requestPasswordReset as requestPasswordResetEmail,
  resendSignupConfirmation as requestSignupConfirmationResend,
  updatePassword as requestPasswordUpdate,
  reauthenticatePasswordChange as requestPasswordReauthenticate,
  signOut as requestSignOut,
} from '../services/authService';
import { signInWithApple as requestAppleSignIn } from '../services/socialAuthService';
import { getCurrentLocale } from '../lib/i18n';
import { disableCurrentPushDeviceBeforeSignOut } from '../services/pushNotificationService';
import { clearTextOutbox } from '../services/textOutboxService';
import { clearPendingFriendInviteToken } from '../lib/pendingFriendInvite';
import { nowMs, trackDuration, trackEvent } from '../lib/telemetry';
import { setReactQueryAuthOnline } from '../lib/reactQueryNetwork';
import { setConnectionBannerSessionOffline } from '../lib/connectionBanner';
import { fetchConnectivity, getConnectivity, subscribeConnectivity } from '../lib/connectivity';
import { clearRecipientSnapshot } from '../lib/recipientSnapshot';
import { clearProfileBootstrapSnapshot } from '../lib/profileBootstrapSnapshot';
import { clearOfflineCache } from '../lib/offlineCacheStore';
import { setSessionOwner } from '../lib/sessionScope';
import { clearPhotoCache } from '../lib/encryptedPhotoCache';
import { clearMediaMemoryCache } from '../lib/mediaCache';
import { clearPendingViewedAcks } from '../lib/viewedAckQueue';

type AuthState = {
  session: Session | null;
  user: User | null;
  loading: boolean;
  error: Error | null;
  status: AuthStatus;
  lastBootstrapResult: AuthBootstrapResult['category'] | null;
};


async function signIn(email: string, password: string) {
  const { data, error } = await requestPasswordSignIn(email, password);
  return { data, error };
}

async function signInWithApple() {
  const { data, error } = await requestAppleSignIn();
  return { data, error };
}

async function signUp(email: string, password: string, acceptedLegal = false) {
  const locale = getCurrentLocale();
  const { data, error } = await requestPasswordSignUp(email, password, locale, acceptedLegal);
  return { data, error };
}

async function verifyOTP(email: string, token: string, type: 'signup' | 'recovery' | 'email') {
  const { data, error } = await supabase.auth.verifyOtp({
    email,
    token,
    type,
  });
  return { data, error };
}

async function resendSignupConfirmation(email: string) {
  const { data, error } = await requestSignupConfirmationResend(email);
  return { data, error };
}

async function requestPasswordReset(email: string) {
  const { data, error } = await requestPasswordResetEmail(email);
  return { data, error };
}

async function updatePassword(password: string, currentPassword?: string, nonce?: string) {
  const { data, error } = await requestPasswordUpdate(password, currentPassword, nonce);
  return { data, error };
}

async function reauthenticatePasswordChange() {
  const { data, error } = await requestPasswordReauthenticate();
  return { data, error };
}

async function cleanupBeforeLogout(user: User | null) {
  // Start invalidation synchronously, before a slow push-device network request.
  const accountCleanup = user ? Promise.all([
    clearTextOutbox(user.id).catch((error) => console.warn('Text outbox cleanup before sign-out failed', error)),
    clearOfflineCache(user.id).catch((error) => console.warn('Offline cache cleanup before sign-out failed', error)),
    clearPhotoCache(user.id).catch((error) => console.warn('Photo cache cleanup before sign-out failed', error)),
    import('../services/memoriesStore').then(({ clearMemories }) => clearMemories(user.id)).catch((error) => console.warn('Memories cleanup before sign-out failed', error)),
    clearPendingViewedAcks(user.id).catch(() => {}),
    clearRecipientSnapshot(user.id).catch(() => {}),
  ]) : Promise.resolve();
  await disableCurrentPushDeviceBeforeSignOut().catch((error) => {
    console.warn('Push device unregister before sign-out failed', error);
  });
  await accountCleanup;
  await clearMediaMemoryCache();
  await clearPendingFriendInviteToken().catch(() => undefined);
  clearUserCache();
}

type AuthContextValue = AuthState & {
  signIn: typeof signIn;
  signInWithApple: typeof signInWithApple;
  signUp: typeof signUp;
  verifyOTP: typeof verifyOTP;
  requestPasswordReset: typeof requestPasswordReset;
  resendSignupConfirmation: typeof resendSignupConfirmation;
  updatePassword: typeof updatePassword;
  reauthenticatePasswordChange: typeof reauthenticatePasswordChange;
  signOut: () => Promise<{ error: Error | null }>;
  retryBootstrap: () => Promise<AuthBootstrapResult>;
  isOfflineAuthenticated: boolean;
  canUseNetworkSession: boolean;
};

const AuthContext = createContext<AuthContextValue | null>(null);


export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const previousUserIdRef = useRef<string | null>(null);
  const localSessionRef = useRef<Session | null>(null);
  const authStatusRef = useRef<AuthStatus>('initializing');
  const operationVersionRef = useRef(0);
  const loggingOutRef = useRef(false);
  const bootstrapPendingRef = useRef(true);
  const networkOnlineRef = useRef(true);
  const reportedBootstrapFailuresRef = useRef(new Set<string>());
  const reconnectRetryRef = useRef<{ timer: ReturnType<typeof setTimeout> | null; attempt: number }>({
    timer: null,
    attempt: 0,
  });
  const [state, setState] = useState<AuthState>({
    session: null,
    user: null,
    loading: true,
    error: null,
    status: 'initializing',
    lastBootstrapResult: null,
  });

  const commitSessionState = useCallback((
    session: Session | null,
    status: AuthStatus,
    error: Error | null,
    lastBootstrapResult: AuthBootstrapResult['category'] | null
  ) => {
    const previousUserId = previousUserIdRef.current;
    const nextUserId = session?.user.id ?? null;
    setSessionOwner(nextUserId);
    const identityChanged = status === 'anonymous'
      || (nextUserId !== null && previousUserId !== nextUserId);
    if (identityChanged && previousUserId && previousUserId !== nextUserId) {
      void clearTextOutbox(previousUserId).catch(() => {});
      void clearOfflineCache(previousUserId).catch(() => {});
      void clearPhotoCache(previousUserId).catch(() => {});
      void clearPendingViewedAcks(previousUserId).catch(() => {});
      void clearMediaMemoryCache();
      void clearPendingFriendInviteToken();
      if (nextUserId !== null || status === 'anonymous') {
        void clearRecipientSnapshot(previousUserId);
        void clearProfileBootstrapSnapshot(previousUserId);
      }
    }
    if (identityChanged && previousUserId !== nextUserId) {
      clearUserCache();
      queryClient.clear();
    }
    if (identityChanged) previousUserIdRef.current = nextUserId;
    localSessionRef.current = session;
    authStatusRef.current = status;
    if (status !== 'authenticatedOffline') {
      // Verified (or signed out): any pending reconnect retry is moot and the backoff starts over.
      const retry = reconnectRetryRef.current;
      if (retry.timer) clearTimeout(retry.timer);
      retry.timer = null;
      retry.attempt = 0;
    }
    setReactQueryAuthOnline(status === 'authenticatedOnline');
    setConnectionBannerSessionOffline(status === 'authenticatedOffline');
    setState({
      session,
      user: session?.user ?? null,
      loading: status === 'initializing',
      error,
      status,
      lastBootstrapResult,
    });
  }, [queryClient]);

  const performBootstrap = useCallback(async (
    trigger: 'initial' | 'retry' | 'network'
  ): Promise<AuthBootstrapResult> => {
    const operationVersion = ++operationVersionRef.current;
    const startedAt = nowMs();
    bootstrapPendingRef.current = true;
    const reportFailure = (stage: string, category: AuthBootstrapResult['category']) => {
      const key = `${trigger}:${stage}:${category}`;
      if (reportedBootstrapFailuresRef.current.has(key)) return;
      reportedBootstrapFailuresRef.current.add(key);
      trackEvent('auth_bootstrap_failure', {
        trigger,
        stage,
        result: category,
        network_online: networkOnlineRef.current,
      });
    };
    if (trigger !== 'network') {
      setState((current) => ({
        ...current,
        loading: true,
        error: null,
        status: 'initializing',
      }));
    }

    let localSession: Session | null;
    try {
      localSession = await readPersistedSessionCandidate(SUPABASE_AUTH_STORAGE_KEY);
      localSessionRef.current = localSession;
    } catch (cause) {
      const result: AuthBootstrapResult = { category: 'storage_error', session: null };
      if (operationVersion === operationVersionRef.current) {
        bootstrapPendingRef.current = false;
        const preservedSession = localSessionRef.current;
        commitSessionState(
          preservedSession,
          'recoverableError',
          cause instanceof Error ? cause : new Error('Auth storage failed'),
          result.category
        );
      }
      trackDuration('auth_bootstrap', startedAt, {
        trigger,
        result: result.category,
        stage: 'storage',
        stored_session_present: false,
      });
      reportFailure('storage', result.category);
      return result;
    }

    try {
      networkOnlineRef.current = (await fetchConnectivity()).online;
      const { data, error } = await lookupSessionWithOfflineFallback(
        () => supabase.auth.getSession(),
        localSession,
        networkOnlineRef.current
      );
      const result = classifyAuthBootstrap({
        localSession,
        resolvedSession: data.session,
        error,
        online: networkOnlineRef.current,
      });
      if (operationVersion === operationVersionRef.current) {
        bootstrapPendingRef.current = false;
        const resultSession = result.session;
        if (resultSession) localSessionRef.current = resultSession;
        commitSessionState(
          resultSession,
          authStatusForResult(result),
          result.category === 'unknown_error'
            ? error instanceof Error ? error : new Error('Auth bootstrap failed')
            : null,
          result.category
        );
      }
      trackDuration('auth_bootstrap', startedAt, {
        trigger,
        result: result.category,
        stage: 'session',
        stored_session_present: Boolean(localSession),
        access_token_expired: localSession ? isSessionAccessTokenExpired(localSession) : false,
        network_online: networkOnlineRef.current,
      });
      if (result.category === 'unknown_error' || result.category === 'invalid_session') {
        reportFailure('session', result.category);
      }
      return result;
    } catch (cause) {
      const result: AuthBootstrapResult = { category: 'storage_error', session: null };
      if (operationVersion === operationVersionRef.current) {
        bootstrapPendingRef.current = false;
        const preservedSession = localSession ?? localSessionRef.current;
        commitSessionState(
          preservedSession,
          'recoverableError',
          cause instanceof Error ? cause : new Error('Auth bootstrap failed'),
          result.category
        );
      }
      trackDuration('auth_bootstrap', startedAt, {
        trigger,
        result: result.category,
        stage: 'session_storage',
        stored_session_present: Boolean(localSession),
        network_online: networkOnlineRef.current,
      });
      reportFailure('session_storage', result.category);
      return result;
    }
  }, [commitSessionState]);

  useEffect(() => {
    let mounted = true;

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!mounted || loggingOutRef.current) return;
      if (event === 'INITIAL_SESSION' && bootstrapPendingRef.current) {
        return;
      }
      if (event === 'INITIAL_SESSION' && !nextSession) {
        // Supabase emits this shape for both an empty store and a retryable refresh
        // failure. The explicit bootstrap owns that distinction.
        if (bootstrapPendingRef.current || localSessionRef.current) return;
      }
      operationVersionRef.current += 1;
      bootstrapPendingRef.current = false;
      if (nextSession) {
        localSessionRef.current = nextSession;
        commitSessionState(
          nextSession,
          networkOnlineRef.current ? 'authenticatedOnline' : 'authenticatedOffline',
          null,
          networkOnlineRef.current ? 'online' : 'offline_retryable'
        );
      } else if (event === 'SIGNED_OUT') {
        localSessionRef.current = null;
        commitSessionState(null, 'anonymous', null, 'invalid_session');
      }
      trackEvent('auth_state_transition', {
        auth_event: event,
        has_session: Boolean(nextSession),
        network_online: networkOnlineRef.current,
      });
    });

    const clearReconnectRetry = () => {
      const retry = reconnectRetryRef.current;
      if (retry.timer) clearTimeout(retry.timer);
      retry.timer = null;
    };

    // A transient refresh failure while the device is online leaves the session offline with no
    // offline → online transition to wake it up: retry the verification with a growing delay.
    const scheduleReconnectRetryIfStuck = () => {
      if (!mounted || loggingOutRef.current) return;
      if (authStatusRef.current !== 'authenticatedOffline' || bootstrapPendingRef.current) return;
      if (!getConnectivity().online) return;
      const retry = reconnectRetryRef.current;
      if (retry.timer) return;
      const delay = authReconnectRetryDelayMs(retry.attempt);
      retry.attempt += 1;
      retry.timer = setTimeout(() => {
        retry.timer = null;
        void verifyFromNetwork();
      }, delay);
    };

    const verifyFromNetwork = async () => {
      if (!mounted || loggingOutRef.current) return;
      clearReconnectRetry();
      await performBootstrap('network');
      scheduleReconnectRetryIfStuck();
    };

    // The shared store already debounces going offline, so a short reachability blip no longer
    // demotes the session (which unmounts realtime and the outbox sync).
    const networkSubscription = subscribeConnectivity(() => {
      if (!mounted || loggingOutRef.current) return;
      const { online } = getConnectivity();
      const wasOnline = networkOnlineRef.current;
      networkOnlineRef.current = online;
      const currentSession = localSessionRef.current;
      if (!online) clearReconnectRetry();
      if (!online && currentSession && authStatusRef.current === 'authenticatedOnline') {
        commitSessionState(currentSession, 'authenticatedOffline', null, 'offline_retryable');
      } else if (online && !wasOnline && authStatusRef.current === 'authenticatedOffline') {
        reconnectRetryRef.current.attempt = 0;
        void verifyFromNetwork();
      }
    });

    // Returning to the app verifies right away instead of waiting for the next retry.
    const appStateSubscription = AppState.addEventListener('change', (appState) => {
      if (!mounted || loggingOutRef.current || appState !== 'active') return;
      if (authStatusRef.current !== 'authenticatedOffline' || bootstrapPendingRef.current) return;
      if (!getConnectivity().online) return;
      void verifyFromNetwork();
    });

    void performBootstrap('initial').then(scheduleReconnectRetryIfStuck);

    return () => {
      mounted = false;
      clearReconnectRetry();
      subscription.unsubscribe();
      networkSubscription();
      appStateSubscription.remove();
    };
  }, [commitSessionState, performBootstrap]);

  const retryBootstrap = useCallback(
    () => performBootstrap('retry'),
    [performBootstrap]
  );

  const logout = useCallback(async () => {
    loggingOutRef.current = true;
    setSessionOwner(null);
    operationVersionRef.current += 1;
    const sessionBeforeLogout = localSessionRef.current;
    const user = sessionBeforeLogout?.user ?? null;
    await cleanupBeforeLogout(user);
    let signOutError: Error | null = null;
    try {
      const { error } = await requestSignOut();
      signOutError = error instanceof Error ? error : null;
    } catch (cause) {
      signOutError = cause instanceof Error ? cause : new Error('Sign-out failed');
    }
    let storageError: Error | null = null;
    try {
      await authStorage.removeItem(SUPABASE_AUTH_STORAGE_KEY);
    } catch (cause) {
      storageError = cause instanceof Error ? cause : new Error('Auth storage cleanup failed');
    }
    if (storageError) {
      commitSessionState(sessionBeforeLogout, 'recoverableError', storageError, 'storage_error');
    } else {
      localSessionRef.current = null;
      commitSessionState(null, 'anonymous', null, 'anonymous');
    }
    loggingOutRef.current = false;
    return { error: signOutError ?? storageError };
  }, [commitSessionState]);

  const value = useMemo<AuthContextValue>(() => ({
    ...state,
    signIn,
    signInWithApple,
    signUp,
    verifyOTP,
    requestPasswordReset,
    resendSignupConfirmation,
    updatePassword,
    reauthenticatePasswordChange,
    signOut: logout,
    retryBootstrap,
    isOfflineAuthenticated: state.status === 'authenticatedOffline',
    canUseNetworkSession: state.status === 'authenticatedOnline',
  }), [logout, retryBootstrap, state]);

  // Context callbacks only read refs after invocation; the provider does not expose a ref value.
  // eslint-disable-next-line react-hooks/refs
  return createElement(AuthContext.Provider, { value }, children);
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}
