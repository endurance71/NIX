import { useAuth } from './useAuth';
import { useConnectionBannerStore, type ConnectionBannerKind } from '../lib/connectionBanner';

/**
 * The connection banner to show right now, or null. Delayed on the way in (see
 * `connectionBanner.ts`); gated by the session status as well, so it never outlives an online
 * session for even a frame.
 */
export function useConnectionBanner(): ConnectionBannerKind | null {
  const { isOfflineAuthenticated } = useAuth();
  const banner = useConnectionBannerStore();
  return isOfflineAuthenticated ? banner : null;
}
