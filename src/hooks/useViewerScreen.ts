import { selectOwnedViewerMedia } from '../lib/viewerOwnedMedia';
import { useState, useReducer } from 'react';
import type { ViewStyle } from 'react-native';
import type { VideoPlayer, VideoThumbnail } from 'expo-video';
import type { AnimatedStyle } from 'react-native-reanimated';
import { useSharedValue, useAnimatedStyle } from 'react-native-reanimated';
import { useScreenInsets } from './useScreenInsets';
import type { EdgeInsets } from '../theme/safeArea';
import { useQueryClient } from '@tanstack/react-query';
import { useAppTheme } from './useAppTheme';
import { shouldBlockCapture } from '../lib/capturePolicy';
import { useAppStateSnapshot } from './useAppStateSnapshot';
import { useViewerCaptureGuard } from './useViewerCaptureGuard';
import { selectViewerVideoPoster } from '../lib/viewerQueue';
import { isViewerPlaybackPaused, shouldViewerAutoAdvance } from '../lib/viewerGestures';
import { viewerMediaAccessibilityLabel, viewerSlidePositionLabel } from '../lib/viewerPresentation';
import type { ViewerEmojiMode } from '../lib/viewerReactions';
import type { MessageReactionEmoji } from '../types/database.types';
import { createViewerStyles } from '../components/viewer/viewerScreen.styles';
import { useTranslation } from 'react-i18next';
import { useAuth } from './useAuth';
import {
  initialViewerMachineState,
  viewerMachineReducer,
  type ViewerMachineState,
} from '../lib/viewerMachine';
import {
  buildViewerSender,
  INITIAL_VIEWER_MEDIA_STATE,
  initialViewerQueueState,
  isViewerBootLoading,
  viewerErrorAction,
  viewerSignedUrlTtlSec,
  viewerVideoLoop,
  type NixQueueItem,
  type ViewerError,
  type ViewerLeaveReason,
  type ViewerMediaState,
  type ViewerSender,
} from '../lib/viewerScreenModel';
import { createViewerMediaEventHandlers } from '../lib/viewerMediaEvents';
import { useViewerRouteParams, useViewerQueueLoader, useViewerMediaCacheLifecycle } from './useViewerQueue';
import { useViewerTapGuard, useSyncedRef, useViewerPhotoTimer, useViewerSound } from './useViewerPlayback';
import { useScreenReaderEnabled, useViewerAnnouncements } from './useViewerAccessibility';
import { useViewerSenderData } from './useViewerSenderData';
import { useViewerSlideNavigation } from './useViewerSlideNavigation';
import { useViewerMediaLoader } from './useViewerMediaLoader';
import { useViewerNextSlidePrefetch } from './useViewerNextSlidePrefetch';
import { useViewerSafety } from './useViewerSafety';
import { useViewerRetry, useViewerExitActions, useViewerSaveToGallery } from './useViewerActions';
import { useViewerReplies, type ViewerReactionOutcome } from './useViewerReplies';

export type { ViewerReactionOutcome } from './useViewerReplies';

export type ViewerScreenViewModel = {
  viewerPhase: ViewerMachineState['status'];
  isBootLoading: boolean;
  styles: ReturnType<typeof createViewerStyles>;
  colors: ReturnType<typeof useAppTheme>['colors'];
  insets: EdgeInsets;
  queue: NixQueueItem[];
  slideIndex: number;
  closing: boolean;
  currentNix: NixQueueItem | null;
  displayedNix: NixQueueItem | null;
  imageUrl: string | null;
  loading: boolean;
  imageReady: boolean;
  imageLoadError: string | null;
  viewerError: ViewerError | null;
  useNativeFallback: boolean;
  videoPosterUri: string | null;
  videoThumbnailOverlay: VideoThumbnail | null;
  /** Preloaded player for the displayed video slide (PERF-21); null → the slide creates its own. */
  videoPlayer: VideoPlayer | null;
  canDismissByTap: boolean;
  finishCurrentSlide: () => void;
  handleNextTap: () => void;
  segmentProgress: ReturnType<typeof useSharedValue<number>>;
  activeSegmentFillStyle: AnimatedStyle<ViewStyle>;
  shouldBlurOverlay: boolean;
  onVideoReady: () => void;
  onVideoError: () => void;
  onPrimaryImageLoad: () => void;
  onPrimaryImageError: (event: unknown) => void;
  onFallbackImageLoad: () => void;
  onFallbackImageError: () => void;
  safetyAvailable: boolean;
  safetyBusy: boolean;
  safetyPaused: boolean;
  openSafetyMenu: () => void;
  canSaveToGallery: boolean;
  isSavingToGallery: boolean;
  saveToGalleryA11y: string;
  saveToGallery: () => void;
  retryViewer: () => void;
  leaveViewer: (reason?: ViewerLeaveReason) => void;
  skipUnavailable: () => void;
  /** False while VoiceOver runs: slides advance only manually (WCAG 2.2.1). */
  autoAdvance: boolean;
  screenReaderEnabled: boolean;
  /** Any pause reason: hold, safety menu, reply field, app not active. */
  playbackPaused: boolean;
  /** Hold-to-pause or the VoiceOver pause action. */
  userPaused: boolean;
  setUserPaused: (paused: boolean) => void;
  /** Bumped when the current slide restarts (left tap zone). */
  restartKey: number;
  restartCurrentSlide: () => void;
  /** Video slides loop when unlimited or while advancing is manual. */
  videoLoop: boolean;
  isVideoSlide: boolean;
  soundOn: boolean;
  toggleSound: () => void;
  sender: ViewerSender | null;
  isReplay: boolean;
  slidePositionLabel: string;
  mediaAccessibilityLabel: string;
  canReply: boolean;
  replyFocused: boolean;
  setReplyFocused: (focused: boolean) => void;
  sendReply: (body: string) => Promise<boolean>;
  /** What an emoji in the quick-reply row does: NiX reaction, text reply fallback, or nothing. */
  emojiMode: ViewerEmojiMode;
  /** The viewer's own reaction on the NiX on screen. */
  nixReaction: MessageReactionEmoji | null;
  /** Tapback toggle on the NiX on screen (same emoji again removes it). */
  reactToNix: (emoji: MessageReactionEmoji) => Promise<ViewerReactionOutcome>;
  /** Closes the viewer and opens the camera with the sender preselected. */
  replyWithNix: () => void;
};

/**
 * NiX viewer screen state. Composes focused hooks; their call order is load-bearing (effects run
 * in declaration order, e.g. the current slide adopts a preloaded video before the next preload).
 */
export function useViewerScreen(): ViewerScreenViewModel {
  // Kept out of React Compiler like before the split, so the extracted hooks behave exactly as the
  // single hook did (fresh closures each render, effect order unchanged).
  'use no memo';
  const { t } = useTranslation();
  const { user, canUseNetworkSession } = useAuth();
  const ownerId = user?.id;
  const queryClient = useQueryClient();
  const { colors } = useAppTheme();
  const insets = useScreenInsets('mediaChrome');
  const styles = createViewerStyles(colors);
  const { paramId, paramSenderId, paramIsReplay, seedItem } = useViewerRouteParams();

  const [queueState, setQueueState] = useState(() => initialViewerQueueState(seedItem));
  const { queueLoading, queue, slideIndex, closing } = queueState;
  const [mediaState, setMediaState] = useState<ViewerMediaState>(INITIAL_VIEWER_MEDIA_STATE);
  const {
    loading,
    imageLoadError,
    useNativeFallback,
    videoThumbnailOverlay,
    videoPlayer,
    photoExpiresAt,
  } = mediaState;
  const { renderNix, imageUrl, imageReady } = selectOwnedViewerMedia(mediaState, ownerId);
  const appState = useAppStateSnapshot();
  const [viewerMachine, dispatchViewer] = useReducer(
    viewerMachineReducer,
    initialViewerMachineState,
  );
  const viewerError: ViewerError | null = viewerMachine.error;
  const setViewerError = (error: ViewerError | null) => {
    dispatchViewer(viewerErrorAction(error));
  };
  const { queueRetryKey, mediaRetryKey, retryViewer } = useViewerRetry({
    queueLength: queue.length,
    setViewerError,
    setMediaState,
  });
  const segmentProgress = useSharedValue(1);

  const [canDismissByTap, setCanDismissByTap] = useViewerTapGuard({
    imageReady,
    imageLoadError,
    loading,
    slideIndex,
  });
  const queueRef = useSyncedRef(queue);
  const slideIndexRef = useSyncedRef(slideIndex);
  const closingRef = useSyncedRef(closing);

  const [userPaused, setUserPaused] = useState(false);
  const [replyFocused, setReplyFocused] = useState(false);
  const screenReaderEnabled = useScreenReaderEnabled();
  const [openedAtMs] = useState(() => Date.now());
  // Switch Control has no React Native API; its users get the same custom actions as VoiceOver.
  const autoAdvance = screenReaderEnabled !== null && shouldViewerAutoAdvance(screenReaderEnabled);

  const { capturePolicy, capturePolicyPending, senderProfile, senderAvatarUrls, senderName } =
    useViewerSenderData({ senderId: paramSenderId, canUseNetworkSession, queryClient });

  const currentNix = queue[slideIndex] ?? null;
  const displayedNix = renderNix ?? currentNix;
  const videoPosterUri = selectViewerVideoPoster(displayedNix, currentNix);

  const captureDenied = shouldBlockCapture(capturePolicy);
  const canSaveToGallery = !captureDenied;
  const shouldBlurOverlay = captureDenied && appState !== 'active';

  useViewerCaptureGuard(
    capturePolicyPending ? null : captureDenied,
    paramSenderId,
    displayedNix?.id,
  );

  const signedUrlTtlSec = viewerSignedUrlTtlSec(queue);

  useViewerQueueLoader({
    paramSenderId,
    paramId,
    paramIsReplay,
    queueRetryKey,
    seedItem,
    t,
    setQueueState,
    dispatchViewer,
  });
  useViewerMediaCacheLifecycle(queryClient);

  const { finishCurrentSlide, skipUnplayableSlide, handleNextTap } = useViewerSlideNavigation({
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
  });

  const videoPreloadRef = useViewerMediaLoader({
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
  });
  // After the media loader: on advance, the current slide adopts the preload first.
  useViewerNextSlidePrefetch({
    nextNix: queue[slideIndex + 1] ?? null,
    ownerId,
    queueLoading,
    closing,
    imageReady,
    signedUrlTtlSec,
    videoPreloadRef,
  });

  const { safetyBusy, safetyPaused, openSafetyMenu } = useViewerSafety({
    senderId: paramSenderId,
    senderName,
    queueRef,
    slideIndexRef,
    segmentProgress,
    queryClient,
    t,
    finishCurrentSlide,
    dispatchViewer,
  });

  const playbackPaused = isViewerPlaybackPaused({
    hold: userPaused,
    safetyMenu: safetyPaused,
    reply: replyFocused,
    // Control Center / notification centre: the content is masked, so viewing time stops too.
    appInactive: appState !== 'active',
  });

  const { restartKey, restartCurrentSlide } = useViewerPhotoTimer({
    queueLoading,
    closing,
    queueLength: queue.length,
    displayedNix,
    loading,
    imageUrl,
    imageReady,
    imageLoadError,
    segmentProgress,
    playbackPaused,
    autoAdvance,
    closingRef,
    onSlideFinished: finishCurrentSlide,
  });

  const isVideoSlide = displayedNix?.media_type === 'video';
  const { soundOn, toggleSound } = useViewerSound(isVideoSlide);

  // Absolute, childless fill: animating width keeps its rounded end (scaleX would smear it).
  const activeSegmentFillStyle = useAnimatedStyle<ViewStyle>(() => ({
    width: `${Math.min(1, Math.max(0, 1 - segmentProgress.get())) * 100}%`,
  }));

  const mediaEvents = createViewerMediaEventHandlers({
    t,
    dispatchViewer,
    setMediaState,
    setViewerError,
  });
  const { isSavingToGallery, saveToGallery } = useViewerSaveToGallery({
    canSaveToGallery,
    imageUrl,
    closing,
    displayedNix,
  });
  const { leaveViewer, replyWithNix, skipUnavailable } = useViewerExitActions({
    senderId: paramSenderId,
    viewerError,
    currentNix,
    setUserPaused,
    skipUnplayableSlide,
    dispatchViewer,
  });

  const isBootLoading = isViewerBootLoading({
    capturePolicyPending,
    viewerStatus: viewerMachine.status,
    queueLoading,
    queueLength: queue.length,
    closing,
    viewerError,
  });

  const slidePositionLabel = viewerSlidePositionLabel(slideIndex, queue.length, t);
  const mediaAccessibilityLabel = viewerMediaAccessibilityLabel({
    mediaType: displayedNix?.media_type ?? currentNix?.media_type,
    senderName,
    slideIndex,
    total: queue.length,
    t,
  });
  const sender = buildViewerSender({
    senderId: paramSenderId,
    senderName,
    senderProfile,
    avatarUrls: senderAvatarUrls,
    createdAt: currentNix?.created_at,
    openedAtMs,
    t,
  });

  useViewerAnnouncements({
    screenReaderEnabled,
    imageReady,
    displayedNix,
    mediaAccessibilityLabel,
    viewerErrorMessage: viewerError?.message ?? null,
  });

  const { canReply, sendReply, emojiMode, nixReaction, reactToNix } = useViewerReplies({
    senderId: paramSenderId,
    ownerId,
    canUseNetworkSession,
    queryClient,
    queue,
    displayedNix,
    t,
    setReplyFocused,
    finishCurrentSlide,
  });

  return {
    viewerPhase: viewerMachine.status,
    isBootLoading,
    styles,
    colors,
    insets,
    queue,
    slideIndex,
    closing,
    currentNix,
    displayedNix,
    imageUrl,
    loading,
    imageReady,
    imageLoadError,
    viewerError,
    useNativeFallback,
    videoPosterUri,
    videoThumbnailOverlay,
    videoPlayer,
    canDismissByTap,
    finishCurrentSlide,
    handleNextTap,
    segmentProgress,
    activeSegmentFillStyle,
    shouldBlurOverlay,
    ...mediaEvents,
    safetyAvailable: Boolean(paramSenderId),
    safetyBusy,
    safetyPaused,
    openSafetyMenu,
    canSaveToGallery,
    isSavingToGallery,
    saveToGalleryA11y: t('media.saveToGalleryA11y'),
    saveToGallery,
    retryViewer,
    leaveViewer,
    skipUnavailable,
    autoAdvance,
    screenReaderEnabled: screenReaderEnabled === true,
    playbackPaused,
    userPaused,
    setUserPaused,
    restartKey,
    restartCurrentSlide,
    videoLoop: viewerVideoLoop(displayedNix, autoAdvance),
    isVideoSlide,
    soundOn,
    toggleSound,
    sender,
    isReplay: paramIsReplay,
    slidePositionLabel,
    mediaAccessibilityLabel,
    canReply,
    replyFocused,
    setReplyFocused,
    sendReply,
    emojiMode,
    nixReaction,
    reactToNix,
    replyWithNix,
  };
}
