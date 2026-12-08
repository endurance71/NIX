import type { TFunction } from 'i18next';
import { describe, expect, it, vi } from 'vitest';
import type { MessageReaction } from '../types/database.types';
import {
  bubbleAccessibilityActions,
  bubbleAccessibilityBody,
  bubbleAccessibilityLabel,
  bubbleCapabilities,
  bubbleInteractionMode,
  bubbleMenuItemKeys,
  bubbleNixReplyContext,
  bubbleQuote,
  bubbleRotorFlags,
  nixReplyTexts,
  ownReactionEmoji,
  runBubbleAccessibilityAction,
  savedAccessibilityText,
  type BubbleActionHandlers,
} from './chatBubbleInteraction';

// The reaction glyphs live in the reaction service, which imports the Supabase client.
vi.mock('./supabase', () => ({ supabase: {} }));

const t = ((key: string, options?: Record<string, unknown>) =>
  options ? `${key}${JSON.stringify(options)}` : key) as unknown as TFunction;

const NO_ACTIONS = { reply: false, edit: false, unsend: false, forward: false };
const ALL_ACTIONS = { reply: true, edit: true, unsend: true, forward: true };

const baseCapabilities = {
  body: 'hej',
  outboxStatus: null,
  outboxId: null,
  isOwn: true,
  canReact: true,
  canCopy: true,
  canSave: true,
  voiceDurationMs: null,
  actions: NO_ACTIONS,
} as const;

function reaction(userId: string, emoji: MessageReaction['emoji']): MessageReaction {
  return {
    id: `${userId}-${emoji}`,
    message_id: 'm1',
    user_id: userId,
    emoji,
    created_at: '2026-12-08T10:00:00.000Z',
    updated_at: '2026-12-08T10:00:00.000Z',
  } as MessageReaction;
}

describe('bubbleInteractionMode', () => {
  const base = {
    expired: false,
    failed: false,
    outboxId: null,
    isVoice: false,
    canReact: true,
    copyable: true,
    canSave: true,
    isOwn: true,
    sending: false,
    hasMenuActions: false,
  };

  it('a tombstone confirms removal on tap and long press', () => {
    expect(bubbleInteractionMode({ ...base, expired: true })).toEqual({ press: 'expired', longPress: 'expired' });
  });

  it('a failed outbox text retries on tap', () => {
    expect(bubbleInteractionMode({ ...base, failed: true, outboxId: 'o1' })).toEqual({
      press: 'retry',
      longPress: 'failed',
    });
    // Without an outbox id there is nothing to retry.
    expect(bubbleInteractionMode({ ...base, failed: true }).press).toBeNull();
  });

  it('a sending text can be cancelled on long press', () => {
    expect(bubbleInteractionMode({ ...base, sending: true, outboxId: 'o1' })).toEqual({
      press: null,
      longPress: 'cancelSending',
    });
  });

  it('voice plays on tap; the menu opens when anything is offered', () => {
    expect(bubbleInteractionMode({ ...base, isVoice: true })).toEqual({ press: 'voice', longPress: 'picker' });
  });

  it('nothing to offer: own bubble does nothing, incoming reports', () => {
    const nothing = { ...base, canReact: false, copyable: false, canSave: false };
    expect(bubbleInteractionMode(nothing).longPress).toBe('none');
    expect(bubbleInteractionMode({ ...nothing, isOwn: false }).longPress).toBe('report');
    expect(bubbleInteractionMode({ ...nothing, hasMenuActions: true }).longPress).toBe('picker');
  });
});

describe('bubbleCapabilities', () => {
  it('a plain text is copyable, opens the menu and takes a double tap', () => {
    expect(bubbleCapabilities(baseCapabilities)).toEqual({
      expired: false,
      failed: false,
      isVoice: false,
      copyable: true,
      mode: { press: null, longPress: 'picker' },
      nativeMenu: true,
      doubleTapEnabled: true,
    });
  });

  it('blank, voice and expired bubbles are not copyable', () => {
    expect(bubbleCapabilities({ ...baseCapabilities, body: '   ' }).copyable).toBe(false);
    const voice = bubbleCapabilities({ ...baseCapabilities, voiceDurationMs: 1200 });
    expect(voice.copyable).toBe(false);
    expect(voice.doubleTapEnabled).toBe(false);
    expect(voice.mode.press).toBe('voice');
    const expired = bubbleCapabilities({ ...baseCapabilities, outboxStatus: 'expired', outboxId: 'o1' });
    expect(expired.copyable).toBe(false);
    expect(expired.nativeMenu).toBe(false);
    expect(expired.doubleTapEnabled).toBe(false);
  });

  it('message actions alone keep the menu', () => {
    const offline = { ...baseCapabilities, canReact: false, canCopy: false, canSave: false };
    expect(bubbleCapabilities(offline).nativeMenu).toBe(false);
    expect(bubbleCapabilities({ ...offline, actions: { ...NO_ACTIONS, forward: true } }).nativeMenu).toBe(true);
  });
});

describe('bubbleAccessibilityActions', () => {
  const flags = {
    playable: false,
    playing: false,
    canReact: false,
    myEmoji: null,
    canSave: false,
    saved: false,
    copyable: false,
    reportable: false,
    retryable: false,
    deletable: false,
    showRepliedNix: false,
    showQuoted: false,
    messageActions: NO_ACTIONS,
  };

  it('lists every action in rotor order', () => {
    const names = bubbleAccessibilityActions(t, {
      ...flags,
      playable: true,
      canSave: true,
      copyable: true,
      reportable: true,
      retryable: true,
      deletable: true,
      showRepliedNix: true,
      showQuoted: true,
      messageActions: ALL_ACTIONS,
    }).map((action) => action.name);
    expect(names).toEqual([
      'showNix',
      'showQuoted',
      'reply',
      'activate',
      'toggleSave',
      'copy',
      'edit',
      'forward',
      'unsend',
      'report',
      'retry',
      'delete',
    ]);
  });

  it('offers every reaction, with removal for the current one', () => {
    const actions = bubbleAccessibilityActions(t, { ...flags, canReact: true, myEmoji: 'heart' });
    expect(actions.find((action) => action.name === 'react:heart')?.label).toContain('chat.removeReactionWith');
    expect(actions.find((action) => action.name === 'react:thumbsup')?.label).toContain('chat.reactWith');
  });

  it('labels play / pause and save / unsave by state', () => {
    const playing = bubbleAccessibilityActions(t, { ...flags, playable: true, playing: true });
    expect(playing[0]).toEqual({ name: 'activate', label: 'chat.voicePause' });
    const saved = bubbleAccessibilityActions(t, { ...flags, canSave: true, saved: true });
    expect(saved[0]).toEqual({ name: 'toggleSave', label: 'chat.unsaveMessage' });
  });
});

describe('runBubbleAccessibilityAction', () => {
  function handlers(): BubbleActionHandlers {
    return {
      activate: vi.fn(),
      react: vi.fn(),
      toggleSave: vi.fn(),
      copy: vi.fn(),
      report: vi.fn(),
      retry: vi.fn(),
      delete: vi.fn(),
      showNix: vi.fn(),
      showQuoted: vi.fn(),
      reply: vi.fn(),
      edit: vi.fn(),
      forward: vi.fn(),
      unsend: vi.fn(),
    };
  }

  it('routes reactions with their emoji', () => {
    const h = handlers();
    runBubbleAccessibilityAction('react:heart', h);
    expect(h.react).toHaveBeenCalledWith('heart');
  });

  it('routes simple actions and ignores unknown names', () => {
    const h = handlers();
    runBubbleAccessibilityAction('copy', h);
    runBubbleAccessibilityAction('magicTap', h);
    expect(h.copy).toHaveBeenCalledTimes(1);
    for (const [name, fn] of Object.entries(h)) {
      if (name !== 'copy') expect(fn).not.toHaveBeenCalled();
    }
  });
});

describe('quoted headers', () => {
  it('a reply to a NiX names whose NiX it was', () => {
    expect(
      bubbleNixReplyContext({
        replyToNixId: 'n1',
        replyToNixKind: 'video',
        replyToNixInTimeline: true,
        isOwn: true,
        expired: false,
      }),
    ).toEqual({ nixId: 'n1', kind: 'video', nixOwner: 'peer', inTimeline: true });
    expect(nixReplyTexts(t, true).label).toBe('chat.replyToPeerNix');
    expect(nixReplyTexts(t, false).label).toBe('chat.replyToYourNix');
  });

  it('a tombstone or a missing id has no NiX header', () => {
    const params = { replyToNixKind: 'photo', replyToNixInTimeline: false, isOwn: false } as const;
    expect(bubbleNixReplyContext({ ...params, replyToNixId: null, expired: false })).toBeNull();
    expect(bubbleNixReplyContext({ ...params, replyToNixId: 'n1', expired: true })).toBeNull();
  });

  it('a quoted voice message reads as voice', () => {
    expect(bubbleQuote(t, { quoteAuthor: 'Ola', quoteSnippet: 'x', quoteIsVoice: true, expired: false })).toEqual({
      author: 'Ola',
      text: 'chat.quotedVoice',
      a11y: 'chat.a11yReplyToMessage{"author":"Ola","text":"chat.quotedVoice"}',
    });
    expect(bubbleQuote(t, { quoteAuthor: null, quoteSnippet: 'x', quoteIsVoice: false, expired: false })).toBeNull();
    expect(bubbleQuote(t, { quoteAuthor: 'Ola', quoteSnippet: 'x', quoteIsVoice: false, expired: true })).toBeNull();
  });
});

describe('accessibility texts', () => {
  it('reads the body, a voice length, or nothing for a tombstone', () => {
    expect(bubbleAccessibilityBody(t, { expired: true, voiceDurationMs: null, body: 'a' })).toBe('');
    expect(bubbleAccessibilityBody(t, { expired: false, voiceDurationMs: null, body: 'a' })).toBe('a');
    expect(bubbleAccessibilityBody(t, { expired: false, voiceDurationMs: 12_000, body: '' })).toContain(
      'chat.voiceMessageA11y',
    );
  });

  it('names who saved the message', () => {
    expect(savedAccessibilityText(t, 'me', 'Ola')).toBe('chat.a11ySavedByYou');
    expect(savedAccessibilityText(t, 'peer', 'Ola')).toBe('chat.a11ySavedByPeer{"name":"Ola"}');
    expect(savedAccessibilityText(t, null, 'Ola')).toBeNull();
  });

  it('joins the quote contexts and the reactions into the label', () => {
    const label = bubbleAccessibilityLabel(t, {
      senderName: 'Ola',
      peerName: 'Ola',
      body: 'hej',
      expired: false,
      voiceDurationMs: null,
      nixReplyA11y: null,
      quoteA11y: 'quote',
      createdAt: '2026-12-08T10:00:00.000Z',
      locale: 'pl',
      edited: true,
      statusText: null,
      savedBy: null,
      reactions: [reaction('me', 'heart')],
      currentUserId: 'me',
    });
    expect(label).toContain('Ola');
    expect(label).toContain('hej');
    expect(label).toContain('quote');
    expect(label).toContain('chat.a11yEdited');
    expect(label).toContain('chat.a11yReactions');
  });

  it('finds the current user reaction', () => {
    expect(ownReactionEmoji([reaction('peer', 'heart'), reaction('me', 'question')], 'me')).toBe('question');
    expect(ownReactionEmoji([reaction('peer', 'heart')], 'me')).toBeNull();
  });
});

describe('bubbleRotorFlags', () => {
  it('failed outbox texts can be retried and deleted, never reported', () => {
    const capabilities = bubbleCapabilities({ ...baseCapabilities, outboxStatus: 'failed', outboxId: 'o1' });
    const flags = bubbleRotorFlags({
      capabilities,
      playing: false,
      canReact: false,
      myEmoji: null,
      canSave: false,
      savedBy: null,
      isOwn: true,
      outboxStatus: 'failed',
      outboxId: 'o1',
      nixReply: null,
      hasQuote: false,
      quoteInTimeline: false,
      actions: NO_ACTIONS,
    });
    expect(flags).toMatchObject({ retryable: true, deletable: true, reportable: false, playable: false });
  });

  it('incoming server messages are reportable; loaded quotes are reachable', () => {
    const flags = bubbleRotorFlags({
      capabilities: bubbleCapabilities({ ...baseCapabilities, isOwn: false }),
      playing: false,
      canReact: true,
      myEmoji: null,
      canSave: true,
      savedBy: 'peer',
      isOwn: false,
      outboxStatus: null,
      outboxId: null,
      nixReply: { nixId: 'n1', kind: 'photo', nixOwner: 'mine', inTimeline: true },
      hasQuote: true,
      quoteInTimeline: true,
      actions: NO_ACTIONS,
    });
    expect(flags).toMatchObject({
      reportable: true,
      saved: true,
      showRepliedNix: true,
      showQuoted: true,
      retryable: false,
      deletable: false,
    });
  });
});

describe('bubbleMenuItemKeys', () => {
  it('follows the Messages order', () => {
    expect(
      bubbleMenuItemKeys({ actions: ALL_ACTIONS, copyable: true, canSave: true, isOwn: false, outboxStatus: null }),
    ).toEqual(['reply', 'copy', 'edit', 'forward', 'save', 'unsend', 'report']);
  });

  it('never reports my own or a local message', () => {
    const params = { actions: NO_ACTIONS, copyable: false, canSave: false };
    expect(bubbleMenuItemKeys({ ...params, isOwn: true, outboxStatus: null })).toEqual([]);
    expect(bubbleMenuItemKeys({ ...params, isOwn: false, outboxStatus: 'sending' })).toEqual([]);
  });
});
