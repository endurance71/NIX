import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { BlurView } from 'expo-blur';
import { SymbolView } from 'expo-symbols';
import { useTranslation } from 'react-i18next';
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  SlideInRight,
  SlideOutLeft,
  ZoomIn,
  cancelAnimation,
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { Host } from '@expo/ui';
import { Button, Text as SwiftText, VStack } from '@expo/ui/swift-ui';
import {
  Animation,
  animation,
  buttonStyle,
  controlSize,
  disabled as swiftDisabled,
  font,
  foregroundStyle,
  frame,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import { usePushNotifications } from '../../context/pushNotifications';
import { useAppTheme } from '../../hooks/useAppTheme';
import { selection, tap } from '../../lib/haptics';
import { canUseLiquidGlass } from '../../lib/liquidGlass';
import {
  WELCOME_SETUP_STEPS as STEPS,
  buildWelcomeSetupSummary,
  resolveWelcomeSetupPrimary,
  type WelcomeSetupStep,
  type WelcomeSetupSummary,
} from '../../lib/welcomeSetup';
import { useStageInk } from '../brand/stageInk';
import { useAnimatedColor } from '../brand/useAnimatedColor';
import { APP_ICON_SIZE, resolveAppIconName, type AppIconName } from '../../theme/app-icons';
import { ACCENT_PRESETS, resolveAccentColor, type AccentPresetId } from '../../theme/accent-presets';
import { useMotionEnabled } from '../../theme/motion';
import { APP_FONT_FAMILY, typography } from '../../theme/typography';
import { useCameraAccess, useExclusiveTask, useSuccessWhenGranted, useWelcomeSetupChoices } from './welcomeSetupHooks';

export type { WelcomeSetupSummary } from '../../lib/welcomeSetup';

/**
 * After the tour: a few native set-up steps (notifications, camera and microphone, account
 * privacy, Memories), each with an animated symbol, a short why, and native buttons. Choices
 * apply right away.
 *
 * Guideline 5.1.1(iv): a permission step only explains. Its one button reads "Continue"; the first
 * tap always shows the system prompt (there is no "Not Now"), and whatever the answer, the next
 * tap moves on. Nothing here points to Settings.
 */
export function WelcomeSetup({
  topInset,
  bottomInset,
  onDone,
}: {
  topInset: number;
  bottomInset: number;
  onDone: (summary: WelcomeSetupSummary) => void;
}) {
  const ink = useStageInk();
  const { t } = useTranslation();
  const { colors, accentPresetId } = useAppTheme();
  const motionEnabled = useMotionEnabled();
  const push = usePushNotifications();
  const choices = useWelcomeSetupChoices();
  const [index, setIndex] = useState(0);
  const camera = useCameraAccess();
  // Read only in handlers: once asked, the next tap moves on whatever the answer was.
  const notificationsAskedRef = useRef(false);
  const { busy, run } = useExclusiveTask();
  const step = STEPS[index];
  // Already on (granted): the step says so and waits for Continue; it never moves on by itself.
  const primary = resolveWelcomeSetupPrimary(step, push.state, camera.access);
  useSuccessWhenGranted(step, primary.granted);

  const next = () => {
    if (index < STEPS.length - 1) {
      tap('light');
      setIndex(index + 1);
      return;
    }
    tap('medium');
    onDone(
      buildWelcomeSetupSummary(t, {
        notificationsOn: push.state === 'enabled',
        cameraOn: camera.access?.granted === true,
        accentPresetId,
        isPrivate: choices.isPrivate,
        memoriesOn: choices.memoriesPreference === 'on',
      }),
    );
  };

  const primaryActions = {
    next,
    askNotifications: () => {
      if (notificationsAskedRef.current) {
        next();
        return;
      }
      void run(async () => {
        notificationsAskedRef.current = true;
        await push.enable();
      });
    },
    askCamera: () => void run(camera.request),
  };

  return (
    <View style={[StyleSheet.absoluteFill, { paddingTop: topInset + 14, paddingBottom: bottomInset + 16 }]}>
      <StepProgress count={STEPS.length} index={index} accent={colors.accent} label={t('welcome.setup.stepA11y', { current: index + 1, total: STEPS.length })} />

      <Animated.View
        key={step}
        entering={motionEnabled ? SlideInRight.duration(380).easing(Easing.bezier(0.23, 1, 0.32, 1)) : FadeIn}
        exiting={motionEnabled ? SlideOutLeft.duration(260) : FadeOut}
        style={styles.body}>
        <HeroSymbol step={step} accent={colors.accent} onAccent={colors.onAccent} motionEnabled={motionEnabled} />
        <Text accessibilityRole="header" style={[styles.title, { color: ink.label }]}>
          {t(`welcome.setup.${step}.title`)}
        </Text>
        <Text style={[styles.text, { color: ink.cinemaSecondaryLabel }]}>{t(`welcome.setup.${step}.body`)}</Text>
        {primary.granted ? <EnabledBadge label={t('welcome.setup.enabled')} accent={colors.accent} motionEnabled={motionEnabled} /> : null}
        <StepChoices step={step} choices={choices} />
      </Animated.View>

      <SetupPrimaryButton
        label={step === 'memories' ? t('welcome.setup.finish') : t('welcome.next')}
        onPress={primaryActions[primary.action]}
        busy={busy}
      />
    </View>
  );
}

/** The step's own choices: accent swatches, the privacy options or the Memories options. */
function StepChoices({
  step,
  choices,
}: {
  step: WelcomeSetupStep;
  choices: ReturnType<typeof useWelcomeSetupChoices>;
}) {
  const { t } = useTranslation();
  const { colors, accentPresetId, setAccentPresetId } = useAppTheme();
  const { isPrivate, memoriesPreference, choosePrivacy, chooseMemories } = choices;
  if (step === 'accent') {
    return (
      <AccentPicker
        selected={accentPresetId}
        onSelect={(id) => {
          if (id === accentPresetId) return;
          selection();
          setAccentPresetId(id);
        }}
      />
    );
  }
  if (step === 'privacy') {
    return (
      <View style={styles.options}>
        <OptionCard
          icon="friends"
          title={t('welcome.setup.privacy.public')}
          body={t('welcome.setup.privacy.publicBody')}
          selected={!isPrivate}
          accent={colors.accent}
          onPress={() => choosePrivacy(false)}
        />
        <OptionCard
          icon="lock"
          title={t('welcome.setup.privacy.private')}
          body={t('welcome.setup.privacy.privateBody')}
          selected={isPrivate}
          accent={colors.accent}
          onPress={() => choosePrivacy(true)}
        />
      </View>
    );
  }
  if (step === 'memories') {
    return (
      <View style={styles.options}>
        <OptionCard
          icon="memories"
          title={t('welcome.setup.memories.on')}
          body={t('welcome.setup.memories.onBody')}
          selected={memoriesPreference === 'on'}
          accent={colors.accent}
          onPress={() => chooseMemories(true)}
        />
        <OptionCard
          icon="close"
          title={t('welcome.setup.memories.off')}
          body={t('welcome.setup.memories.offBody')}
          selected={memoriesPreference === 'off'}
          accent={colors.accent}
          onPress={() => chooseMemories(false)}
        />
      </View>
    );
  }
  return null;
}

/** The step's one native button; disabled while a permission prompt is up. */
function SetupPrimaryButton({ label, onPress, busy }: { label: string; onPress: () => void; busy: boolean }) {
  const { colors, colorScheme, accentPresetId } = useAppTheme();
  return (
    <View style={styles.actions}>
      <Host matchContents={{ vertical: true }} colorScheme={colorScheme} style={styles.buttonHost}>
        <VStack spacing={6}>
          <Button
            onPress={onPress}
            modifiers={[
              buttonStyle(canUseLiquidGlass() ? 'glassProminent' : 'borderedProminent'),
              controlSize('large'),
              tint(colors.accent),
              animation(Animation.easeInOut({ duration: 0.42 }), ACCENT_PRESETS.findIndex((preset) => preset.id === accentPresetId)),
              swiftDisabled(busy),
            ]}>
            <SwiftText
              modifiers={[
                font({ design: 'rounded', textStyle: 'headline', weight: 'semibold' }),
                foregroundStyle(colors.onAccent),
                frame({ maxWidth: Infinity, minHeight: 30 }),
              ]}>
              {label}
            </SwiftText>
          </Button>
        </VStack>
      </Host>
    </View>
  );
}

/**
 * The accent swatches. Picking one recolours the whole set-up at once (glow, tile, buttons),
 * which is the preview.
 */
function AccentPicker({ selected, onSelect }: { selected: AccentPresetId; onSelect: (id: AccentPresetId) => void }) {
  const { t } = useTranslation();
  return (
    <View style={styles.swatches} accessibilityRole="radiogroup">
      {ACCENT_PRESETS.map((preset) => (
        <Swatch
          key={preset.id}
          color={resolveAccentColor(preset.id, 'dark')}
          label={t(preset.labelKey)}
          selected={preset.id === selected}
          onPress={() => onSelect(preset.id)}
        />
      ))}
    </View>
  );
}

function Swatch({ color, label, selected, onPress }: { color: string; label: string; selected: boolean; onPress: () => void }) {
  const ring = useSharedValue(selected ? 1 : 0);
  useEffect(() => {
    ring.set(withTiming(selected ? 1 : 0, { duration: 260, easing: Easing.bezier(0.23, 1, 0.32, 1) }));
  }, [ring, selected]);
  const ringStyle = useAnimatedStyle(() => ({ opacity: ring.get(), transform: [{ scale: 0.8 + 0.2 * ring.get() }] }));
  const dotStyle = useAnimatedStyle(() => ({ transform: [{ scale: 1 - 0.18 * ring.get() }] }));
  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      accessibilityLabel={label}
      style={styles.swatch}>
      <Animated.View style={[styles.swatchRing, { borderColor: color }, ringStyle]} />
      <Animated.View style={[styles.swatchDot, { backgroundColor: color }, dotStyle]} />
    </Pressable>
  );
}

/** "Turned On" with a check, popping in when a permission is (or becomes) granted. */
function EnabledBadge({ label, accent, motionEnabled }: { label: string; accent: string; motionEnabled: boolean }) {
  const ink = useStageInk();
  return (
    <Animated.View
      entering={motionEnabled ? ZoomIn.springify().damping(14) : FadeIn}
      style={[styles.enabled, { borderColor: accent }]}
      accessibilityRole="text">
      <SymbolView name={resolveAppIconName('checkCircleFill')} size={18} tintColor={accent} weight="semibold" />
      <Text style={[styles.enabledText, { color: ink.label }]}>{label}</Text>
    </Animated.View>
  );
}

/** Segmented progress at the top; the current segment fills in as the step arrives. */
function StepProgress({ count, index, accent, label }: { count: number; index: number; accent: string; label: string }) {
  return (
    <View style={styles.progress} accessible accessibilityLabel={label}>
      {Array.from({ length: count }, (_, position) => (
        <ProgressSegment key={position} filled={position <= index} accent={accent} />
      ))}
    </View>
  );
}

function ProgressSegment({ filled, accent }: { filled: boolean; accent: string }) {
  const ink = useStageInk();
  const fill = useSharedValue(filled ? 1 : 0);
  useEffect(() => {
    fill.set(withTiming(filled ? 1 : 0, { duration: 420, easing: Easing.bezier(0.23, 1, 0.32, 1) }));
  }, [fill, filled]);
  const color = useAnimatedColor(accent);
  const style = useAnimatedStyle(() => ({ transform: [{ scaleX: fill.get() }], backgroundColor: color.get() }));
  return (
    <View style={[styles.segment, { backgroundColor: ink.cinemaTrack }]}>
      <Animated.View style={[styles.segmentFill, style]} />
    </View>
  );
}

/**
 * The tile's accent glow below it. Blur 56 is iOS `shadowRadius` 28 (React Native draws a box
 * shadow with half its blur radius as the layer's shadow radius).
 */
const HERO_GLOW = { offsetX: 0, offsetY: 10, blurRadius: 56 } as const;
const HERO_GLOW_OPACITY = 0.55;

/** `color` (opaque, as `useAnimatedColor` gives it) at the given opacity. */
function withOpacity(color: string, opacity: number) {
  'worklet';
  return interpolateColor(opacity, [0, 1], ['transparent', color], 'RGB', { gamma: 1 });
}

const HERO_ICON: Record<WelcomeSetupStep, AppIconName> = {
  notifications: 'notification',
  camera: 'camera',
  accent: 'paintpalette',
  privacy: 'privacySecurity',
  memories: 'memories',
};

/** A glowing accent tile with the step's symbol, alive with a small idle motion. */
function HeroSymbol({
  step,
  accent,
  onAccent,
  motionEnabled,
}: {
  step: WelcomeSetupStep;
  accent: string;
  onAccent: string;
  motionEnabled: boolean;
}) {
  const { t } = useTranslation();
  const loop = useSharedValue(0);
  useEffect(() => {
    if (!motionEnabled) return;
    loop.set(withRepeat(withTiming(1, { duration: 2400, easing: Easing.linear }), -1, false));
    return () => cancelAnimation(loop);
  }, [loop, motionEnabled]);

  const tileStyle = useAnimatedStyle(() => {
    const p = loop.get();
    if (step === 'notifications') {
      // A bell ring: a quick wobble, then rest.
      const ring = p < 0.3 ? Math.sin(p * Math.PI * 12) * (1 - p / 0.3) * 14 : 0;
      return { transform: [{ rotate: `${ring}deg` }] };
    }
    if (step === 'camera') {
      // A shutter blink.
      const blink = p > 0.55 && p < 0.65 ? 1 - Math.sin(((p - 0.55) / 0.1) * Math.PI) * 0.12 : 1;
      return { transform: [{ scale: blink }] };
    }
    // A slow breath.
    return { transform: [{ scale: 1 + Math.sin(p * Math.PI * 2) * 0.035 }] };
  });

  // A new accent eases in on the tile and its glow instead of jumping.
  const tileColor = useAnimatedColor(accent);
  const tileColorStyle = useAnimatedStyle(() => {
    const color = tileColor.get();
    return { backgroundColor: color, boxShadow: [{ ...HERO_GLOW, color: withOpacity(color, HERO_GLOW_OPACITY) }] };
  });
  return (
    <View style={styles.heroWrap}>
      {step === 'notifications' ? <NotificationBanner loop={loop} text={t('welcome.setup.notifications.preview')} /> : null}
      <Animated.View style={[styles.heroTile, tileColorStyle, tileStyle]}>
        <SymbolView name={resolveAppIconName(HERO_ICON[step])} size={46} tintColor={onAccent} weight="semibold" />
      </Animated.View>
    </View>
  );
}

/** A mock notification that drops in over the bell, so the step shows what it turns on. */
function NotificationBanner({ loop, text }: { loop: SharedValue<number>; text: string }) {
  const ink = useStageInk();
  const { colors } = useAppTheme();
  const style = useAnimatedStyle(() => {
    const p = loop.get();
    const inP = Math.min(1, Math.max(0, (p - 0.32) / 0.12));
    const outP = Math.min(1, Math.max(0, (p - 0.86) / 0.1));
    const eased = 1 - Math.pow(1 - inP, 3);
    return { opacity: eased * (1 - outP), transform: [{ translateY: -14 + 14 * eased - 10 * outP }] };
  });
  return (
    <Animated.View style={[styles.banner, { borderColor: ink.cinemaTrack }, style]}>
      <BlurView intensity={50} tint="systemThinMaterial" style={StyleSheet.absoluteFill} />
      <View style={[styles.bannerIcon, { backgroundColor: colors.accent }]}>
        <SymbolView name={resolveAppIconName('camera')} size={14} tintColor={colors.onAccent} weight="bold" />
      </View>
      <Text style={[styles.bannerText, { color: ink.label }]} numberOfLines={1}>
        {text}
      </Text>
    </Animated.View>
  );
}

function OptionCard({
  icon,
  title,
  body,
  selected,
  accent,
  onPress,
}: {
  icon: AppIconName;
  title: string;
  body: string;
  selected: boolean;
  accent: string;
  onPress: () => void;
}) {
  const ink = useStageInk();
  const ring = useSharedValue(selected ? 1 : 0);
  useEffect(() => {
    ring.set(withTiming(selected ? 1 : 0, { duration: 220 }));
  }, [ring, selected]);
  const checkStyle = useAnimatedStyle(() => ({ opacity: ring.get(), transform: [{ scale: 0.6 + 0.4 * ring.get() }] }));
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      accessibilityLabel={`${title}. ${body}`}
      style={({ pressed }) => [
        styles.option,
        {
          backgroundColor: ink.secondarySystemBackground,
          borderColor: selected ? accent : ink.cinemaTrack,
          transform: [{ scale: pressed ? 0.98 : 1 }],
        },
      ]}>
      <SymbolView name={resolveAppIconName(icon)} size={APP_ICON_SIZE.lg} tintColor={accent} weight="semibold" />
      <View style={styles.optionTexts}>
        <Text style={[styles.optionTitle, { color: ink.label }]}>{title}</Text>
        <Text style={[styles.optionBody, { color: ink.cinemaSecondaryLabel }]}>{body}</Text>
      </View>
      <View style={[styles.radio, { borderColor: selected ? accent : ink.cinemaTrack }]}>
        <Animated.View style={[styles.radioDot, { backgroundColor: accent }, checkStyle]} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  progress: {
    flexDirection: 'row',
    gap: 6,
    paddingHorizontal: 24,
  },
  segment: {
    flex: 1,
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
  },
  segmentFill: {
    ...StyleSheet.absoluteFill,
    transformOrigin: 'left center',
  },
  body: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    gap: 14,
  },
  heroWrap: {
    alignItems: 'center',
    justifyContent: 'flex-end',
    height: 170,
    marginBottom: 12,
  },
  heroTile: {
    width: 104,
    height: 104,
    borderRadius: 26,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  banner: {
    position: 'absolute',
    top: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    maxWidth: 300,
  },
  bannerIcon: {
    width: 24,
    height: 24,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bannerText: {
    ...typography.footnote,
    fontWeight: '600',
  },
  title: {
    fontFamily: APP_FONT_FAMILY,
    fontSize: 30,
    lineHeight: 35,
    fontWeight: '800',
    textAlign: 'center',
  },
  text: {
    ...typography.body,
    fontSize: 17,
    lineHeight: 23,
    textAlign: 'center',
  },
  options: {
    alignSelf: 'stretch',
    gap: 10,
    marginTop: 10,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: 18,
    borderCurve: 'continuous',
    borderWidth: 1.5,
  },
  optionTexts: {
    flex: 1,
    gap: 2,
  },
  optionTitle: {
    ...typography.headline,
  },
  optionBody: {
    ...typography.footnote,
  },
  radio: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
  },
  actions: {
    paddingHorizontal: 24,
  },
  swatches: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    marginTop: 14,
  },
  swatch: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatchRing: {
    ...StyleSheet.absoluteFill,
    borderRadius: 24,
    borderWidth: 3,
  },
  swatchDot: {
    width: 38,
    height: 38,
    borderRadius: 19,
  },
  enabled: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1.5,
  },
  enabledText: {
    ...typography.subheadline,
    fontWeight: '600',
  },
  buttonHost: {
    alignSelf: 'stretch',
  },
});
