import { useSyncExternalStore } from 'react';
import { getConnectivity, subscribeConnectivity } from './connectivity';

/**
 * What the connection banner shows. One shared store, so every screen (and the chat header that
 * makes room for the banner) appears and disappears in the same frame.
 *
 * - `offline`: the session is offline and the device has no network.
 * - `connecting`: the network is back but the session is still being verified (token refresh on
 *   weak signal, reconnect retries). Saying "Offline" there was wrong and alarming.
 *
 * Appearing waits CONNECTION_BANNER_DELAY_MS so short episodes (a reconnect that verifies in a
 * second) never flash a banner. Disappearing, and switching offline ↔ connecting once visible, is
 * immediate.
 */
export type ConnectionBannerKind = 'offline' | 'connecting';

export const CONNECTION_BANNER_DELAY_MS = 3_000;

let sessionOffline = false;
let visible: ConnectionBannerKind | null = null;
let revealTimer: ReturnType<typeof setTimeout> | null = null;
let unsubscribeConnectivity: (() => void) | null = null;
const listeners = new Set<() => void>();

function target(): ConnectionBannerKind | null {
  if (!sessionOffline) return null;
  return getConnectivity().online ? 'connecting' : 'offline';
}

function publish(next: ConnectionBannerKind | null) {
  if (next === visible) return;
  visible = next;
  listeners.forEach((listener) => listener());
}

function clearRevealTimer() {
  if (revealTimer) clearTimeout(revealTimer);
  revealTimer = null;
}

function evaluate() {
  const next = target();
  if (next === null) {
    clearRevealTimer();
    publish(null);
    return;
  }
  if (visible !== null) {
    publish(next);
    return;
  }
  if (revealTimer) return;
  revealTimer = setTimeout(() => {
    revealTimer = null;
    publish(target());
  }, CONNECTION_BANNER_DELAY_MS);
}

function ensureMonitoring() {
  if (unsubscribeConnectivity) return;
  unsubscribeConnectivity = subscribeConnectivity(evaluate);
}

/** Called by the auth provider whenever the session status changes. */
export function setConnectionBannerSessionOffline(offline: boolean) {
  ensureMonitoring();
  if (offline === sessionOffline) return;
  sessionOffline = offline;
  evaluate();
}

export function getConnectionBanner(): ConnectionBannerKind | null {
  return visible;
}

function subscribe(listener: () => void) {
  ensureMonitoring();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useConnectionBannerStore(): ConnectionBannerKind | null {
  return useSyncExternalStore(subscribe, getConnectionBanner, getConnectionBanner);
}

/** Test helper: restores the initial state. */
export function resetConnectionBannerForTests() {
  clearRevealTimer();
  unsubscribeConnectivity?.();
  unsubscribeConnectivity = null;
  sessionOffline = false;
  visible = null;
  listeners.clear();
}
