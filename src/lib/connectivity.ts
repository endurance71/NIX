import { useSyncExternalStore } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import NetInfo, { type NetInfoConfiguration, type NetInfoState } from '@react-native-community/netinfo';
import { getLastServerResponseAt, subscribeServerResponse } from './networkEvidence';

/**
 * Single source of truth for physical connectivity. Before this, five modules each listened to
 * NetInfo with slightly different rules (`isConnected` vs `isInternetReachable`), so one flaky
 * reachability probe could unmount realtime, restart the auth bootstrap and requeue uploads.
 *
 * Going offline is debounced, coming back online applies immediately. Two different signals:
 * - the OS says there is no link (`isConnected === false`): reliable, short debounce;
 * - only the reachability probe failed (`isInternetReachable === false`): one slow request on weak
 *   signal is enough for that, and NetInfo waits 5 s before probing again, so it gets a long
 *   debounce and is overruled by any recent response from our backend.
 */
export type Connectivity = {
  online: boolean;
  /** False until NetInfo reported at least once; consumers should treat that as online. */
  known: boolean;
};

type NetInfoReachability = Pick<NetInfoState, 'isConnected' | 'isInternetReachable'>;
type RawSignal = 'online' | 'link_down' | 'unreachable';

export const LINK_DOWN_DEBOUNCE_MS = 2_000;
export const UNREACHABLE_DEBOUNCE_MS = 12_000;

let current: Connectivity = { online: true, known: false };
let raw: RawSignal = 'online';
let offlineTimer: ReturnType<typeof setTimeout> | null = null;
let offlineDeadline = 0;
let unsubscribeNetInfo: (() => void) | null = null;
let unsubscribeEvidence: (() => void) | null = null;
let appStateSubscription: { remove: () => void } | null = null;
const listeners = new Set<() => void>();

/**
 * Probe our own backend instead of Google: networks and VPNs that block Google no longer look
 * offline, and the answer says whether NiX itself is usable. `/auth/v1/health` answers GET (HEAD
 * is 405) with JSON; a captive portal answers with HTML, which the test rejects.
 */
export function buildReachabilityConfiguration(
  supabaseUrl: string | undefined,
  anonKey: string | undefined
): Partial<NetInfoConfiguration> | null {
  if (!supabaseUrl || !anonKey) return null;
  return {
    reachabilityUrl: `${supabaseUrl.replace(/\/+$/, '')}/auth/v1/health`,
    reachabilityMethod: 'GET',
    reachabilityHeaders: { apikey: anonKey },
    reachabilityTest: async (response: Response) =>
      response.status === 200
      && (response.headers.get('content-type') ?? '').includes('application/json'),
    reachabilityRequestTimeout: 8_000,
    reachabilityShortTimeout: 5_000,
    reachabilityLongTimeout: 60_000,
  };
}

function classify(state: NetInfoReachability): RawSignal {
  if (state.isConnected === false) return 'link_down';
  if (state.isInternetReachable === false) return 'unreachable';
  return 'online';
}

export function isNetInfoStateOnline(state: NetInfoReachability) {
  return classify(state) === 'online';
}

function publish(next: Connectivity) {
  if (next.online === current.online && next.known === current.known) return;
  current = next;
  listeners.forEach((listener) => listener());
}

function clearOfflineTimer() {
  if (offlineTimer) clearTimeout(offlineTimer);
  offlineTimer = null;
  offlineDeadline = 0;
}

function debounceFor(signal: RawSignal) {
  return signal === 'link_down' ? LINK_DOWN_DEBOUNCE_MS : UNREACHABLE_DEBOUNCE_MS;
}

function scheduleOfflineCheck(delayMs: number) {
  const deadline = Date.now() + delayMs;
  // A shorter deadline wins (the link dropped while the probe was already failing); a longer one
  // never postpones a check that is already due sooner.
  if (offlineTimer && offlineDeadline <= deadline) return;
  if (offlineTimer) clearTimeout(offlineTimer);
  offlineDeadline = deadline;
  offlineTimer = setTimeout(onOfflineCheck, delayMs);
}

function onOfflineCheck() {
  offlineTimer = null;
  offlineDeadline = 0;
  if (raw === 'online') return;
  if (raw === 'unreachable') {
    const sinceResponse = Date.now() - getLastServerResponseAt();
    if (sinceResponse < UNREACHABLE_DEBOUNCE_MS) {
      // The probe says unreachable, but our backend answered recently: real traffic wins. Check
      // again once that evidence is too old.
      scheduleOfflineCheck(UNREACHABLE_DEBOUNCE_MS - sinceResponse);
      return;
    }
  }
  publish({ online: false, known: true });
}

/** Exported for tests; production input comes from NetInfo. */
export function applyNetInfoState(state: NetInfoReachability) {
  raw = classify(state);
  if (raw === 'online') {
    clearOfflineTimer();
    publish({ online: true, known: true });
    return;
  }
  if (!current.known && raw === 'link_down') {
    // First report at cold start with no link at all: nothing to protect, apply right away.
    publish({ online: false, known: true });
    return;
  }
  if (!current.known) publish({ online: true, known: true });
  if (!current.online) return;
  scheduleOfflineCheck(debounceFor(raw));
}

function onServerResponse() {
  if (raw === 'link_down') return;
  if (!current.online) {
    // Offline only because the probe failed, yet a request just got an answer: we are online.
    publish({ online: true, known: true });
  }
  if (raw === 'unreachable') scheduleOfflineCheck(UNREACHABLE_DEBOUNCE_MS);
}

/** Exported for tests; production input comes from AppState. */
export function handleAppStateChange(state: AppStateStatus) {
  if (state !== 'active') return;
  // JS was frozen in the background: a pending debounce fires the moment the app wakes, and a
  // probe cut off by the suspension reports "unreachable" while the radio is still waking up.
  // Start the debounce over and probe again instead of trusting either.
  if (offlineTimer) {
    clearOfflineTimer();
    if (raw !== 'online') scheduleOfflineCheck(debounceFor(raw));
  }
  void NetInfo.refresh().catch(() => undefined);
}

function ensureMonitoring() {
  if (unsubscribeNetInfo) return;
  // `configure` replaces NetInfo's internal state and drops its listeners: it must run first.
  const configuration = buildReachabilityConfiguration(
    process.env.EXPO_PUBLIC_SUPABASE_URL,
    process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY
  );
  if (configuration) NetInfo.configure(configuration);
  unsubscribeNetInfo = NetInfo.addEventListener(applyNetInfoState);
  unsubscribeEvidence = subscribeServerResponse(onServerResponse);
  appStateSubscription = AppState?.addEventListener?.('change', handleAppStateChange) ?? null;
}

export function getConnectivity(): Connectivity {
  ensureMonitoring();
  return current;
}

/** Resolves the current state, asking NetInfo once if nothing was reported yet. */
export async function fetchConnectivity(): Promise<Connectivity> {
  ensureMonitoring();
  if (current.known) return current;
  const state = await NetInfo.fetch().catch(() => null);
  if (state) applyNetInfoState(state);
  return current;
}

export function subscribeConnectivity(listener: () => void): () => void {
  ensureMonitoring();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Calls `onOnline` on every offline → online transition (not on the initial state). */
export function subscribeToReconnect(onOnline: () => void): () => void {
  let wasOnline = getConnectivity().online;
  return subscribeConnectivity(() => {
    const { online } = getConnectivity();
    if (online && !wasOnline) onOnline();
    wasOnline = online;
  });
}

export function useConnectivity(): Connectivity {
  return useSyncExternalStore(subscribeConnectivity, getConnectivity, getConnectivity);
}

/** Test helper: restores the initial state. */
export function resetConnectivityForTests() {
  clearOfflineTimer();
  unsubscribeNetInfo?.();
  unsubscribeNetInfo = null;
  unsubscribeEvidence?.();
  unsubscribeEvidence = null;
  appStateSubscription?.remove();
  appStateSubscription = null;
  current = { online: true, known: false };
  raw = 'online';
  listeners.clear();
}
