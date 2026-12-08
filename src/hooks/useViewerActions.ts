import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { router } from 'expo-router';
import { runWithFinally } from '../lib/runWithFinally';
import { saveRemoteMediaToGallery } from '../lib/saveMediaToGalleryAction';
import { trackEvent } from '../lib/telemetry';
import type { ViewerMachineAction } from '../lib/viewerMachine';
import { replyWithNixHref } from '../lib/viewerReactions';
import type {
  NixQueueItem,
  ViewerError,
  ViewerLeaveReason,
  ViewerMediaState,
} from '../lib/viewerScreenModel';

type ViewerRetryOptions = {
  queueLength: number;
  setViewerError: (error: ViewerError | null) => void;
  setMediaState: Dispatch<SetStateAction<ViewerMediaState>>;
};

/** Retry after a failure: reloads the queue when there is none yet, otherwise the current media. */
export function useViewerRetry({ queueLength, setViewerError, setMediaState }: ViewerRetryOptions) {
  'use no memo';
  const [queueRetryKey, setQueueRetryKey] = useState(0);
  const [mediaRetryKey, setMediaRetryKey] = useState(0);

  const retryViewer = () => {
    setViewerError(null);
    setMediaState((current) => ({
      ...current,
      imageLoadError: null,
      loading: true,
      useNativeFallback: false,
    }));
    if (queueLength === 0) setQueueRetryKey((value) => value + 1);
    else setMediaRetryKey((value) => value + 1);
  };

  return { queueRetryKey, mediaRetryKey, retryViewer };
}

type ViewerExitOptions = {
  senderId: string | undefined;
  viewerError: ViewerError | null;
  currentNix: NixQueueItem | null;
  setUserPaused: (paused: boolean) => void;
  skipUnplayableSlide: (reason: string) => void;
  dispatchViewer: Dispatch<ViewerMachineAction>;
};

/** Every way out of the viewer: back / close / swipe, reply with a NiX, skip missing media. */
export function useViewerExitActions({
  senderId,
  viewerError,
  currentNix,
  setUserPaused,
  skipUnplayableSlide,
  dispatchViewer,
}: ViewerExitOptions) {
  'use no memo';
  const leavingRef = useRef(false);
  const leaveViewer = (reason: ViewerLeaveReason = 'explicit_back') => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    trackEvent('viewer_close_reason', { reason });
    dispatchViewer({ type: 'close' });
    router.back();
  };

  const replyWithNix = () => {
    if (!senderId || leavingRef.current) return;
    leavingRef.current = true;
    // Playback stops at once; the viewer then closes like any other exit.
    setUserPaused(true);
    trackEvent('viewer_close_reason', { reason: 'reply_with_nix' satisfies ViewerLeaveReason });
    dispatchViewer({ type: 'close' });
    router.dismissTo(replyWithNixHref(senderId));
  };

  const skipUnavailable = () => {
    if (viewerError?.kind !== 'permanentMissing' || !currentNix) return;
    trackEvent('viewer_close_reason', { reason: 'explicit_skip_missing' });
    skipUnplayableSlide(viewerError.reason);
  };

  return { leaveViewer, replyWithNix, skipUnavailable };
}

type ViewerSaveOptions = {
  canSaveToGallery: boolean;
  imageUrl: string | null;
  closing: boolean;
  displayedNix: NixQueueItem | null;
};

/** Saves the slide on screen to Photos (only when the sender's capture policy allows it). */
export function useViewerSaveToGallery({
  canSaveToGallery,
  imageUrl,
  closing,
  displayedNix,
}: ViewerSaveOptions) {
  'use no memo';
  const [isSavingToGallery, setIsSavingToGallery] = useState(false);

  const saveToGallery = () => {
    if (!canSaveToGallery || isSavingToGallery || !imageUrl || closing) return;
    const mediaType = displayedNix?.media_type === 'video' ? 'video' : 'image';
    const extHint = mediaType === 'video' ? 'mp4' : 'jpg';
    setIsSavingToGallery(true);
    void runWithFinally(
      () =>
        saveRemoteMediaToGallery({
          source: 'viewer',
          remoteUri: imageUrl,
          mediaType,
          extHint,
        }),
      () => setIsSavingToGallery(false),
    );
  };

  return { isSavingToGallery, saveToGallery };
}
