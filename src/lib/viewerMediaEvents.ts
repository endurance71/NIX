import type { Dispatch, SetStateAction } from 'react';
import type { TFunction } from 'i18next';
import { trackEvent } from './telemetry';
import type { ViewerMachineAction } from './viewerMachine';
import type { ViewerError, ViewerMediaState } from './viewerScreenModel';

type ViewerMediaEventOptions = {
  t: TFunction;
  dispatchViewer: Dispatch<ViewerMachineAction>;
  setMediaState: Dispatch<SetStateAction<ViewerMediaState>>;
  setViewerError: (error: ViewerError | null) => void;
};

/** Decode outcomes reported by the slide's video / image views. */
export function createViewerMediaEventHandlers({
  t,
  dispatchViewer,
  setMediaState,
  setViewerError,
}: ViewerMediaEventOptions) {
  const onVideoReady = () => {
    trackEvent('viewer_load_stage', { stage: 'decode', status: 'success', media_type: 'video' });
    trackEvent('viewer_media_ready_ms', {
      media_type: 'video',
      status: 'success',
    });
    dispatchViewer({ type: 'ready' });
    setMediaState((current) => ({ ...current, imageReady: true, imageLoadError: null }));
  };

  const onVideoError = () => {
    trackEvent('viewer_load_stage', {
      stage: 'decode',
      status: 'failure',
      media_type: 'video',
      error_class: 'transient',
    });
    setMediaState((current) => ({
      ...current,
      imageReady: false,
      imageLoadError: t('viewer.loadVideoFailed'),
    }));
    setViewerError({
      kind: 'transient',
      message: t('viewer.playVideoFailed'),
      reason: 'video_load_failed',
    });
  };

  const onPrimaryImageLoad = () => {
    trackEvent('viewer_load_stage', { stage: 'decode', status: 'success', media_type: 'image' });
    trackEvent('viewer_media_ready_ms', {
      media_type: 'image',
      status: 'success',
    });
    dispatchViewer({ type: 'ready' });
    setMediaState((current) => ({ ...current, imageReady: true, imageLoadError: null }));
  };

  const onPrimaryImageError = (event: unknown) => {
    console.warn('expo-image load error, fallback to native image', event);
    setMediaState((current) => ({ ...current, imageReady: false, useNativeFallback: true }));
  };

  const onFallbackImageLoad = () => {
    dispatchViewer({ type: 'ready' });
    setMediaState((current) => ({ ...current, imageReady: true, imageLoadError: null }));
  };

  const onFallbackImageError = () => {
    trackEvent('viewer_load_stage', {
      stage: 'decode',
      status: 'failure',
      media_type: 'image',
      error_class: 'transient',
    });
    setMediaState((current) => ({
      ...current,
      imageReady: false,
      imageLoadError: t('viewer.loadImageFailed'),
    }));
    setViewerError({
      kind: 'transient',
      message: t('viewer.loadImageFailed'),
      reason: 'image_load_failed',
    });
  };

  return {
    onVideoReady,
    onVideoError,
    onPrimaryImageLoad,
    onPrimaryImageError,
    onFallbackImageLoad,
    onFallbackImageError,
  };
}
