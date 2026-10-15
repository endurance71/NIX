import type { CapturePolicy } from '../services/capturePolicyService';
import { queryKeys } from './queryKeys';

export function resolveCapturePolicyForFriend(
  policies: Record<string, CapturePolicy>,
  friendId: string
): CapturePolicy {
  return policies[friendId] ?? 'deny';
}

export function shouldBlockCapture(policy: CapturePolicy): boolean {
  return policy !== 'allow';
}

/**
 * The viewer's "did this sender allow me to capture?" query. The sender changes it on their own
 * phone, so every viewer opening asks the server again (no cached answer survives the viewer):
 * a stale `deny` would cover an allowed NiX with the black recording block, a stale `allow`
 * would leave a revoked one unprotected. The viewer stays in its loading state until it resolves.
 */
export function viewerCapturePolicyQueryOptions(
  senderId: string | null,
  fetchPolicy: (senderId: string) => Promise<CapturePolicy>,
) {
  return {
    queryKey: queryKeys.capturePolicyForSender(senderId),
    queryFn: async (): Promise<CapturePolicy> => (senderId ? fetchPolicy(senderId) : 'deny'),
    staleTime: 0,
    gcTime: 0,
  };
}
