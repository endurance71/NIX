import type { ChatCapabilities } from './chatCapabilities';

export type ChatScreenStatusInput = {
  canUseNetworkSession: boolean;
  /** Network session and NetInfo both online: queued messages can leave the device. */
  networkAvailable: boolean;
  capabilities: ChatCapabilities;
  peerPending: boolean;
  messagesPending: boolean;
  /** Messages are in the query cache (fetched now or restored from the offline cache). */
  hasCachedMessages: boolean;
  messagesFailed: boolean;
  nixesFailed: boolean;
};

export type ChatScreenStatus = {
  peerLoading: boolean;
  /** Full-screen loader only on cold messages — nixes stream into the timeline. */
  messagesLoading: boolean;
  /** Offline with nothing cached on this device (OFF-10): „no messages yet” would be a lie. */
  offlineCacheMissing: boolean;
  messagesError: boolean;
  canSaveMessages: boolean;
  canRecordVoice: boolean;
};

/** Loading / error flags and online-only abilities of the open chat. */
export function chatScreenStatus(input: ChatScreenStatusInput): ChatScreenStatus {
  const { canUseNetworkSession, capabilities } = input;
  return {
    peerLoading: canUseNetworkSession && input.peerPending,
    messagesLoading: canUseNetworkSession && input.messagesPending && !input.hasCachedMessages,
    offlineCacheMissing: !canUseNetworkSession && !input.hasCachedMessages,
    messagesError: canUseNetworkSession && (input.messagesFailed || input.nixesFailed),
    canSaveMessages: capabilities.savedMessages && canUseNetworkSession,
    canRecordVoice: capabilities.voiceMessages && input.networkAvailable,
  };
}
