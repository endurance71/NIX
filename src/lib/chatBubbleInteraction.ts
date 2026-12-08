import type { TFunction } from 'i18next';
import {
  MESSAGE_REACTION_EMOJIS,
  MESSAGE_REACTION_GLYPHS,
} from '../services/messageReactionService';
import type { MessageReaction, MessageReactionEmoji } from '../types/database.types';
import { chatMessageAccessibilityLabel } from './chatMessageA11y';
import type { ChatMessageActions } from './chatMessageActions';
import { formatVoiceDuration } from './chatMessageExtras';
import type { ChatNixReplyContext } from './chatNixReply';
import type { ChatOutboxStatus } from './chatOutboxMessages';
import { formatChatTime } from './chatTimeline';

type Translate = TFunction;

/**
 * Pure decisions of one chat text bubble: what a tap / long press does, what the VoiceOver rotor
 * and the label say, and the quoted headers above it. The bubble component only renders them.
 */

export type BubbleAccessibilityAction = { name: string; label: string };

export type BubbleRotorFlags = {
  playable: boolean;
  playing: boolean;
  canReact: boolean;
  myEmoji: MessageReactionEmoji | null;
  canSave: boolean;
  saved: boolean;
  copyable: boolean;
  reportable: boolean;
  retryable: boolean;
  deletable: boolean;
  showRepliedNix: boolean;
  showQuoted: boolean;
  messageActions: ChatMessageActions;
};

/** VoiceOver rotor actions of a bubble; `activate` (play / pause) only for a voice message. */
export function bubbleAccessibilityActions(t: Translate, flags: BubbleRotorFlags): BubbleAccessibilityAction[] {
  const actions: BubbleAccessibilityAction[] = [];
  if (flags.showRepliedNix) actions.push({ name: 'showNix', label: t('chat.replyShowNix') });
  if (flags.showQuoted) actions.push({ name: 'showQuoted', label: t('chat.replyShowMessage') });
  if (flags.messageActions.reply) actions.push({ name: 'reply', label: t('chat.reply') });
  if (flags.playable) {
    actions.push({ name: 'activate', label: flags.playing ? t('chat.voicePause') : t('chat.voicePlay') });
  }
  if (flags.canReact) {
    for (const emoji of MESSAGE_REACTION_EMOJIS) {
      const glyph = MESSAGE_REACTION_GLYPHS[emoji];
      actions.push({
        name: `react:${emoji}`,
        label:
          flags.myEmoji === emoji
            ? t('chat.removeReactionWith', { emoji: glyph })
            : t('chat.reactWith', { emoji: glyph }),
      });
    }
  }
  if (flags.canSave) {
    actions.push({ name: 'toggleSave', label: flags.saved ? t('chat.unsaveMessage') : t('chat.saveMessage') });
  }
  if (flags.copyable) actions.push({ name: 'copy', label: t('chat.copy') });
  if (flags.messageActions.edit) actions.push({ name: 'edit', label: t('chat.edit') });
  if (flags.messageActions.forward) actions.push({ name: 'forward', label: t('chat.forward') });
  if (flags.messageActions.unsend) actions.push({ name: 'unsend', label: t('chat.unsend') });
  if (flags.reportable) actions.push({ name: 'report', label: t('chat.reportMessage') });
  if (flags.retryable) actions.push({ name: 'retry', label: t('chat.retrySend') });
  if (flags.deletable) actions.push({ name: 'delete', label: t('chat.deleteFailed') });
  return actions;
}

export type BubbleActionHandlers = {
  activate: () => void;
  react: (emoji: MessageReactionEmoji) => void;
  toggleSave: () => void;
  copy: () => void;
  report: () => void;
  retry: () => void;
  delete: () => void;
  showNix: () => void;
  showQuoted: () => void;
  reply: () => void;
  edit: () => void;
  forward: () => void;
  unsend: () => void;
};

const SIMPLE_BUBBLE_ACTIONS = [
  'activate',
  'toggleSave',
  'copy',
  'report',
  'retry',
  'delete',
  'showNix',
  'showQuoted',
  'reply',
  'edit',
  'forward',
  'unsend',
] as const;

/** Runs the handler of a rotor action by its name (`react:<emoji>` or a simple action). */
export function runBubbleAccessibilityAction(name: string, handlers: BubbleActionHandlers) {
  if (name.startsWith('react:')) {
    handlers.react(name.slice('react:'.length) as MessageReactionEmoji);
    return;
  }
  if ((SIMPLE_BUBBLE_ACTIONS as readonly string[]).includes(name)) {
    handlers[name as (typeof SIMPLE_BUBBLE_ACTIONS)[number]]();
  }
}

export type BubbleInteractionMode = {
  /** Tombstone: confirm removal; failed: retry; voice: play / pause; plain text: nothing. */
  press: 'expired' | 'retry' | 'voice' | null;
  longPress: 'expired' | 'failed' | 'cancelSending' | 'report' | 'none' | 'picker';
};

export function bubbleInteractionMode(params: {
  expired: boolean;
  failed: boolean;
  outboxId: string | null;
  isVoice: boolean;
  canReact: boolean;
  copyable: boolean;
  canSave: boolean;
  isOwn: boolean;
  sending: boolean;
  /** Reply / edit / unsend / forward: the menu has something to offer. */
  hasMenuActions: boolean;
}): BubbleInteractionMode {
  if (params.expired) return { press: 'expired', longPress: 'expired' };
  if (params.failed && params.outboxId) return { press: 'retry', longPress: 'failed' };
  // Still waiting for moderation / delivery: the sender may cancel it.
  if (params.sending && params.outboxId) return { press: null, longPress: 'cancelSending' };
  const press = params.isVoice ? 'voice' : null;
  // Offline or still sending: no reactions, but Copy / Save (and Report) stay available.
  if (!params.canReact && !params.copyable && !params.canSave && !params.hasMenuActions) {
    return { press, longPress: params.isOwn ? 'none' : 'report' };
  }
  return { press, longPress: 'picker' };
}

export type BubbleCapabilities = {
  expired: boolean;
  failed: boolean;
  isVoice: boolean;
  copyable: boolean;
  mode: BubbleInteractionMode;
  /** Long press opens the overlay menu (blur, lifted bubble, emoji bar and actions). */
  nativeMenu: boolean;
  /** Two quick taps open the Tapback bar (text bubbles with nothing else on a tap). */
  doubleTapEnabled: boolean;
};

/** What a bubble offers right now, from its outbox state, content and the chat's capabilities. */
export function bubbleCapabilities(params: {
  body: string;
  outboxStatus: ChatOutboxStatus | null;
  outboxId: string | null;
  isOwn: boolean;
  canReact: boolean;
  canCopy: boolean;
  canSave: boolean;
  voiceDurationMs: number | null;
  actions: ChatMessageActions;
}): BubbleCapabilities {
  const { outboxStatus, actions } = params;
  const expired = outboxStatus === 'expired';
  const failed = outboxStatus === 'failed';
  const isVoice = params.voiceDurationMs !== null;
  const copyable = params.canCopy && !isVoice && !expired && params.body.trim().length > 0;
  const mode = bubbleInteractionMode({
    expired,
    failed,
    outboxId: params.outboxId,
    isVoice,
    canReact: params.canReact,
    copyable,
    canSave: params.canSave,
    isOwn: params.isOwn,
    sending: outboxStatus === 'sending',
    hasMenuActions: actions.reply || actions.edit || actions.unsend || actions.forward,
  });
  return {
    expired,
    failed,
    isVoice,
    copyable,
    mode,
    nativeMenu: mode.longPress === 'picker',
    doubleTapEnabled: params.canReact && !isVoice && mode.press === null,
  };
}

/** The current user's reaction on a message, or `null`. */
export function ownReactionEmoji(
  reactions: readonly MessageReaction[],
  currentUserId: string,
): MessageReactionEmoji | null {
  return reactions.find((reaction) => reaction.user_id === currentUserId)?.emoji ?? null;
}

/** The quoted NiX header of a reply; a tombstone shows none. */
export function bubbleNixReplyContext(params: {
  replyToNixId: string | null;
  replyToNixKind: ChatNixReplyContext['kind'];
  replyToNixInTimeline: boolean;
  isOwn: boolean;
  expired: boolean;
}): ChatNixReplyContext | null {
  if (!params.replyToNixId || params.expired) return null;
  return {
    nixId: params.replyToNixId,
    kind: params.replyToNixKind,
    nixOwner: params.isOwn ? 'peer' : 'mine',
    inTimeline: params.replyToNixInTimeline,
  };
}

/** Pill text and VoiceOver text of a reply's quoted header. */
export function nixReplyTexts(t: Translate, isOwn: boolean): { label: string; a11y: string } {
  // My reply answers the peer's NiX; the peer's reply answers mine (see chatNixReplyContext).
  // The pill carries no name: in a 1:1 chat it is redundant, and Polish would need the genitive
  // ("od Damiana") — the undeclined name read wrong and truncated the pill.
  return isOwn
    ? { label: t('chat.replyToPeerNix'), a11y: t('chat.a11yReplyToPeerNix') }
    : { label: t('chat.replyToYourNix'), a11y: t('chat.a11yReplyToYourNix') };
}

export type BubbleQuote = {
  author: string;
  /** The quoted snippet, or „Wiadomość głosowa” for a quoted voice message. */
  text: string;
  a11y: string;
};

/** The quoted chat message above a reply; `null` without a quote and on a tombstone. */
export function bubbleQuote(
  t: Translate,
  params: { quoteAuthor: string | null; quoteSnippet: string; quoteIsVoice: boolean; expired: boolean },
): BubbleQuote | null {
  if (params.quoteAuthor === null || params.expired) return null;
  const text = params.quoteIsVoice ? t('chat.quotedVoice') : params.quoteSnippet;
  return {
    author: params.quoteAuthor,
    text,
    a11y: t('chat.a11yReplyToMessage', { author: params.quoteAuthor, text }),
  };
}

/** What VoiceOver reads as the content: the text, „Wiadomość głosowa, 0:12”, or nothing. */
export function bubbleAccessibilityBody(
  t: Translate,
  params: { expired: boolean; voiceDurationMs: number | null; body: string },
): string {
  if (params.expired) return '';
  if (params.voiceDurationMs !== null) {
    return t('chat.voiceMessageA11y', { duration: formatVoiceDuration(params.voiceDurationMs) });
  }
  return params.body;
}

/** VoiceOver text of the save state, or `null`. */
export function savedAccessibilityText(
  t: Translate,
  savedBy: 'me' | 'peer' | null,
  peerName: string,
): string | null {
  if (savedBy === 'me') return t('chat.a11ySavedByYou');
  if (savedBy === 'peer') return t('chat.a11ySavedByPeer', { name: peerName });
  return null;
}

/** The full VoiceOver label of a text bubble (sender, content, quotes, time, state, reactions). */
export function bubbleAccessibilityLabel(
  t: Translate,
  params: {
    senderName: string;
    peerName: string;
    body: string;
    expired: boolean;
    voiceDurationMs: number | null;
    nixReplyA11y: string | null;
    quoteA11y: string | null;
    createdAt: string;
    locale: string;
    edited: boolean;
    statusText: string | null;
    savedBy: 'me' | 'peer' | null;
    reactions: readonly MessageReaction[];
    currentUserId: string;
  },
): string {
  return chatMessageAccessibilityLabel({
    sender: params.senderName,
    body: bubbleAccessibilityBody(t, params),
    replyContext: [params.nixReplyA11y, params.quoteA11y].filter(Boolean).join(', ') || null,
    time: formatChatTime(params.createdAt, params.locale),
    edited: params.edited ? t('chat.a11yEdited') : null,
    status: params.statusText,
    saved: savedAccessibilityText(t, params.savedBy, params.peerName),
    reactions: params.reactions.map((reaction) => ({
      glyph: MESSAGE_REACTION_GLYPHS[reaction.emoji],
      by: reaction.user_id === params.currentUserId ? t('chat.a11yYou') : params.peerName,
    })),
    formatReactions: (list) => t('chat.a11yReactions', { list }),
  });
}

/** Rotor flags of a bubble, from its capabilities and state. */
export function bubbleRotorFlags(params: {
  capabilities: BubbleCapabilities;
  playing: boolean;
  canReact: boolean;
  myEmoji: MessageReactionEmoji | null;
  canSave: boolean;
  savedBy: 'me' | 'peer' | null;
  isOwn: boolean;
  outboxStatus: ChatOutboxStatus | null;
  outboxId: string | null;
  nixReply: ChatNixReplyContext | null;
  hasQuote: boolean;
  quoteInTimeline: boolean;
  actions: ChatMessageActions;
}): BubbleRotorFlags {
  const { capabilities } = params;
  const { expired, failed } = capabilities;
  return {
    playable: capabilities.isVoice && !expired && !failed,
    playing: params.playing,
    canReact: params.canReact,
    myEmoji: params.myEmoji,
    canSave: params.canSave,
    saved: params.savedBy !== null,
    copyable: capabilities.copyable,
    reportable: !params.isOwn && params.outboxStatus === null,
    retryable: failed && params.outboxId !== null,
    deletable: (failed || expired) && params.outboxId !== null,
    showRepliedNix: params.nixReply?.inTimeline === true,
    showQuoted: params.hasQuote && params.quoteInTimeline,
    messageActions: params.actions,
  };
}

export type BubbleMenuItemKey = 'reply' | 'copy' | 'edit' | 'forward' | 'save' | 'unsend' | 'report';

/**
 * The long-press menu entries in Messages order: Reply, Copy, Edit, Forward, Save, then the
 * destructive Undo Send / Report.
 */
export function bubbleMenuItemKeys(params: {
  actions: ChatMessageActions;
  copyable: boolean;
  canSave: boolean;
  isOwn: boolean;
  outboxStatus: ChatOutboxStatus | null;
}): BubbleMenuItemKey[] {
  const keys: BubbleMenuItemKey[] = [];
  if (params.actions.reply) keys.push('reply');
  if (params.copyable) keys.push('copy');
  if (params.actions.edit) keys.push('edit');
  if (params.actions.forward) keys.push('forward');
  if (params.canSave) keys.push('save');
  if (params.actions.unsend) keys.push('unsend');
  if (!params.isOwn && params.outboxStatus === null) keys.push('report');
  return keys;
}
