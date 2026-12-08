import { useEffect, useEffectEvent, type RefObject } from 'react';
import { createSignedNixUrl } from '../services/nixService';
import { loadPrivatePhoto } from '../services/photoCacheService';
import { isSameViewerMedia } from '../lib/viewerQueue';
import type { NixQueueItem, VideoPreload } from '../lib/viewerScreenModel';
import { createViewerVideoPlayer } from '../lib/viewerVideoPlayer';

type ViewerNextSlidePrefetchOptions = {
  nextNix: NixQueueItem | null;
  ownerId: string | undefined;
  queueLoading: boolean;
  closing: boolean;
  imageReady: boolean;
  signedUrlTtlSec: number;
  videoPreloadRef: RefObject<VideoPreload | null>;
};

/**
 * Warms the next slide: a photo lands in the encrypted cache, a video gets a signed URL and a
 * buffering player in the single preload slot (PERF-21). Call it after `useViewerMediaLoader`, so
 * on advance the current slide adopts the preload first.
 */
export function useViewerNextSlidePrefetch({
  nextNix,
  ownerId,
  queueLoading,
  closing,
  imageReady,
  signedUrlTtlSec,
  videoPreloadRef,
}: ViewerNextSlidePrefetchOptions) {
  'use no memo';
  useEffect(() => {
    const path = nextNix?.media_path;
    if (!path || !ownerId || nextNix.media_type === 'video' || queueLoading || closing) return;
    void (async () => {
      try {
        const photo = await loadPrivatePhoto(nextNix.id, path, ownerId);
        // Warm the encrypted cache fully so the slide opens as a cache hit.
        await photo.persisted;
      } catch {
        // Prefetch opcjonalny — ignorujemy błędy sieci.
      }
    })();
  }, [nextNix?.id, nextNix?.media_path, nextNix?.media_type, ownerId, queueLoading, closing]);

  /** PERF-21: signed URL + buffering player for the next video, handed over when it becomes current. */
  const preloadNextVideo = useEffectEvent(() => {
    const item = nextNix;
    // Starts once the current slide shows, so it never competes with its first frame.
    if (!imageReady || closing || !ownerId) return;
    if (!item || item.media_type !== 'video' || !item.media_path) return;
    const current = videoPreloadRef.current;
    if (current && isSameViewerMedia({ id: current.nixId, media_path: current.mediaPath }, item)) {
      return;
    }
    // Bounded memory: a stale preload (queue changed under it) is released, never stacked.
    current?.player.release();
    videoPreloadRef.current = null;
    const mediaPath = item.media_path;
    const loop = item.view_duration_sec === 0;
    let cancelled = false;
    const ttlSec = signedUrlTtlSec;
    const requestedAt = Date.now();
    createSignedNixUrl(mediaPath, ttlSec)
      .then((uri) => {
        if (cancelled) return;
        videoPreloadRef.current = {
          nixId: item.id,
          mediaPath,
          uri,
          player: createViewerVideoPlayer(uri, loop),
          expiresAt: requestedAt + ttlSec * 1000,
        };
      })
      .catch(() => {
        // Preload opcjonalny — slajd pobierze własny podpisany URL.
      });
    return () => {
      cancelled = true;
    };
  });

  const nextMediaId = nextNix?.id;
  const nextMediaPath = nextNix?.media_path;
  const nextMediaType = nextNix?.media_type;
  // Declared after the current-media effect: on advance, the current slide adopts first.
  useEffect(
    () => preloadNextVideo(),
    [nextMediaId, nextMediaPath, nextMediaType, ownerId, closing, imageReady],
  );
}
