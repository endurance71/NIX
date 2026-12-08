import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react';
import { cancelAnimation, Easing, withTiming, type SharedValue } from 'react-native-reanimated';
import { configureForViewerVideo } from '../lib/audioSession';
import {
  consumeViewerPhotoTimer,
  createViewerPhotoTimer,
  viewerPhotoSlideMs,
  viewerPhotoTimerProgress,
  type ViewerPhotoTimer,
} from '../lib/viewerGestures';
import type { NixQueueItem } from '../lib/viewerScreenModel';
import { getViewerSoundOn, setViewerSoundOn } from '../lib/viewerSound';

/** Guards a stray tap right after the slide appears without making advancing feel sluggish. */
const VIEWER_TAP_GUARD_MS = 150;

/** A ref that follows `value` after each commit, for callbacks that must read the latest one. */
export function useSyncedRef<T>(value: T): RefObject<T> {
  'use no memo';
  const ref = useRef<T>(value);
  useEffect(() => {
    ref.current = value;
  }, [value]);
  return ref;
}

type ViewerTapGuardOptions = {
  imageReady: boolean;
  imageLoadError: string | null;
  loading: boolean;
  slideIndex: number;
};

/** A tap may advance only once the slide has been on screen for `VIEWER_TAP_GUARD_MS`. */
export function useViewerTapGuard({
  imageReady,
  imageLoadError,
  loading,
  slideIndex,
}: ViewerTapGuardOptions) {
  'use no memo';
  const [canDismissByTap, setCanDismissByTap] = useState(false);
  useEffect(() => {
    if (!imageReady || imageLoadError || loading) return;
    const timer = setTimeout(() => {
      setCanDismissByTap(true);
    }, VIEWER_TAP_GUARD_MS);
    return () => {
      clearTimeout(timer);
      setCanDismissByTap(false);
    };
  }, [imageReady, imageLoadError, loading, slideIndex]);
  return [canDismissByTap, setCanDismissByTap] as const;
}

type ViewerPhotoTimerOptions = {
  queueLoading: boolean;
  closing: boolean;
  queueLength: number;
  displayedNix: NixQueueItem | null;
  loading: boolean;
  imageUrl: string | null;
  imageReady: boolean;
  imageLoadError: string | null;
  segmentProgress: SharedValue<number>;
  playbackPaused: boolean;
  autoAdvance: boolean;
  closingRef: RefObject<boolean>;
  onSlideFinished: () => void;
};

/**
 * Photo slide timer. Every pause (hold, safety menu, reply field, app inactive) keeps the
 * remaining time in `photoTimerRef`, so resuming continues the bar instead of restarting it.
 */
export function useViewerPhotoTimer({
  queueLoading,
  closing,
  queueLength,
  displayedNix,
  loading,
  imageUrl,
  imageReady,
  imageLoadError,
  segmentProgress,
  playbackPaused,
  autoAdvance,
  closingRef,
  onSlideFinished,
}: ViewerPhotoTimerOptions) {
  'use no memo';
  const [restartKey, setRestartKey] = useState(0);
  const photoTimerRef = useRef<ViewerPhotoTimer | null>(null);
  const finishCurrentSlideEvent = useEffectEvent(() => {
    onSlideFinished();
  });

  useEffect(() => {
    if (queueLoading || closing || !queueLength) return;
    const nix = displayedNix;
    if (!nix?.media_path) return;
    // The video slide drives its own progress on the UI thread (ViewerNixVideo, PERF-24).
    if (nix.media_type === 'video') return;
    if (loading || !imageUrl || !imageReady || imageLoadError) {
      return () => {
        cancelAnimation(segmentProgress);
      };
    }

    const slideMs = autoAdvance ? viewerPhotoSlideMs(nix.view_duration_sec) : null;
    cancelAnimation(segmentProgress);
    if (slideMs === null) {
      // Unlimited, or manual advance for VoiceOver: the slide waits for the user.
      segmentProgress.set(1);
      return () => {
        cancelAnimation(segmentProgress);
      };
    }

    const existing = photoTimerRef.current;
    const timer =
      existing && existing.slideId === nix.id && existing.totalMs === slideMs
        ? existing
        : createViewerPhotoTimer(nix.id, slideMs);
    photoTimerRef.current = timer;
    segmentProgress.set(viewerPhotoTimerProgress(timer));
    if (playbackPaused) {
      return () => {
        cancelAnimation(segmentProgress);
      };
    }

    const startedAt = Date.now();
    segmentProgress.set(
      withTiming(0, {
        duration: timer.remainingMs,
        easing: Easing.linear,
      }),
    );
    // Dedicated JS timer to reliably advance slide, avoiding Reanimated callback races
    const advanceTimer = setTimeout(() => {
      finishCurrentSlideEvent();
    }, timer.remainingMs);

    return () => {
      clearTimeout(advanceTimer);
      cancelAnimation(segmentProgress);
      const current = photoTimerRef.current;
      // A restart clears the ref first; otherwise keep what is left for the resume.
      if (current && current.slideId === timer.slideId) {
        photoTimerRef.current = consumeViewerPhotoTimer(current, Date.now() - startedAt);
      }
    };
  }, [
    queueLoading,
    closing,
    queueLength,
    displayedNix,
    loading,
    imageUrl,
    imageReady,
    imageLoadError,
    segmentProgress,
    playbackPaused,
    autoAdvance,
    restartKey,
  ]);

  /** Left tap zone: the current slide starts over; it is not marked as viewed. */
  const restartCurrentSlide = () => {
    if (closingRef.current) return;
    photoTimerRef.current = null;
    setRestartKey((key) => key + 1);
  };

  return { restartKey, restartCurrentSlide };
}

/** Sound toggle for video slides, remembered across viewer sessions. */
export function useViewerSound(isVideoSlide: boolean) {
  'use no memo';
  const [soundOn, setSoundOn] = useState(getViewerSoundOn);
  // Muted videos mix with the user's music; only sound the user turned on takes the session.
  useEffect(() => {
    if (!isVideoSlide) return;
    void configureForViewerVideo(soundOn).catch((error: unknown) => {
      console.warn('Viewer audio session setup failed', error);
    });
  }, [isVideoSlide, soundOn]);

  const toggleSound = () => {
    const next = !soundOn;
    setViewerSoundOn(next);
    setSoundOn(next);
  };

  return { soundOn, toggleSound };
}
