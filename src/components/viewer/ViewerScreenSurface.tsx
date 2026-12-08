import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Keyboard, Text, View, useWindowDimensions } from 'react-native';
import { Image as ExpoImage } from 'expo-image';
import { StatusBar } from 'expo-status-bar';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, { FadeIn } from 'react-native-reanimated';
import { ViewerReactionPop, type ViewerReactionPopState } from './ViewerReactionPop';
import { useViewerScreen, type ViewerScreenViewModel } from '../../hooks/useViewerScreen';
import { useStableHandler } from '../../hooks/useStableHandler';
import { ViewerNixVideo } from './ViewerNixVideo';
import { ViewerChrome } from './ViewerChrome';
import { useViewerGestures } from './useViewerGestures';
import { useViewerA11yActions } from './useViewerA11yActions';
import { NativeMediaActions } from '../ui/native-media-actions';
import { mediaContentFit } from '../../lib/mediaPresentation';
import { selection } from '../../lib/haptics';
import type { MessageReactionEmoji } from '../../types/database.types';
import type { ViewerTapZone } from '../../lib/viewerGestures';
import { duration, useMotionEnabled } from '../../theme/motion';

/** Fast loads never flash a spinner. */
const VIEWER_SPINNER_DELAY_MS = 300;

type MeasuredImage = { uri: string | null; width?: number; height?: number };
type ReadyFrame = { uri: string; slideIndex: number; fit: 'contain' | 'cover' };

function useDelayedFlag(active: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => {
      clearTimeout(timer);
      setShown(false);
    };
  }, [active, delayMs]);
  return active && shown;
}

function ViewerSpinner({ vm, active }: { vm: ViewerScreenViewModel; active: boolean }) {
  const { t } = useTranslation();
  const visible = useDelayedFlag(active, VIEWER_SPINNER_DELAY_MS);
  if (!visible) return null;
  return (
    <View style={vm.styles.loadingOverlay} pointerEvents="none">
      <ActivityIndicator color={vm.colors.cameraControlTint} accessibilityLabel={t('viewer.loading')} />
    </View>
  );
}

/**
 * PERF-20: the embedded/generated poster stays over the VideoView until its first frame renders,
 * so the signed URL → readyToPlay gap is never a black frame. One stable layer for both phases.
 */
function ViewerVideoSlide({ vm }: { vm: ViewerScreenViewModel }) {
  const [firstFrameKey, setFirstFrameKey] = useState<string | null>(null);
  const nix = vm.displayedNix;
  const videoKey = nix && vm.imageUrl ? `${nix.id}-${vm.imageUrl}` : null;
  const posterSource = vm.videoThumbnailOverlay ?? (vm.videoPosterUri ? { uri: vm.videoPosterUri } : null);
  const showPoster = Boolean(posterSource) && (videoKey === null || firstFrameKey !== videoKey);
  return (
    <View style={vm.styles.imageContainer}>
      {nix && vm.imageUrl && videoKey ? (
        <ViewerNixVideo
          key={videoKey}
          uri={vm.imageUrl}
          player={vm.videoPlayer}
          onReady={vm.onVideoReady}
          onError={vm.onVideoError}
          onPlayToEnd={vm.finishCurrentSlide}
          onFirstFrame={() => setFirstFrameKey(videoKey)}
          progress={vm.segmentProgress}
          paused={vm.playbackPaused}
          loop={vm.videoLoop}
          muted={!vm.soundOn}
          restartKey={vm.restartKey}
          style={vm.styles.image}
        />
      ) : null}
      {showPoster && posterSource ? (
        <View style={vm.styles.videoPosterLayer} pointerEvents="none">
          <ExpoImage
            source={posterSource}
            style={vm.styles.image}
            contentFit="cover"
            cachePolicy="memory"
          />
        </View>
      ) : null}
    </View>
  );
}

function ViewerPhotoSlide({ vm, motionEnabled }: { vm: ViewerScreenViewModel; motionEnabled: boolean }) {
  const [measuredImage, setMeasuredImage] = useState<MeasuredImage>({ uri: null });
  // The previous photo stays under the next one until it is ready: no black frame between slides.
  const [lastReady, setLastReady] = useState<ReadyFrame | null>(null);
  const imageDimensions = measuredImage.uri === vm.imageUrl ? measuredImage : {};
  const imageFit = mediaContentFit(imageDimensions);
  const heldUri =
    !vm.imageReady &&
    !vm.viewerError &&
    lastReady &&
    lastReady.uri !== vm.imageUrl &&
    lastReady.slideIndex === vm.slideIndex - 1
      ? lastReady.uri
      : null;

  const markReady = (uri: string, event: { source: { width: number; height: number } }) => {
    const { width, height } = event.source;
    setMeasuredImage({ uri, width, height });
    setLastReady({ uri, slideIndex: vm.slideIndex, fit: mediaContentFit({ width, height }) });
  };

  // One keyed list, so the current image survives as the held frame without reloading.
  const frames: { uri: string; held: boolean }[] = [];
  if (heldUri) frames.push({ uri: heldUri, held: true });
  if (vm.imageUrl) frames.push({ uri: vm.imageUrl, held: false });
  if (frames.length === 0) return null;

  return (
    <View style={vm.styles.imageContainer}>
      {frames.map(({ uri, held }) => {
        if (held) {
          // Same element type and key as when it was current, so React keeps the decoded image.
          return (
            <ExpoImage
              key={uri}
              source={{ uri }}
              style={vm.styles.heldFrame}
              contentFit={lastReady?.fit ?? 'cover'}
              cachePolicy="none"
            />
          );
        }
        return vm.useNativeFallback ? (
          <ExpoImage
            key={`${uri}-fallback`}
            source={{ uri }}
            cachePolicy="none"
            style={vm.styles.heldFrame}
            contentFit={imageFit}
            onLoad={(event) => {
              markReady(uri, event);
              vm.onFallbackImageLoad();
            }}
            onError={vm.onFallbackImageError}
          />
        ) : (
          <ExpoImage
            key={uri}
            source={{ uri }}
            style={vm.styles.heldFrame}
            contentFit={imageFit}
            // Over a held frame the swap is instant; from black it fades in.
            transition={motionEnabled && !heldUri ? duration.fast : 0}
            cachePolicy="none"
            onLoad={(event) => {
              markReady(uri, event);
              vm.onPrimaryImageLoad();
            }}
            onError={vm.onPrimaryImageError}
          />
        );
      })}
    </View>
  );
}

function ViewerMedia({ vm, motionEnabled }: { vm: ViewerScreenViewModel; motionEnabled: boolean }) {
  const isVideo = (vm.displayedNix ?? vm.currentNix)?.media_type === 'video';
  return isVideo ? <ViewerVideoSlide vm={vm} /> : <ViewerPhotoSlide vm={vm} motionEnabled={motionEnabled} />;
}

function ViewerErrorOverlay({ vm }: { vm: ViewerScreenViewModel }) {
  const { t } = useTranslation();
  if (!vm.viewerError) return null;
  const actions = [
    ...(vm.viewerError.kind === 'transient'
      ? [{ key: 'retry', label: t('common.retry'), accessibilityLabel: t('common.retry'), onPress: vm.retryViewer }]
      : []),
    ...(vm.viewerError.kind === 'permanentMissing' && vm.currentNix
      ? [
          {
            key: 'skip',
            label: t('viewer.skip'),
            accessibilityLabel: t('viewer.skipUnavailable'),
            onPress: vm.skipUnavailable,
          },
        ]
      : []),
    {
      key: 'back',
      label: t('viewer.back'),
      accessibilityLabel: t('viewer.back'),
      onPress: () => vm.leaveViewer('explicit_back'),
    },
  ];
  return (
    <View style={vm.styles.errorOverlay} accessibilityViewIsModal>
      <Text style={vm.styles.errorText} selectable accessibilityRole="alert">
        {vm.viewerError.message}
      </Text>
      <NativeMediaActions actions={actions} tintColor={vm.colors.cameraControlTint} />
    </View>
  );
}

export function ViewerScreenSurface() {
  const vm = useViewerScreen();
  const motionEnabled = useMotionEnabled();
  const { width, height } = useWindowDimensions();
  const [reactionPop, setReactionPop] = useState<ViewerReactionPopState | null>(null);
  const showReactionPop = (emoji: MessageReactionEmoji) =>
    setReactionPop((current) => ({ emoji, key: (current?.key ?? 0) + 1 }));

  const onTapZone = useStableHandler((zone: ViewerTapZone) => {
    if (vm.replyFocused) {
      // A tap on the media while typing only closes the keyboard.
      Keyboard.dismiss();
      return;
    }
    if (zone === 'back') {
      selection();
      vm.restartCurrentSlide();
      return;
    }
    if (!vm.canDismissByTap) return;
    vm.handleNextTap();
  });
  const onHoldChange = useStableHandler((held: boolean) => vm.setUserPaused(held));
  const onDismiss = useStableHandler(() => vm.leaveViewer('swipe_down'));

  const mediaVisible = vm.imageReady && !vm.imageLoadError;
  const { gesture, stageStyle, backdropStyle, chromeStyle } = useViewerGestures({
    width,
    height,
    motionEnabled,
    tapEnabled: mediaVisible && !vm.closing,
    panEnabled: !vm.closing && !vm.replyFocused,
    onTapZone,
    onHoldChange,
    onDismiss,
  });
  const { a11yActions, togglePause, onAccessibilityAction } = useViewerA11yActions(vm, mediaVisible);

  if (vm.isBootLoading) {
    return (
      <View style={vm.styles.bootContainer}>
        <StatusBar style="light" hidden={false} />
        <ViewerSpinner vm={vm} active />
      </View>
    );
  }

  return (
    <Animated.View
      style={vm.styles.container}
      entering={motionEnabled ? FadeIn.duration(duration.fast) : undefined}
      onMagicTap={togglePause}
      onAccessibilityEscape={() => vm.leaveViewer('accessibility_escape')}>
      {/* Cinema surface: light status bar in both themes. */}
      <StatusBar style="light" hidden={false} />
      <Animated.View style={[vm.styles.backdrop, backdropStyle]} pointerEvents="none" />

      <Animated.View style={[vm.styles.stage, stageStyle]}>
        <ViewerMedia vm={vm} motionEnabled={motionEnabled} />

        <GestureDetector gesture={gesture}>
          <View
            style={vm.styles.touchLayer}
            accessible={mediaVisible}
            accessibilityRole="image"
            accessibilityLabel={vm.mediaAccessibilityLabel}
            accessibilityState={{ disabled: vm.closing }}
            accessibilityActions={a11yActions}
            onAccessibilityAction={onAccessibilityAction}
          />
        </GestureDetector>

        <ViewerChrome vm={vm} chromeStyle={chromeStyle} onReacted={showReactionPop} />

        <ViewerReactionPop
          pop={reactionPop}
          motionEnabled={motionEnabled}
          onDone={() => setReactionPop(null)}
          layerStyle={vm.styles.reactionPopLayer}
          glyphStyle={vm.styles.reactionPopGlyph}
        />

        <ViewerSpinner vm={vm} active={vm.loading && !vm.viewerError} />
        <ViewerErrorOverlay vm={vm} />
      </Animated.View>

      {/* Capture policy deny: Control Center / app switcher see black, never the NiX. */}
      {vm.shouldBlurOverlay ? <View style={vm.styles.captureMask} pointerEvents="none" /> : null}
    </Animated.View>
  );
}
