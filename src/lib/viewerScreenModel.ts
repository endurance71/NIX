import type { TFunction } from 'i18next';
import type { VideoPlayer, VideoThumbnail } from 'expo-video';
import type { ViewerMachineAction, ViewerMachineError, ViewerMachineState } from './viewerMachine';
import { formatViewerRelativeTime } from './viewerPresentation';
import { isSameViewerMedia, type ViewerQueueItem } from './viewerQueue';
import { classifyViewerFailure, type ViewerFailureKind } from './viewerRoute';

/** One slide of the NiX viewer queue. */
export type NixQueueItem = ViewerQueueItem;

export type ViewerError = ViewerMachineError & {
  kind: Exclude<ViewerFailureKind, 'unauthorized'>;
};

/** Showing an error fails the viewer machine; clearing it (null) starts loading again. */
export function viewerErrorAction(error: ViewerError | null): ViewerMachineAction {
  return error ? { type: 'fail', error } : { type: 'load' };
}

export type ViewerLeaveReason =
  | 'explicit_back'
  | 'close_button'
  | 'swipe_down'
  | 'accessibility_escape'
  | 'reply_with_nix';

export type ViewerSender = {
  name: string | null;
  avatarUrl: string | null;
  avatarPath: string | null;
  avatarEmoji: string | null;
  fallbackInitial: string | null;
  timeLabel: string | null;
};

export type ViewerQueueState = {
  queueLoading: boolean;
  queue: NixQueueItem[];
  slideIndex: number;
  closing: boolean;
};

export type ViewerMediaState = {
  renderNix: NixQueueItem | null;
  imageUrl: string | null;
  loading: boolean;
  imageReady: boolean;
  imageLoadError: string | null;
  useNativeFallback: boolean;
  videoThumbnailOverlay: VideoThumbnail | null;
  videoPlayer: VideoPlayer | null;
  photoExpiresAt: number | null;
  renderOwnerId: string | null;
};

export const INITIAL_VIEWER_MEDIA_STATE: ViewerMediaState = {
  renderNix: null,
  imageUrl: null,
  loading: true,
  imageReady: false,
  imageLoadError: null,
  useNativeFallback: false,
  videoThumbnailOverlay: null,
  videoPlayer: null,
  photoExpiresAt: null,
  renderOwnerId: null,
};

export function initialViewerQueueState(seedItem: NixQueueItem | null): ViewerQueueState {
  return {
    queueLoading: true,
    queue: seedItem ? [seedItem] : [],
    slideIndex: 0,
    closing: false,
  };
}

type ViewerSeedParams = {
  paramId: string | null | undefined;
  paramPath: string | null | undefined;
  paramViewDurationSec: number;
  paramMediaType: string;
  paramPlaybackDurationMs: number | null;
  paramThumbnailB64: string | null;
};

/** The slide carried by the route params, shown before the sender's queue arrives. */
export function viewerSeedItem({
  paramId,
  paramPath,
  paramViewDurationSec,
  paramMediaType,
  paramPlaybackDurationMs,
  paramThumbnailB64,
}: ViewerSeedParams): NixQueueItem | null {
  return paramId && paramPath
    ? {
        id: paramId,
        media_path: paramPath,
        view_duration_sec: paramViewDurationSec,
        media_type: paramMediaType,
        playback_duration_ms: paramPlaybackDurationMs,
        thumbnail_b64: paramThumbnailB64,
      }
    : null;
}

/** A next-slide video prepared ahead (PERF-21): signed URL plus a buffering player. */
export type VideoPreload = {
  nixId: string;
  mediaPath: string;
  uri: string;
  player: VideoPlayer;
  /** When the signed URL stops working; an older preload would fail on later byte ranges. */
  expiresAt: number;
};

/** Margin before the signed URL expiry within which a preload is no longer adopted. */
const VIDEO_PRELOAD_EXPIRY_MARGIN_MS = 30_000;

/**
 * Hands over the preload slot's player when it is for `item`. The slot is emptied either way once
 * it matches; a preload whose URL is about to expire is released and the slide loads fresh.
 */
export function takeViewerVideoPreload(
  slot: { current: VideoPreload | null },
  item: NixQueueItem,
  now: number = Date.now(),
): VideoPreload | null {
  const preload = slot.current;
  if (!preload || !isSameViewerMedia({ id: preload.nixId, media_path: preload.mediaPath }, item)) {
    return null;
  }
  slot.current = null;
  // The user may have lingered (paused, long slide) past the URL's TTL: load the slide fresh.
  if (now >= preload.expiresAt - VIDEO_PRELOAD_EXPIRY_MARGIN_MS) {
    preload.player.release();
    return null;
  }
  return preload;
}

/** Signed URL lifetime that covers the whole queue: videos by length, photos by view time. */
export function viewerSignedUrlTtlSec(queue: readonly NixQueueItem[]): number {
  const totalViewSec = queue.reduce((acc, s) => {
    if (s.media_type === 'video' && typeof s.playback_duration_ms === 'number') {
      return acc + s.playback_duration_ms / 1000;
    }
    return acc + (s.view_duration_sec ?? 5);
  }, 0);
  return Math.min(600, 90 + totalViewSec);
}

/**
 * While the queue loads, only the seed's media can fail; that error waits for the queue, which
 * may start with another nix (queue failures clear `queueLoading` together with their error).
 */
export function isViewerBootLoading({
  capturePolicyPending,
  viewerStatus,
  queueLoading,
  queueLength,
  closing,
  viewerError,
}: {
  capturePolicyPending: boolean;
  viewerStatus: ViewerMachineState['status'];
  queueLoading: boolean;
  queueLength: number;
  closing: boolean;
  viewerError: ViewerError | null;
}): boolean {
  return (
    capturePolicyPending ||
    viewerStatus === 'booting' ||
    queueLoading ||
    (!queueLength && !closing && !viewerError)
  );
}

/** Video slides loop when unlimited or while advancing is manual. */
export function viewerVideoLoop(
  displayedNix: Pick<NixQueueItem, 'view_duration_sec'> | null,
  autoAdvance: boolean,
): boolean {
  return (displayedNix?.view_duration_sec ?? 5) === 0 || !autoAdvance;
}

type ViewerSenderProfile = {
  username?: string | null;
  display_name?: string | null;
  avatar_storage_path?: string | null;
  avatar_emoji?: string | null;
};

/** Header data for the sender; null when the viewer was opened without one. */
export function buildViewerSender({
  senderId,
  senderName,
  senderProfile,
  avatarUrls,
  createdAt,
  openedAtMs,
  t,
}: {
  senderId: string | null | undefined;
  senderName: string | null;
  senderProfile: ViewerSenderProfile | null;
  avatarUrls: Readonly<Record<string, string | undefined>>;
  createdAt: string | null | undefined;
  openedAtMs: number;
  t: TFunction;
}): ViewerSender | null {
  if (!senderId) return null;
  const avatarPath = senderProfile?.avatar_storage_path ?? null;
  return {
    name: senderName,
    avatarUrl: avatarPath ? (avatarUrls[avatarPath] ?? null) : null,
    avatarPath,
    avatarEmoji: senderProfile?.avatar_emoji ?? null,
    fallbackInitial: senderProfile?.display_name ?? senderProfile?.username ?? null,
    timeLabel: formatViewerRelativeTime(createdAt, openedAtMs, t),
  };
}

/**
 * Runs `load` with the viewer's retry policy: one session refresh after an unauthorized failure
 * and one more attempt after a transient one. Anything else, or a failed refresh, is thrown.
 */
export async function loadWithViewerRetry<T>(
  load: () => Promise<T>,
  refreshSession: () => Promise<{ error: unknown }>,
): Promise<T> {
  let refreshedSession = false;
  let transientRetries = 0;
  while (true) {
    try {
      return await load();
    } catch (loadError) {
      const failureKind = classifyViewerFailure(loadError);
      if (failureKind === 'unauthorized' && !refreshedSession) {
        refreshedSession = true;
        const { error: refreshError } = await refreshSession();
        if (refreshError) throw refreshError;
        continue;
      }
      if (failureKind === 'transient' && transientRetries < 1) {
        transientRetries += 1;
        continue;
      }
      throw loadError;
    }
  }
}
