import { useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { router } from 'expo-router';
import type { QueryClient } from '@tanstack/react-query';
import { cancelAnimation, type SharedValue } from 'react-native-reanimated';
import { encryptedPhotoCache } from '../lib/encryptedPhotoCache';
import { selection } from '../lib/haptics';
import { markInboxNixUnplayableInCache, markInboxNixViewedInCache } from '../lib/inboxQuery';
import { queryKeys } from '../lib/queryKeys';
import { trackEvent } from '../lib/telemetry';
import type { ViewerMachineAction } from '../lib/viewerMachine';
import type {
  NixQueueItem,
  ViewerMediaState,
  ViewerQueueState,
} from '../lib/viewerScreenModel';
import { markViewerSlideUnplayable, markViewerSlideViewed } from '../lib/viewerSlideActions';

type ViewerSlideNavigationOptions = {
  queueRef: RefObject<NixQueueItem[]>;
  slideIndexRef: RefObject<number>;
  closingRef: RefObject<boolean>;
  segmentProgress: SharedValue<number>;
  queryClient: QueryClient;
  paramIsReplay: boolean;
  ownerId: string | undefined;
  setQueueState: Dispatch<SetStateAction<ViewerQueueState>>;
  setMediaState: Dispatch<SetStateAction<ViewerMediaState>>;
  setCanDismissByTap: (canDismiss: boolean) => void;
  dispatchViewer: Dispatch<ViewerMachineAction>;
};

/**
 * Ends the slide on screen (viewed, or unplayable) exactly once, then moves to the next one or
 * closes the viewer after the last.
 */
export function useViewerSlideNavigation({
  queueRef,
  slideIndexRef,
  closingRef,
  segmentProgress,
  queryClient,
  paramIsReplay,
  ownerId,
  setQueueState,
  setMediaState,
  setCanDismissByTap,
  dispatchViewer,
}: ViewerSlideNavigationOptions) {
  'use no memo';
  const lastFinishedSlideIdRef = useRef<string | null>(null);

  const finishCurrentSlide = () => {
    if (closingRef.current) return;
    const item = queueRef.current[slideIndexRef.current];
    if (!item) return;
    if (lastFinishedSlideIdRef.current === item.id) return;
    lastFinishedSlideIdRef.current = item.id;

    cancelAnimation(segmentProgress);
    segmentProgress.set(1);

    markInboxNixViewedInCache(queryClient, item.id);
    if (paramIsReplay && ownerId) void encryptedPhotoCache.remove(ownerId, item.id).catch(() => {});
    void markViewerSlideViewed(item, paramIsReplay ? 'replayed' : 'viewed', () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.inboxNixesBundle });
    });

    advanceAfterCurrentSlide();
  };

  /** Load/media failure — do not treat as a successful open (no replay window). */
  const skipUnplayableSlide = (reason: string) => {
    if (closingRef.current) return;
    const item = queueRef.current[slideIndexRef.current];
    if (!item) return;
    if (lastFinishedSlideIdRef.current === item.id) return;
    lastFinishedSlideIdRef.current = item.id;

    cancelAnimation(segmentProgress);
    segmentProgress.set(1);

    markInboxNixUnplayableInCache(queryClient, item.id);
    if (ownerId) void encryptedPhotoCache.remove(ownerId, item.id).catch(() => {});
    void markViewerSlideUnplayable(item, reason, () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.inboxNixesBundle });
    });

    advanceAfterCurrentSlide();
  };

  const advanceAfterCurrentSlide = () => {
    if (slideIndexRef.current < queueRef.current.length - 1) {
      setQueueState((current) => ({ ...current, slideIndex: current.slideIndex + 1 }));
      setMediaState((current) => ({
        ...current,
        renderNix: null,
        imageUrl: null,
        loading: true,
        imageReady: false,
        imageLoadError: null,
        useNativeFallback: false,
        videoThumbnailOverlay: null,
        videoPlayer: null,
      }));
      setCanDismissByTap(false);
    } else {
      trackEvent('viewer_close_reason', { reason: 'completed_last_item' });
      dispatchViewer({ type: 'close' });
      setQueueState((current) => ({ ...current, closing: true }));
      router.back();
    }
  };

  // Haptics only for the user's own tap; auto-advance and video end stay silent.
  const handleNextTap = () => {
    if (slideIndexRef.current < queueRef.current.length - 1) selection();
    finishCurrentSlide();
  };

  return { finishCurrentSlide, skipUnplayableSlide, handleNextTap };
}
