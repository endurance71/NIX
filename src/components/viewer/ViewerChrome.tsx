import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, Keyboard, Text, View, type ViewStyle } from 'react-native';
import Animated, {
  useAnimatedKeyboard,
  useAnimatedStyle,
  type AnimatedStyle,
} from 'react-native-reanimated';
import type { ViewerScreenViewModel } from '../../hooks/useViewerScreen';
import { ViewerSegmentTimerHud } from './ViewerSegmentTimerHud';
import { ViewerReplyField, type ViewerReplyFieldRef } from './ViewerReplyField';
import { ViewerEmojiRow } from './ViewerEmojiRow';
import { VIEWER_AVATAR_SIZE, VIEWER_CHROME_BUTTON_SIZE } from './viewerScreen.styles';
import { NativeChromeIconButton } from '../ui/native-chrome-icon-button';
import { NativeGlassPill } from '../ui/native-glass-pill';
import { AvatarCircle } from '../ui/avatar-circle';
import { selection } from '../../lib/haptics';
import type { MessageReactionEmoji } from '../../types/database.types';
import { TEXT_MESSAGE_MAX_LENGTH } from '../../services/textMessageService';
import { MESSAGE_REACTION_GLYPHS } from '../../services/messageReactionService';
import { APP_ICON_SIZE } from '../../theme/app-icons';

const HUD_TOP_GAP = 8;
const HEADER_TOP_GAP = 18;
const TOP_SCRIM_EXTRA = 96;
const BOTTOM_SCRIM_EXTRA = 120;

function ViewerHeader({ vm }: { vm: ViewerScreenViewModel }) {
  const { t } = useTranslation();
  const sender = vm.sender;
  const top = vm.insets.top + (vm.queue.length > 1 ? HEADER_TOP_GAP : HUD_TOP_GAP);
  const senderA11y = [sender?.name, sender?.timeLabel, vm.isReplay ? t('viewer.replay') : null]
    .filter(Boolean)
    .join(', ');
  const chromeButton = {
    size: VIEWER_CHROME_BUTTON_SIZE,
    iconSize: APP_ICON_SIZE.lg,
    backgroundColor: vm.colors.cameraControlBackground,
    tintColor: vm.colors.cameraControlTint,
  };
  return (
    <View style={[vm.styles.header, { top }]} pointerEvents="box-none">
      <View
        style={vm.styles.senderInfo}
        accessible={Boolean(senderA11y)}
        accessibilityLabel={senderA11y || undefined}
        accessibilityRole="header">
        {sender ? (
          <AvatarCircle
            size={VIEWER_AVATAR_SIZE}
            url={sender.avatarUrl}
            storagePath={sender.avatarPath}
            emoji={sender.avatarEmoji}
            fallbackInitial={sender.fallbackInitial}
          />
        ) : null}
        <View style={vm.styles.senderText}>
          {sender?.name ? (
            <Text
              style={vm.styles.senderName}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.85}>
              {sender.name}
            </Text>
          ) : null}
          {sender?.timeLabel ? (
            <Text style={vm.styles.senderTime} numberOfLines={1}>
              {sender.timeLabel}
            </Text>
          ) : null}
        </View>
        {vm.isReplay ? (
          // Spoken through the header's combined label.
          <NativeGlassPill
            label={t('viewer.replay')}
            tintColor={vm.colors.cameraControlTint}
            fill={vm.colors.viewerChromeFill}
            textStyle="caption"
            size="compact"
            accessibilityHidden
          />
        ) : null}
      </View>
      <View style={vm.styles.headerButtons}>
        {vm.isVideoSlide ? (
          <NativeChromeIconButton
            {...chromeButton}
            name={vm.soundOn ? 'speakerOn' : 'speakerOff'}
            accessibilityLabel={vm.soundOn ? t('viewer.soundOff') : t('viewer.soundOn')}
            onPress={vm.toggleSound}
          />
        ) : null}
        {vm.safetyAvailable ? (
          <NativeChromeIconButton
            {...chromeButton}
            name="more"
            accessibilityLabel={t('viewer.moreA11y')}
            onPress={vm.openSafetyMenu}
            disabled={vm.safetyBusy}
          />
        ) : null}
        <NativeChromeIconButton
          {...chromeButton}
          name="close"
          accessibilityLabel={t('viewer.close')}
          onPress={() => vm.leaveViewer('close_button')}
        />
      </View>
    </View>
  );
}

function ViewerBottomBar({
  vm,
  onReacted,
}: {
  vm: ViewerScreenViewModel;
  onReacted: (emoji: MessageReactionEmoji) => void;
}) {
  const { t } = useTranslation();
  const inputRef = useRef<ViewerReplyFieldRef>(null);
  const [sending, setSending] = useState(false);
  // Return and the emoji row can fire in the same frame; React state would let both through.
  const sendingRef = useRef(false);
  const keyboard = useAnimatedKeyboard();
  const bottomInset = vm.insets.bottom;
  const liftStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -Math.max(0, keyboard.height.get() - bottomInset) }],
  }));
  const showSave = vm.canSaveToGallery && Boolean(vm.imageUrl) && !vm.imageLoadError;
  if (!vm.canReply && !showSave) return null;

  // Back to the NiX: the keyboard closes and playback resumes.
  const backToNix = () => {
    inputRef.current?.blur();
    Keyboard.dismiss();
  };

  const send = (body: string) => {
    if (sendingRef.current || !body.trim()) return;
    sendingRef.current = true;
    setSending(true);
    void vm
      .sendReply(body)
      .then((sent) => {
        if (!sent) return;
        inputRef.current?.clear();
        backToNix();
      })
      .finally(() => {
        sendingRef.current = false;
        setSending(false);
      });
  };

  const react = (emoji: MessageReactionEmoji) => {
    if (sendingRef.current) return;
    const glyph = MESSAGE_REACTION_GLYPHS[emoji];
    const removing = vm.nixReaction === emoji;
    selection();
    // Confirmation right away (the write is optimistic); a typed draft stays in the field.
    if (!removing) onReacted(emoji);
    backToNix();
    sendingRef.current = true;
    setSending(true);
    void vm
      .reactToNix(emoji)
      .then((outcome) => {
        if (outcome.status === 'added' || outcome.status === 'updated') {
          AccessibilityInfo.announceForAccessibility(t('viewer.nixReactionSet', { emoji: glyph }));
        } else if (outcome.status === 'removed') {
          AccessibilityInfo.announceForAccessibility(t('viewer.nixReactionRemoved'));
        }
      })
      .finally(() => {
        sendingRef.current = false;
        setSending(false);
      });
  };

  const ownReaction =
    vm.emojiMode === 'reaction' && vm.nixReaction && !vm.replyFocused
      ? {
          glyph: MESSAGE_REACTION_GLYPHS[vm.nixReaction],
          accessibilityLabel: t('viewer.nixReactionOwnA11y', {
            emoji: MESSAGE_REACTION_GLYPHS[vm.nixReaction],
          }),
          onPress: () => inputRef.current?.focus(),
        }
      : null;

  return (
    <Animated.View style={[vm.styles.bottomBar, { bottom: bottomInset + 12 }, liftStyle]}>
      {vm.canReply && vm.replyFocused ? (
        <ViewerEmojiRow
          mode={vm.emojiMode}
          selected={vm.nixReaction}
          disabled={sending}
          onPick={(emoji) =>
            vm.emojiMode === 'reaction' ? react(emoji) : send(MESSAGE_REACTION_GLYPHS[emoji])
          }
          fill={vm.colors.cameraControlBackground}
          selectedFill={vm.colors.accent}
        />
      ) : null}
      <View style={vm.styles.bottomRow}>
        {vm.canReply ? (
          <ViewerReplyField
            ref={inputRef}
            placeholder={t('viewer.replyPlaceholder')}
            accessibilityLabel={t('viewer.replyA11y')}
            maxLength={TEXT_MESSAGE_MAX_LENGTH}
            editable={!sending}
            onSubmit={send}
            onFocusChange={vm.setReplyFocused}
            trailing={ownReaction}
            textColor={vm.colors.cameraControlTint}
            placeholderColor={vm.colors.cinemaSecondaryLabel}
            fill={vm.colors.cameraControlBackground}
          />
        ) : (
          <View style={{ flex: 1 }} />
        )}
        {vm.canReply ? (
          <NativeChromeIconButton
            name="cameraFill"
            accessibilityLabel={t('viewer.replyWithNix')}
            onPress={vm.replyWithNix}
            disabled={vm.closing}
            size={VIEWER_CHROME_BUTTON_SIZE}
            iconSize={APP_ICON_SIZE.lg}
            backgroundColor={vm.colors.cameraControlBackground}
            tintColor={vm.colors.cameraControlTint}
          />
        ) : null}
        {showSave ? (
          <NativeChromeIconButton
            name="saveToPhotos"
            accessibilityLabel={vm.saveToGalleryA11y}
            onPress={vm.saveToGallery}
            busy={vm.isSavingToGallery}
            disabled={vm.closing || !vm.imageReady}
            size={VIEWER_CHROME_BUTTON_SIZE}
            iconSize={APP_ICON_SIZE.lg}
            backgroundColor={vm.colors.cameraControlBackground}
            tintColor={vm.colors.cameraControlTint}
          />
        ) : null}
      </View>
    </Animated.View>
  );
}

/** Scrims, segment HUD, sender header and reply bar; fades with the swipe-down dismiss. */
export function ViewerChrome({
  vm,
  chromeStyle,
  onReacted,
}: {
  vm: ViewerScreenViewModel;
  chromeStyle: AnimatedStyle<ViewStyle>;
  onReacted: (emoji: MessageReactionEmoji) => void;
}) {
  const topScrimHeight = vm.insets.top + TOP_SCRIM_EXTRA;
  const bottomScrimHeight = vm.insets.bottom + BOTTOM_SCRIM_EXTRA;
  return (
    <Animated.View style={[vm.styles.chromeLayer, chromeStyle]} pointerEvents="box-none">
      <View style={[vm.styles.topScrim, { height: topScrimHeight }]} pointerEvents="none" />
      {vm.canReply ? (
        <View style={[vm.styles.bottomScrim, { height: bottomScrimHeight }]} pointerEvents="none" />
      ) : null}
      <ViewerSegmentTimerHud
        queue={vm.queue}
        slideIndex={vm.slideIndex}
        topOffset={vm.insets.top + HUD_TOP_GAP}
        styles={{
          hud: vm.styles.hud,
          segmentTrack: vm.styles.segmentTrack,
          segmentFillDone: vm.styles.segmentFillDone,
          segmentFillActive: vm.styles.segmentFillActive,
        }}
        activeSegmentFillStyle={vm.activeSegmentFillStyle}
        accessibilityValueText={vm.slidePositionLabel}
      />
      <ViewerHeader vm={vm} />
      <ViewerBottomBar vm={vm} onReacted={onReacted} />
    </Animated.View>
  );
}
