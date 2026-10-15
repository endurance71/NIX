import { useQuery, type QueryClient } from '@tanstack/react-query';
import { fetchNixPublicProfiles } from '../services/nixService';
import { getCapturePolicyForSender } from '../services/capturePolicyService';
import { chatPeerProfileFromInboxBundle } from '../lib/chatTimeline';
import { viewerCapturePolicyQueryOptions } from '../lib/capturePolicy';
import type { InboxBundle } from '../lib/inboxQuery';
import { queryKeys } from '../lib/queryKeys';
import { viewerSenderName } from '../lib/viewerPresentation';
import { useSignedAvatarUrls } from './useSignedAvatarUrls';

type ViewerSenderDataOptions = {
  senderId: string | undefined;
  canUseNetworkSession: boolean;
  queryClient: QueryClient;
};

/** The sender's capture policy and public profile (name, signed avatar) for the viewer. */
export function useViewerSenderData({
  senderId,
  canUseNetworkSession,
  queryClient,
}: ViewerSenderDataOptions) {
  'use no memo';
  // Granted by the sender (Friend detail on their phone). Fails closed: an error leaves `deny`.
  const { data: capturePolicy = 'deny', isPending: capturePolicyPending } = useQuery(
    viewerCapturePolicyQueryOptions(senderId ?? null, getCapturePolicyForSender),
  );

  // Same cache entry as the chat header (DB-7): from the inbox bundle at once, then refreshed.
  const senderProfileQuery = useQuery({
    queryKey: ['peerProfile', senderId ?? ''],
    queryFn: async () => {
      if (!senderId) return null;
      const map = await fetchNixPublicProfiles([senderId]);
      return map.get(senderId) ?? null;
    },
    staleTime: 60_000,
    enabled: canUseNetworkSession && Boolean(senderId),
    initialData: () =>
      senderId
        ? chatPeerProfileFromInboxBundle(
            queryClient.getQueryData<InboxBundle>(queryKeys.inboxNixesBundle),
            senderId,
          )
        : undefined,
    initialDataUpdatedAt: () => queryClient.getQueryState(queryKeys.inboxNixesBundle)?.dataUpdatedAt,
  });
  const senderProfile = senderProfileQuery.data ?? null;
  const senderAvatarPath = senderProfile?.avatar_storage_path ?? null;
  const senderAvatarUrls = useSignedAvatarUrls([senderAvatarPath], { enabled: canUseNetworkSession });
  const senderName = viewerSenderName(senderProfile);

  return { capturePolicy, capturePolicyPending, senderProfile, senderAvatarUrls, senderName };
}
