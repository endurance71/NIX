import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, type AccessibilityActionEvent } from 'react-native';
import type { ViewerScreenViewModel } from '../../hooks/useViewerScreen';
import {
  viewerAccessibilityActions,
  type ViewerA11yActionName,
} from '../../lib/viewerAccessibilityActions';

/** VoiceOver custom actions, magic tap (pause) and their handler for the NiX media. */
export function useViewerA11yActions(vm: ViewerScreenViewModel, mediaVisible: boolean) {
  const { t } = useTranslation();
  const a11yActions = viewerAccessibilityActions({
    isLastSlide: vm.slideIndex >= vm.queue.length - 1,
    userPaused: vm.userPaused,
    isVideoSlide: vm.isVideoSlide,
    soundOn: vm.soundOn,
    safetyAvailable: vm.safetyAvailable,
    canSave: vm.canSaveToGallery && mediaVisible,
    saveLabel: vm.saveToGalleryA11y,
    canReply: vm.canReply,
    t,
  });

  const togglePause = () => {
    const next = !vm.userPaused;
    vm.setUserPaused(next);
    AccessibilityInfo.announceForAccessibility(next ? t('viewer.paused') : t('viewer.resume'));
  };

  const onAccessibilityAction = (event: AccessibilityActionEvent) => {
    switch (event.nativeEvent.actionName as ViewerA11yActionName) {
      case 'activate':
      case 'next':
        if (mediaVisible) vm.handleNextTap();
        return;
      case 'togglePause':
        togglePause();
        return;
      case 'restart':
        vm.restartCurrentSlide();
        return;
      case 'sound':
        vm.toggleSound();
        return;
      case 'report':
        vm.openSafetyMenu();
        return;
      case 'save':
        vm.saveToGallery();
        return;
      case 'replyWithNix':
        vm.replyWithNix();
        return;
      case 'close':
        vm.leaveViewer('accessibility_escape');
        return;
    }
  };

  return { a11yActions, togglePause, onAccessibilityAction };
}
