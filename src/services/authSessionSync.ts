import type { MutableRefObject } from 'react';
import type { Session } from '@supabase/supabase-js';
import { AppState } from 'react-native';
import { supabase } from '../lib/supabase';
import {
  authReconnectRetryDelayMs,
  type AuthBootstrapResult,
  type AuthStatus,
} from '../lib/authBootstrap';
import { getConnectivity, subscribeConnectivity } from '../lib/connectivity';
import { trackEvent } from '../lib/telemetry';

/** The pending reconnect verification and how many retries already ran (for the backoff). */
export type ReconnectRetry = { timer: ReturnType<typeof setTimeout> | null; attempt: number };

export function clearReconnectRetryTimer(retry: ReconnectRetry): void {
  if (retry.timer) clearTimeout(retry.timer);
  retry.timer = null;
}

type AuthSessionSyncDeps = {
  loggingOutRef: MutableRefObject<boolean>;
  bootstrapPendingRef: MutableRefObject<boolean>;
  localSessionRef: MutableRefObject<Session | null>;
  operationVersionRef: MutableRefObject<number>;
  networkOnlineRef: MutableRefObject<boolean>;
  authStatusRef: MutableRefObject<AuthStatus>;
  reconnectRetryRef: MutableRefObject<ReconnectRetry>;
  commitSessionState: (
    session: Session | null,
    status: AuthStatus,
    error: Error | null,
    lastBootstrapResult: AuthBootstrapResult['category'] | null,
  ) => void;
  performBootstrap: (trigger: 'initial' | 'retry' | 'network') => Promise<AuthBootstrapResult>;
};

/**
 * Keeps the auth session in step with Supabase auth events, connectivity and app foregrounding,
 * runs the initial bootstrap, and retries a stuck offline session with a growing delay.
 * Returns the cleanup that stops all of it (the AuthProvider effect returns it as-is).
 */
export function startAuthSessionSync({
  loggingOutRef,
  bootstrapPendingRef,
  localSessionRef,
  operationVersionRef,
  networkOnlineRef,
  authStatusRef,
  reconnectRetryRef,
  commitSessionState,
  performBootstrap,
}: AuthSessionSyncDeps): () => void {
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

  const clearReconnectRetry = () => clearReconnectRetryTimer(reconnectRetryRef.current);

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
}
