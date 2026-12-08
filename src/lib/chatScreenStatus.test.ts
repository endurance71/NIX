import { describe, expect, it } from 'vitest';
import { NO_CHAT_CAPABILITIES } from './chatCapabilities';
import { chatScreenStatus, type ChatScreenStatusInput } from './chatScreenStatus';

const allCapabilities = {
  savedMessages: true,
  voiceMessages: true,
  messageReplies: true,
  messageEdits: true,
};

const online: ChatScreenStatusInput = {
  canUseNetworkSession: true,
  networkAvailable: true,
  capabilities: allCapabilities,
  peerPending: false,
  messagesPending: false,
  hasCachedMessages: true,
  messagesFailed: false,
  nixesFailed: false,
};

describe('chatScreenStatus', () => {
  it('shows a loaded online chat with every ability', () => {
    expect(chatScreenStatus(online)).toEqual({
      peerLoading: false,
      messagesLoading: false,
      offlineCacheMissing: false,
      messagesError: false,
      canSaveMessages: true,
      canRecordVoice: true,
    });
  });

  it('shows the loader only for cold messages', () => {
    expect(chatScreenStatus({ ...online, messagesPending: true, hasCachedMessages: false }).messagesLoading).toBe(true);
    expect(chatScreenStatus({ ...online, messagesPending: true }).messagesLoading).toBe(false);
    expect(chatScreenStatus({ ...online, peerPending: true }).peerLoading).toBe(true);
  });

  it('reports a failed messages or NiX query while online', () => {
    expect(chatScreenStatus({ ...online, messagesFailed: true }).messagesError).toBe(true);
    expect(chatScreenStatus({ ...online, nixesFailed: true }).messagesError).toBe(true);
  });

  it('offline: no loaders or errors, a missing cache is reported, online abilities are off', () => {
    const offline = {
      ...online,
      canUseNetworkSession: false,
      networkAvailable: false,
      peerPending: true,
      messagesPending: true,
      messagesFailed: true,
    };
    expect(chatScreenStatus({ ...offline, hasCachedMessages: false })).toEqual({
      peerLoading: false,
      messagesLoading: false,
      offlineCacheMissing: true,
      messagesError: false,
      canSaveMessages: false,
      canRecordVoice: false,
    });
    expect(chatScreenStatus(offline).offlineCacheMissing).toBe(false);
  });

  it('records voice only when NetInfo is online too', () => {
    expect(chatScreenStatus({ ...online, networkAvailable: false })).toMatchObject({
      canSaveMessages: true,
      canRecordVoice: false,
    });
  });

  it('hides abilities the backend does not have', () => {
    expect(chatScreenStatus({ ...online, capabilities: NO_CHAT_CAPABILITIES })).toMatchObject({
      canSaveMessages: false,
      canRecordVoice: false,
    });
  });
});
