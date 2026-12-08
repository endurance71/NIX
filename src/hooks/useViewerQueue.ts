import { useEffect, useMemo, type Dispatch, type SetStateAction } from 'react';
import { useLocalSearchParams } from 'expo-router';
import type { QueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import {
  fetchInboxNixById,
  fetchUnreadInboxQueueFromSender,
  flushCleanupQueue,
} from '../services/nixService';
import { clearMediaMemoryCache } from '../lib/mediaCache';
import { trackEvent } from '../lib/telemetry';
import { normalizeViewerScreenParams } from '../lib/viewerScreenParams';
import { orderViewerQueueFromSeed, toViewerQueueItem } from '../lib/viewerQueue';
import type { ViewerMachineAction } from '../lib/viewerMachine';
import {
  viewerErrorAction,
  viewerSeedItem,
  type NixQueueItem,
  type ViewerError,
  type ViewerQueueState,
} from '../lib/viewerScreenModel';

function useViewerSeed({
  paramId,
  paramPath,
  paramViewDurationSec,
  paramMediaType,
  paramPlaybackDurationMs,
  paramThumbnailB64,
}: ReturnType<typeof normalizeViewerScreenParams>) {
  return useMemo<NixQueueItem | null>(
    () =>
      viewerSeedItem({
        paramId,
        paramPath,
        paramViewDurationSec,
        paramMediaType,
        paramPlaybackDurationMs,
        paramThumbnailB64,
      }),
    [
      paramId,
      paramPath,
      paramViewDurationSec,
      paramMediaType,
      paramPlaybackDurationMs,
      paramThumbnailB64,
    ],
  );
}

/** Normalized viewer route params plus the slide they carry (the seed). */
export function useViewerRouteParams() {
  'use no memo';
  const raw = useLocalSearchParams<{
    id?: string;
    path?: string;
    senderId?: string;
    viewDurationSec?: string;
    mediaType?: string;
    playbackDurationMs?: string;
    thumbnailB64?: string;
    isReplay?: string;
  }>();
  const params = normalizeViewerScreenParams(raw);
  const seedItem = useViewerSeed(params);
  return { ...params, seedItem };
}

type ViewerQueueLoad = {
  paramSenderId: string | undefined;
  paramId: string | undefined;
  paramIsReplay: boolean;
  seedItem: NixQueueItem | null;
  t: TFunction;
  isCancelled: () => boolean;
  setQueueState: Dispatch<SetStateAction<ViewerQueueState>>;
  dispatchViewer: Dispatch<ViewerMachineAction>;
};

async function loadViewerQueue({
  paramSenderId,
  paramId,
  paramIsReplay,
  seedItem,
  t,
  isCancelled,
  setQueueState,
  dispatchViewer,
}: ViewerQueueLoad) {
  const setViewerError = (error: ViewerError | null) => dispatchViewer(viewerErrorAction(error));
  trackEvent('viewer_load_stage', { stage: 'queue', status: 'started' });
  setViewerError(null);
  if (paramIsReplay && paramId) {
    try {
      const nix = await fetchInboxNixById(paramId);
      if (isCancelled()) return;
      const mappedQueue = [toViewerQueueItem(nix)];
      setQueueState((current) => ({ ...current, queue: mappedQueue, queueLoading: false }));
      trackEvent('viewer_load_stage', { stage: 'queue', status: 'success', mode: 'replay' });
    } catch (err) {
      console.error('Nie udało się pobrać nixa do replay', err);
      if (!isCancelled()) {
        setQueueState((current) => ({ ...current, queueLoading: false }));
        if (!seedItem)
          setViewerError({
            kind: 'transient',
            message: t('viewer.fetchMediaFailed'),
            reason: 'queue_replay_failed',
          });
      }
      trackEvent('viewer_load_stage', {
        stage: 'queue',
        status: 'failure',
        error_class: 'transient',
      });
    }
    return;
  }

  if (paramSenderId) {
    try {
      const nixes = await fetchUnreadInboxQueueFromSender(paramSenderId);
      if (isCancelled()) return;
      if (nixes.length === 0) {
        setQueueState((current) => ({ ...current, queueLoading: false }));
        if (!seedItem)
          setViewerError({
            kind: 'permanentMissing',
            message: t('viewer.mediaUnavailable'),
            reason: 'empty_queue',
          });
        return;
      }
      // Opened from a chat on a later unread NiX: that one plays first (seed), then the rest.
      const mappedQueue = orderViewerQueueFromSeed(nixes.map(toViewerQueueItem), paramId);

      setQueueState((current) => ({ ...current, queue: mappedQueue, queueLoading: false }));
      trackEvent('viewer_load_stage', { stage: 'queue', status: 'success', mode: 'inbox' });
    } catch (err) {
      console.error('Nie udało się pobrać kolejki nixów', err);
      if (!isCancelled()) {
        setQueueState((current) => ({ ...current, queueLoading: false }));
        if (!seedItem)
          setViewerError({
            kind: 'transient',
            message: t('viewer.fetchMessageFailed'),
            reason: 'queue_fetch_failed',
          });
      }
      trackEvent('viewer_load_stage', {
        stage: 'queue',
        status: 'failure',
        error_class: 'transient',
      });
    }
    return;
  }

  if (seedItem) {
    setQueueState((current) => ({
      ...current,
      queue: [seedItem],
      queueLoading: false,
    }));
    trackEvent('viewer_load_stage', { stage: 'queue', status: 'success', mode: 'seed' });
    return;
  }

  setQueueState((current) => ({ ...current, queueLoading: false }));
  setViewerError({
    kind: 'permanentMissing',
    message: t('viewer.invalidMediaLink'),
    reason: 'missing_params',
  });
  trackEvent('viewer_load_stage', {
    stage: 'queue',
    status: 'failure',
    error_class: 'permanentMissing',
  });
}

type ViewerQueueLoaderOptions = Omit<ViewerQueueLoad, 'isCancelled'> & { queueRetryKey: number };

/**
 * Loads the queue: the replayed NiX, the sender's unread NiX-es, or just the route seed.
 * `setQueueState` and `dispatchViewer` must be the stable setters from useState / useReducer.
 */
export function useViewerQueueLoader({
  paramSenderId,
  paramId,
  paramIsReplay,
  queueRetryKey,
  seedItem,
  t,
  setQueueState,
  dispatchViewer,
}: ViewerQueueLoaderOptions) {
  'use no memo';
  useEffect(() => {
    let cancelled = false;
    void loadViewerQueue({
      paramSenderId,
      paramId,
      paramIsReplay,
      seedItem,
      t,
      isCancelled: () => cancelled,
      setQueueState,
      dispatchViewer,
    });
    return () => {
      cancelled = true;
    };
  }, [
    paramSenderId,
    paramId,
    paramIsReplay,
    queueRetryKey,
    seedItem,
    t,
    setQueueState,
    dispatchViewer,
  ]);
}

/** Syncs pending cleanup on open; drops decoded media from memory when the viewer goes away. */
export function useViewerMediaCacheLifecycle(queryClient: QueryClient) {
  'use no memo';
  useEffect(() => {
    flushCleanupQueue().catch((err) => {
      console.warn('Nie udało się zsynchronizować kolejki cleanup', err);
    });

    return () => {
      void clearMediaMemoryCache();
    };
  }, [queryClient]);
}
