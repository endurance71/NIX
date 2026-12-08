import { useState, type Dispatch, type RefObject } from 'react';
import { ActionSheetIOS, Alert } from 'react-native';
import { router } from 'expo-router';
import type { QueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { cancelAnimation, type SharedValue } from 'react-native-reanimated';
import { blockUser, reportNix, type ReportReason } from '../services/safetyService';
import { notifyDomainError, notifySuccess } from '../lib/appNotify';
import { queryKeys } from '../lib/queryKeys';
import { runWithFinally } from '../lib/runWithFinally';
import { trackEvent } from '../lib/telemetry';
import type { ViewerMachineAction } from '../lib/viewerMachine';
import type { NixQueueItem } from '../lib/viewerScreenModel';

const REPORT_REASONS: ReportReason[] = [
  'harassment',
  'hate',
  'sexual_content',
  'child_safety',
  'violence',
  'self_harm',
  'impersonation',
  'spam',
  'privacy',
  'illegal_content',
  'other',
];

type ViewerSafetyOptions = {
  senderId: string | undefined;
  senderName: string | null;
  queueRef: RefObject<NixQueueItem[]>;
  slideIndexRef: RefObject<number>;
  segmentProgress: SharedValue<number>;
  queryClient: QueryClient;
  t: TFunction;
  finishCurrentSlide: () => void;
  dispatchViewer: Dispatch<ViewerMachineAction>;
};

/** Report / block menu for the sender; playback pauses while it is open. */
export function useViewerSafety({
  senderId,
  senderName,
  queueRef,
  slideIndexRef,
  segmentProgress,
  queryClient,
  t,
  finishCurrentSlide,
  dispatchViewer,
}: ViewerSafetyOptions) {
  'use no memo';
  const [safetyBusy, setSafetyBusy] = useState(false);
  const [safetyPaused, setSafetyPaused] = useState(false);

  const handleReport = async (reason: ReportReason) => {
    const item = queueRef.current[slideIndexRef.current];
    if (!item) {
      setSafetyPaused(false);
      return;
    }
    setSafetyBusy(true);
    await runWithFinally(
      async () => {
        await reportNix(item.id, reason);
        await queryClient.invalidateQueries({ queryKey: queryKeys.contentReports });
        notifySuccess(t('viewer.reportSuccess'));
        setSafetyPaused(false);
        finishCurrentSlide();
      },
      () => setSafetyBusy(false),
    ).catch((error: unknown) => {
      notifyDomainError(error, t('viewer.reportFailure'));
      setSafetyPaused(false);
    });
  };

  const showReportReasons = () => {
    const reasons = [...REPORT_REASONS];
    const options = reasons.map((reason) => t(`profile.reportReason.${reason}`));
    options.push(t('common.cancel'));
    ActionSheetIOS.showActionSheetWithOptions(
      { title: t('viewer.reportReasonTitle'), options, cancelButtonIndex: reasons.length },
      (index) => {
        const reason = reasons[index];
        if (!reason) {
          setSafetyPaused(false);
          return;
        }
        void handleReport(reason);
      },
    );
  };

  const confirmBlock = () => {
    if (!senderId) {
      setSafetyPaused(false);
      return;
    }
    const title = senderName
      ? t('viewer.blockConfirmTitleNamed', { name: senderName })
      : t('viewer.blockConfirmTitle');
    Alert.alert(title, t('viewer.blockConfirmMessage'), [
      { text: t('common.cancel'), style: 'cancel', onPress: () => setSafetyPaused(false) },
      {
        text: t('viewer.blockAction'),
        style: 'destructive',
        onPress: () => {
          setSafetyBusy(true);
          void blockUser(senderId)
            .then(async () => {
              await Promise.all([
                queryClient.invalidateQueries({ queryKey: queryKeys.blockedUsers }),
                queryClient.invalidateQueries({ queryKey: queryKeys.acceptedFriends }),
                queryClient.invalidateQueries({ queryKey: queryKeys.inboxNixesBundle }),
              ]);
              notifySuccess(t('viewer.blockSuccess'));
              trackEvent('viewer_close_reason', { reason: 'explicit_block_sender' });
              dispatchViewer({ type: 'close' });
              router.back();
            })
            .catch((error: unknown) => {
              notifyDomainError(error, t('viewer.blockFailure'));
              setSafetyPaused(false);
            })
            .finally(() => setSafetyBusy(false));
        },
      },
    ]);
  };

  const openSafetyMenu = () => {
    if (!senderId || safetyBusy) return;
    setSafetyPaused(true);
    cancelAnimation(segmentProgress);
    Alert.alert(t('viewer.safetyTitle'), undefined, [
      { text: t('viewer.reportAction'), onPress: showReportReasons },
      { text: t('viewer.blockAction'), style: 'destructive', onPress: confirmBlock },
      { text: t('common.cancel'), style: 'cancel', onPress: () => setSafetyPaused(false) },
    ]);
  };

  return { safetyBusy, safetyPaused, openSafetyMenu };
}
