import type { Dispatch, SetStateAction } from 'react';
import { unstable_batchedUpdates } from 'react-native';
import type { VideoPlayer } from 'expo-video';
import type { TFunction } from 'i18next';
import { createSignedNixUrl } from '../services/nixService';
import { loadPrivatePhoto, type PrivatePhotoLoad } from '../services/photoCacheService';
import { supabase } from './supabase';
import { nowMs, trackDuration, trackEvent } from './telemetry';
import { generateVideoThumbnailAtTime } from './videoThumbnails';
import { classifyViewerFailure } from './viewerRoute';
import {
  loadWithViewerRetry,
  takeViewerVideoPreload,
  type NixQueueItem,
  type VideoPreload,
  type ViewerError,
  type ViewerMediaState,
} from './viewerScreenModel';

type ViewerMediaLoad = {
  item: NixQueueItem;
  path: string;
  owner: string;
  signedUrlTtlSec: number;
  t: TFunction;
  /** The next-slide preload slot; a matching preload is adopted instead of loading again. */
  videoPreloadRef: { current: VideoPreload | null };
  setMediaState: Dispatch<SetStateAction<ViewerMediaState>>;
  setViewerError: (error: ViewerError | null) => void;
};

/**
 * Loads one slide's media: adopts a preloaded video player, or fetches a signed video URL / the
 * private photo (with the viewer's retry policy). The returned cleanup drops a late result.
 */
export function startViewerMediaLoad({
  item,
  path,
  owner,
  signedUrlTtlSec,
  t,
  videoPreloadRef,
  setMediaState,
  setViewerError,
}: ViewerMediaLoad): () => void {
  const isVideo = item.media_type === 'video';

  const showLoadFailure = (err: unknown) => {
    const kind = classifyViewerFailure(err);
    trackEvent('viewer_load_stage', {
      stage: 'signed_url',
      status: 'failure',
      error_class: kind,
    });
    setMediaState((current) => ({ ...current, loading: false, imageReady: false }));
    setViewerError({
      kind: kind === 'permanentMissing' ? 'permanentMissing' : 'transient',
      message:
        kind === 'permanentMissing' ? t('viewer.mediaUnavailable') : t('viewer.loadMediaFailed'),
      reason: 'signed_url_failed',
    });
  };

  let cancelled = false;
  // RN 0.88 types the bookkeeping argument as required; the reset runs as one batch, as before.
  unstable_batchedUpdates(() => {
    setViewerError(null);
    setMediaState((current) => ({
      ...current,
      // Never keep showing another nix (e.g. the seed when the queue starts elsewhere).
      ...(current.renderNix?.id !== item.id
        ? { renderNix: null, imageUrl: null, videoPlayer: null }
        : {}),
      loading: true,
      imageReady: false,
      imageLoadError: null,
      useNativeFallback: false,
      videoThumbnailOverlay: null,
      photoExpiresAt: null,
    }));
  }, undefined);
  if (isVideo && item.thumbnail_b64) {
    trackEvent('viewer_thumbnail_source', { source: 'embedded' });
  } else if (isVideo) {
    trackEvent('viewer_thumbnail_source', { source: 'missing' });
  }

  const commit = (
    signedUrl: string,
    extra: { photoExpiresAt: number | null; videoPlayer: VideoPlayer | null },
  ) => {
    setMediaState((current) => ({
      ...current,
      imageUrl: signedUrl,
      renderNix: item,
      renderOwnerId: owner,
      loading: false,
      ...extra,
    }));
    // PERF-24: an old nix without an embedded thumbnail never waits for one before playback.
    if (isVideo && !item.thumbnail_b64 && !extra.videoPlayer) {
      void generateVideoThumbnailAtTime(signedUrl, 0, { maxWidth: 720 })
        .then((thumbnail) => {
          if (cancelled || !thumbnail) return;
          setMediaState((current) =>
            current.imageReady || current.renderNix?.id !== item.id
              ? current
              : { ...current, videoThumbnailOverlay: thumbnail },
          );
        })
        .catch(() => {
          // Miniatura opcjonalna — odtwarzanie i tak ruszy po readyToPlay.
        });
    }
  };

  const preload = isVideo ? takeViewerVideoPreload(videoPreloadRef, item) : null;
  if (preload) {
    trackEvent('viewer_load_stage', { stage: 'signed_url', status: 'success', preloaded: true });
    commit(preload.uri, { photoExpiresAt: null, videoPlayer: preload.player });
    return () => {
      cancelled = true;
    };
  }

  (async () => {
    try {
      const signedUrlStartedAt = nowMs();
      trackEvent('viewer_load_stage', { stage: 'signed_url', status: 'started' });
      const { signedUrl, photo } = await loadWithViewerRetry<{
        signedUrl: string;
        photo: PrivatePhotoLoad | null;
      }>(
        async () => {
          if (isVideo) {
            return { signedUrl: await createSignedNixUrl(path, signedUrlTtlSec), photo: null };
          }
          const loaded = await loadPrivatePhoto(item.id, path, owner);
          return { signedUrl: loaded.uri, photo: loaded };
        },
        () => supabase.auth.refreshSession(),
      );
      trackEvent('viewer_load_stage', { stage: 'signed_url', status: 'success' });
      trackDuration('viewer_signed_url_ms', signedUrlStartedAt, {
        media_type: item.media_type ?? 'image',
        status: 'success',
      });
      if (cancelled) return;
      commit(signedUrl, { photoExpiresAt: photo?.expiresAt ?? null, videoPlayer: null });
      // The encrypted copy is stored in the background and authorized online once more;
      // a revoked/expired outcome hides the photo again, like the retention timer.
      photo?.persisted.then(
        (expiresAt) => {
          if (cancelled) return;
          setMediaState((current) =>
            current.renderNix?.id === item.id ? { ...current, photoExpiresAt: expiresAt } : current,
          );
        },
        (persistError: unknown) => {
          if (cancelled) return;
          console.error('Zdjęcie przestało być dostępne po zapisie w cache', persistError);
          showLoadFailure(persistError);
          setMediaState((current) => ({ ...current, imageUrl: null, photoExpiresAt: null }));
        },
      );
    } catch (err) {
      console.error('Nie udało się załadować wiadomości', err);
      trackEvent('viewer_signed_url_ms', {
        media_type: item.media_type ?? 'image',
        status: 'failure',
        error_message: err instanceof Error ? err.message : 'Unknown viewer load error',
      });
      if (!cancelled) showLoadFailure(err);
    }
  })();

  return () => {
    cancelled = true;
  };
}
