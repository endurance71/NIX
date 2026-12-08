import type { QueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { MESSAGE_REACTION_GLYPHS } from '../services/messageReactionService';
import type { MessageReactionEmoji } from '../types/database.types';
import { notifyDomainError, notifySuccess } from '../lib/appNotify';
import { sendQuickTextReply } from '../lib/viewerQuickReply';
import { viewerEmojiMode } from '../lib/viewerReactions';
import type { NixQueueItem } from '../lib/viewerScreenModel';
import { useNixReactions, useToggleNixReaction, type NixReactionToggleResult } from './useNixReactions';

export type ViewerReactionOutcome =
  | Exclude<NixReactionToggleResult, { status: 'unavailable' }>
  | { status: 'sentAsText' };

type ViewerRepliesOptions = {
  senderId: string | undefined;
  ownerId: string | undefined;
  canUseNetworkSession: boolean;
  queryClient: QueryClient;
  queue: NixQueueItem[];
  displayedNix: NixQueueItem | null;
  t: TFunction;
  setReplyFocused: (focused: boolean) => void;
  finishCurrentSlide: () => void;
};

/** Quick text replies and NiX reactions from the viewer (receiver only). */
export function useViewerReplies({
  senderId,
  ownerId,
  canUseNetworkSession,
  queryClient,
  queue,
  displayedNix,
  t,
  setReplyFocused,
  finishCurrentSlide,
}: ViewerRepliesOptions) {
  'use no memo';
  const canReply = Boolean(senderId && ownerId && senderId !== ownerId);
  /**
   * A typed reply counts as having opened the NiX (Snapchat): once queued, the slide is marked
   * viewed and the viewer moves on (next NiX, or closes after the last). Emoji fallbacks sent as
   * text (`advance: false`) keep the NiX on screen.
   */
  const sendReply = async (body: string, options: { advance?: boolean } = {}): Promise<boolean> => {
    if (!senderId || !ownerId) return false;
    try {
      const sent = await sendQuickTextReply({
        ownerId,
        peerId: senderId,
        body,
        online: canUseNetworkSession,
        queryClient,
        // The NiX on screen; the server ignores it unless this sender sent it to me.
        replyToNixId: displayedNix?.id ?? null,
      });
      if (sent) {
        notifySuccess(t('viewer.replySent'));
        if (options.advance !== false) {
          setReplyFocused(false);
          finishCurrentSlide();
        }
      }
      return sent;
    } catch (error) {
      notifyDomainError(error, t('viewer.replyFailure'));
      return false;
    }
  };

  // NiX reactions (receiver only). The whole queue in one query: switching slides is instant.
  const nixReactions = useNixReactions(
    queue.map((item) => item.id),
    { enabled: canReply },
  );
  const toggleNixReaction = useToggleNixReaction();
  const reactionNixId = displayedNix?.id ?? null;
  const emojiMode = viewerEmojiMode({
    canReply,
    reactionsAvailable: nixReactions.available,
    nixId: reactionNixId,
  });
  const nixReaction = nixReactions.reactionFor(reactionNixId)?.emoji ?? null;
  const reactToNix = async (emoji: MessageReactionEmoji): Promise<ViewerReactionOutcome> => {
    const glyph = MESSAGE_REACTION_GLYPHS[emoji];
    const sendAsText = async (): Promise<ViewerReactionOutcome> =>
      (await sendReply(glyph, { advance: false }))
        ? { status: 'sentAsText' }
        : { status: 'failed', error: null };
    if (emojiMode !== 'reaction' || !reactionNixId) return sendAsText();
    const result = await toggleNixReaction(reactionNixId, emoji);
    // The backend lost the RPCs (rollback / stale schema cache): keep the old text behaviour.
    if (result.status === 'unavailable') return sendAsText();
    if (result.status === 'failed') notifyDomainError(result.error, t('viewer.nixReactionFailure'));
    return result;
  };

  return { canReply, sendReply, emojiMode, nixReaction, reactToNix };
}
