import { useEffect, useEffectEvent, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { VideoPlayer } from 'expo-video';
import type { TFunction } from 'i18next';
import { encryptedPhotoCache } from '../lib/encryptedPhotoCache';
import { startViewerMediaLoad } from '../lib/viewerMediaLoad';
import type {
  NixQueueItem,
  VideoPreload,
  ViewerError,
  ViewerMediaState,
} from '../lib/viewerScreenModel';

type ViewerMediaLoaderOptions = {
  currentNix: NixQueueItem | null;
  ownerId: string | undefined;
  closing: boolean;
  mediaRetryKey: number;
  signedUrlTtlSec: number;
  videoPlayer: VideoPlayer | null;
  photoExpiresAt: number | null;
  appState: string;
  t: TFunction;
  setMediaState: Dispatch<SetStateAction<ViewerMediaState>>;
  setViewerError: (error: ViewerError | null) => void;
};

/**
 * Loads the current slide's media, releases players nobody renders, and hides a photo once its
 * retention runs out. Returns the single detached preload slot (PERF-21) that
 * `useViewerNextSlidePrefetch` fills and the next load adopts.
 */
export function useViewerMediaLoader({
  currentNix,
  ownerId,
  closing,
  mediaRetryKey,
  signedUrlTtlSec,
  videoPlayer,
  photoExpiresAt,
  appState,
  t,
  setMediaState,
  setViewerError,
}: ViewerMediaLoaderOptions): RefObject<VideoPreload | null> {
  'use no memo';
  // PERF-21: at most one detached player, for the next slide; adopted players live in mediaState.
  const videoPreloadRef = useRef<VideoPreload | null>(null);

  // Effect events: the parent's setters never restart the retention timer.
  const updateMedia = useEffectEvent((update: SetStateAction<ViewerMediaState>) => {
    setMediaState(update);
  });
  const updateError = useEffectEvent((error: ViewerError | null) => {
    setViewerError(error);
  });

  /**
   * PERF-19: runs for the route seed while the queue is still loading. Keyed by media identity, so
   * the fetched copy of the same nix does not restart the load; a different first item does.
   */
  const loadCurrentMedia = useEffectEvent(() => {
    const item = currentNix;
    const path = item?.media_path;
    if (!item || !path || !ownerId || closing) return;
    return startViewerMediaLoad({
      item,
      path,
      owner: ownerId,
      signedUrlTtlSec,
      t,
      videoPreloadRef,
      setMediaState,
      setViewerError,
    });
  });

  const currentMediaId = currentNix?.id;
  const currentMediaPath = currentNix?.media_path;
  const currentMediaType = currentNix?.media_type;
  useEffect(
    () => loadCurrentMedia(),
    [currentMediaId, currentMediaPath, currentMediaType, closing, mediaRetryKey, ownerId],
  );

  // Adopted (preloaded) players are released once nothing renders them anymore.
  useEffect(() => {
    if (!videoPlayer) return;
    return () => videoPlayer.release();
  }, [videoPlayer]);

  useEffect(
    () => () => {
      videoPreloadRef.current?.player.release();
      videoPreloadRef.current = null;
    },
    [],
  );

  useEffect(() => {
    if (!photoExpiresAt || !currentMediaId || !ownerId) return;
    const nixId = currentMediaId;
    const expire = () => {
      void encryptedPhotoCache.remove(ownerId, nixId).catch(() => {});
      updateMedia((current) => ({ ...current, imageUrl: null, imageReady: false }));
      updateError({
        kind: 'permanentMissing',
        message: t('viewer.mediaExpired'),
        reason: 'photo_retention_expired',
      });
    };
    const timer = setTimeout(expire, Math.max(0, photoExpiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [photoExpiresAt, currentMediaId, ownerId, appState, t]);

  return videoPreloadRef;
}
