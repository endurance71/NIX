import type { TFunction } from 'i18next';

export type ViewerA11yActionName =
  | 'activate'
  | 'next'
  | 'togglePause'
  | 'restart'
  | 'report'
  | 'save'
  | 'sound'
  | 'replyWithNix'
  | 'close';

export type ViewerA11yAction = { name: ViewerA11yActionName; label: string };

type ViewerA11yActionsInput = {
  isLastSlide: boolean;
  userPaused: boolean;
  isVideoSlide: boolean;
  soundOn: boolean;
  safetyAvailable: boolean;
  /** Saving is allowed and the media is on screen. */
  canSave: boolean;
  saveLabel: string;
  canReply: boolean;
  t: TFunction;
};

/** VoiceOver custom actions on the NiX media, in rotor order. */
export function viewerAccessibilityActions({
  isLastSlide,
  userPaused,
  isVideoSlide,
  soundOn,
  safetyAvailable,
  canSave,
  saveLabel,
  canReply,
  t,
}: ViewerA11yActionsInput): ViewerA11yAction[] {
  const nextLabel = isLastSlide ? t('viewer.close') : t('viewer.nextSegment');
  return [
    { name: 'activate', label: nextLabel },
    { name: 'next', label: nextLabel },
    { name: 'togglePause', label: userPaused ? t('viewer.resume') : t('viewer.pause') },
    { name: 'restart', label: t('viewer.restartSlide') },
    ...(isVideoSlide
      ? [{ name: 'sound' as const, label: soundOn ? t('viewer.soundOff') : t('viewer.soundOn') }]
      : []),
    ...(safetyAvailable ? [{ name: 'report' as const, label: t('viewer.reportAction') }] : []),
    ...(canSave ? [{ name: 'save' as const, label: saveLabel }] : []),
    ...(canReply ? [{ name: 'replyWithNix' as const, label: t('viewer.replyWithNix') }] : []),
    { name: 'close', label: t('viewer.close') },
  ];
}
