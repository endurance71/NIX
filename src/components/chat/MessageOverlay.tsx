import { useEffect, useRef, type ReactElement, type RefObject } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View, type ViewInstance, type ViewStyle } from 'react-native';
import { BlurView } from 'expo-blur';
import { GlassView } from 'expo-glass-effect';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type AnimatedStyle,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '../../hooks/useAppTheme';
import { canUseLiquidGlass } from '../../lib/liquidGlass';
import {
  MESSAGE_OVERLAY_BAR_HEIGHT as BAR_HEIGHT,
  MESSAGE_OVERLAY_BAR_PADDING as BAR_PADDING,
  MESSAGE_OVERLAY_SLOT as SLOT,
  layoutMessageOverlay,
  type MessageOverlayLayout,
} from '../../lib/messageOverlayLayout';
import { MESSAGE_REACTION_EMOJIS, MESSAGE_REACTION_GLYPHS } from '../../services/messageReactionService';
import { appleUiSpring, duration, useMotionEnabled } from '../../theme/motion';
import type { MessageReactionEmoji } from '../../types/database.types';
import { MessageActionMenu, type MessageActionMenuItem } from './MessageActionMenu';

/** The held bubble lifts a little above the blur, like a context-menu preview. */
const LIFT_SCALE = 1.03;

/** The bubble the overlay opens on, in the chat root's coordinates. */
export type MessageOverlayTarget = {
  messageId: string;
  isOwn: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  rootWidth: number;
  rootHeight: number;
};

/**
 * `tapback`: double tap — only the large emoji bar (iMessage).
 * `menu`: long press — the chat blurs, a clear copy of the bubble lifts, the emoji bar sits above
 * it and the action menu below (or both above near the composer).
 */
export type MessageOverlayRequest = {
  mode: 'tapback' | 'menu';
  target: MessageOverlayTarget;
  canReact: boolean;
  /** The bubble drawn above the blur (menu mode). */
  preview: ReactElement | null;
  actions: readonly MessageActionMenuItem[];
};

/** The blurred chat behind a long-pressed bubble (menu mode). */
function OverlayBlur({ fadeStyle }: { fadeStyle: AnimatedStyle<ViewStyle> }) {
  const { colorScheme } = useAppTheme();
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, fadeStyle]}>
      <BlurView
        intensity={40}
        tint={colorScheme === 'dark' ? 'systemThinMaterialDark' : 'systemThinMaterialLight'}
        style={StyleSheet.absoluteFill}
      />
    </Animated.View>
  );
}

/** The large Tapback bar: one slot per reaction, on glass where the system offers it. */
function ReactionBar({
  layout,
  popStyle,
  selectedEmoji,
  firstRef,
  onSelect,
}: {
  layout: MessageOverlayLayout;
  popStyle: AnimatedStyle<ViewStyle>;
  selectedEmoji: MessageReactionEmoji | null;
  /** The first slot takes VoiceOver focus when the overlay opens. */
  firstRef: RefObject<ViewInstance | null>;
  onSelect: (emoji: MessageReactionEmoji) => void;
}) {
  const { colors } = useAppTheme();
  const { t } = useTranslation();
  const useGlass = canUseLiquidGlass();
  const emoji = (
    <View style={styles.row}>
      {MESSAGE_REACTION_EMOJIS.map((value, index) => {
        const selected = selectedEmoji === value;
        const glyph = MESSAGE_REACTION_GLYPHS[value];
        return (
          <Pressable
            key={value}
            ref={index === 0 ? firstRef : undefined}
            onPress={() => onSelect(value)}
            accessibilityRole="button"
            accessibilityLabel={
              selected ? t('chat.removeReactionWith', { emoji: glyph }) : t('chat.reactWith', { emoji: glyph })
            }
            accessibilityState={{ selected }}
            style={({ pressed }) => [
              styles.slot,
              selected ? { backgroundColor: colors.systemFill } : null,
              pressed ? styles.pressed : null,
            ]}>
            <Text style={styles.glyph}>{glyph}</Text>
          </Pressable>
        );
      })}
    </View>
  );
  return (
    <Animated.View
      style={[
        styles.bar,
        { left: layout.barLeft, top: layout.barTop, width: layout.barWidth, transformOrigin: layout.barTransformOrigin },
        popStyle,
      ]}>
      {useGlass ? (
        <GlassView style={styles.glass} glassEffectStyle="regular" isInteractive>
          {emoji}
        </GlassView>
      ) : (
        <View style={[styles.glass, { backgroundColor: colors.secondarySystemBackground }]}>{emoji}</View>
      )}
    </Animated.View>
  );
}

export function MessageOverlay({
  request,
  minTop,
  bottomLimit,
  selectedEmoji,
  onSelect,
  onDismiss,
}: {
  request: MessageOverlayRequest;
  /** Below the transparent navigation bar. */
  minTop: number;
  /** Above the home indicator. */
  bottomLimit: number;
  selectedEmoji: MessageReactionEmoji | null;
  onSelect: (emoji: MessageReactionEmoji) => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const motionEnabled = useMotionEnabled();
  const { target, mode, canReact } = request;
  const isMenu = mode === 'menu';
  const actions = isMenu ? request.actions : [];
  const layout = layoutMessageOverlay({ target, isMenu, canReact, actions, minTop, bottomLimit });

  const progress = useSharedValue(motionEnabled ? 0 : 1);
  const firstRef = useRef<ViewInstance>(null);
  const closingRef = useRef(false);

  useEffect(() => {
    if (motionEnabled) progress.set(withSpring(1, appleUiSpring));
    const frame = requestAnimationFrame(() => {
      if (firstRef.current) AccessibilityInfo.sendAccessibilityEvent(firstRef.current, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [motionEnabled, progress]);

  /** Folds everything back into the bubble, then removes the overlay and runs `after`. */
  const close = (after?: () => void) => {
    if (closingRef.current) return;
    closingRef.current = true;
    const finish = () => {
      onDismiss();
      after?.();
    };
    if (!motionEnabled) {
      finish();
      return;
    }
    progress.set(
      withTiming(0, { duration: duration.fast, easing: Easing.in(Easing.cubic) }, (finished) => {
        if (finished) scheduleOnRN(finish);
      }),
    );
  };

  const select = (value: MessageReactionEmoji) => {
    // The reaction lands at once (badge on the bubble); the overlay then folds away.
    onSelect(value);
    close();
  };

  // Scale only on glass (never opacity on a GlassView ancestor, expo-glass-effect).
  const popStyle = useAnimatedStyle(() => ({
    transform: [{ scale: Math.max(0.001, progress.get()) }],
  }));
  const fadeStyle = useAnimatedStyle(() => ({ opacity: Math.min(1, Math.max(0, progress.get())) }));
  const liftStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 + (LIFT_SCALE - 1) * Math.min(1, Math.max(0, progress.get())) }],
  }));

  return (
    <View style={StyleSheet.absoluteFill} accessibilityViewIsModal onAccessibilityEscape={() => close()}>
      {isMenu ? <OverlayBlur fadeStyle={fadeStyle} /> : null}
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={() => close()}
        accessibilityRole="button"
        accessibilityLabel={t('chat.closeReactions')}
      />
      {isMenu && request.preview ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.preview,
            {
              left: target.x,
              top: target.y,
              width: target.width,
              alignItems: layout.previewAlignItems,
              transformOrigin: layout.previewTransformOrigin,
            },
            liftStyle,
          ]}>
          {request.preview}
        </Animated.View>
      ) : null}
      {canReact ? (
        <ReactionBar
          layout={layout}
          popStyle={popStyle}
          selectedEmoji={selectedEmoji}
          firstRef={firstRef}
          onSelect={select}
        />
      ) : null}
      {actions.length > 0 ? (
        <Animated.View
          style={[
            styles.menu,
            {
              left: layout.menuLeft,
              top: layout.menuTop,
              transformOrigin: layout.menuTransformOrigin,
            },
            popStyle,
          ]}>
          <MessageActionMenu
            items={actions.map((item) => ({ ...item, onPress: () => close(item.onPress) }))}
            focusRef={canReact ? undefined : firstRef}
          />
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  preview: {
    position: 'absolute',
  },
  bar: {
    position: 'absolute',
    height: BAR_HEIGHT,
  },
  menu: {
    position: 'absolute',
  },
  glass: {
    flex: 1,
    borderRadius: BAR_HEIGHT / 2,
    borderCurve: 'continuous',
    overflow: 'hidden',
    justifyContent: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingHorizontal: BAR_PADDING,
  },
  slot: {
    width: SLOT - 4,
    height: SLOT - 4,
    borderRadius: (SLOT - 4) / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    transform: [{ scale: 1.18 }],
  },
  glyph: {
    fontSize: 32,
    lineHeight: 40,
  },
});
