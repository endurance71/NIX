import { useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import type { TFunction } from 'i18next';
import { notifyDomainError, notifyOffline, notifySuccess } from '../lib/appNotify';
import { queryKeys } from '../lib/queryKeys';
import { runWithFinally } from '../lib/runWithFinally';
import { deleteConversationWithPeer } from '../services/nixService';
import { blockUser, reportContent, type ReportReason } from '../services/safetyService';

/**
 * The chat header's actions on the peer itself: report, block, delete the conversation. Only one
 * runs at a time; block and delete leave the chat when they succeed.
 */
export function useChatPeerActions({
  peerId,
  peerUsername,
  canUseNetworkSession,
  t,
}: {
  peerId: string;
  /** For the „deleted” confirmation; null uses the generic wording. */
  peerUsername: string | null;
  canUseNetworkSession: boolean;
  t: TFunction;
}) {
  const queryClient = useQueryClient();
  const peerActionBusyRef = useRef(false);

  const handleReportPeer = async (reason: ReportReason) => {
    if (!canUseNetworkSession) {
      notifyOffline();
      return;
    }
    if (!peerId || peerActionBusyRef.current) return;
    peerActionBusyRef.current = true;
    await runWithFinally(
      async () => {
        try {
          await reportContent({
            reportedUserId: peerId,
            reason,
            details: 'User reported peer from chat header menu.',
          });
          notifySuccess(t('chat.reportPeerSuccess'));
        } catch (error) {
          notifyDomainError(error, t('chat.reportPeerFailure'));
        }
      },
      () => {
        peerActionBusyRef.current = false;
      },
    );
  };

  const handleBlockPeer = async () => {
    if (!canUseNetworkSession) {
      notifyOffline();
      return;
    }
    if (!peerId || peerActionBusyRef.current) return;
    peerActionBusyRef.current = true;
    await runWithFinally(
      async () => {
        try {
          await blockUser(peerId);
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: queryKeys.blockedUsers }),
            queryClient.invalidateQueries({ queryKey: queryKeys.acceptedFriends }),
            queryClient.invalidateQueries({ queryKey: queryKeys.inboxNixesBundle }),
            queryClient.invalidateQueries({ queryKey: queryKeys.inboxActivityBundle }),
          ]);
          notifySuccess(t('viewer.blockSuccess'));
          router.back();
        } catch (error) {
          notifyDomainError(error, t('viewer.blockFailure'));
        }
      },
      () => {
        peerActionBusyRef.current = false;
      },
    );
  };

  const handleDeleteConversation = async () => {
    if (!canUseNetworkSession) {
      notifyOffline();
      return;
    }
    if (!peerId || peerActionBusyRef.current) return;
    peerActionBusyRef.current = true;
    await runWithFinally(
      async () => {
        try {
          await deleteConversationWithPeer(peerId);
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: queryKeys.inboxNixesBundle }),
            queryClient.invalidateQueries({ queryKey: queryKeys.inboxActivityBundle }),
            queryClient.invalidateQueries({ queryKey: queryKeys.textMessagesWithPeer(peerId) }),
            queryClient.invalidateQueries({ queryKey: ['chatNixesWithPeer', peerId] }),
          ]);
          notifySuccess(
            peerUsername
              ? t('inbox.deleteConversationSuccess', { username: peerUsername })
              : t('inbox.deleteConversationSuccessGeneric')
          );
          router.back();
        } catch (error) {
          notifyDomainError(error, t('inbox.deleteConversationFailure'));
        }
      },
      () => {
        peerActionBusyRef.current = false;
      },
    );
  };

  return { handleReportPeer, handleBlockPeer, handleDeleteConversation };
}
