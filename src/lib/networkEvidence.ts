/**
 * Proof that our backend answered, taken from real Supabase traffic. Any HTTP response (even an
 * error status) means the network works, which outranks a failed reachability probe.
 *
 * Deliberately dependency-free: `supabase.ts` reports here and `connectivity.ts` reads it, without
 * either importing the other.
 */
let lastServerResponseAt = 0;
const listeners = new Set<() => void>();

export function reportServerResponse(now = Date.now()) {
  lastServerResponseAt = now;
  listeners.forEach((listener) => listener());
}

export function getLastServerResponseAt() {
  return lastServerResponseAt;
}

export function subscribeServerResponse(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test helper: restores the initial state. */
export function resetNetworkEvidenceForTests() {
  lastServerResponseAt = 0;
  listeners.clear();
}
