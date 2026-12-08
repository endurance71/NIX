import { useEffect, useState } from 'react';
import { Easing, cancelAnimation, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { tap } from '../../lib/haptics';
import { runWhenSettled } from './welcomeMotion';

/** The logo plays this long when the tour opens and again as it closes. */
const LOGO_DRAW_MS = 2400;
const CURTAIN_EASE = Easing.bezier(0.23, 1, 0.32, 1);

export type WelcomeCurtain = 'intro' | 'outro' | null;

/**
 * The logo curtain of the welcome tour: drawn over everything when the tour opens (it can be
 * tapped through) and again when it ends, followed by the "getting the app ready" beat (`prep`).
 */
export function useWelcomeCurtain(motionEnabled: boolean) {
  const [curtain, setCurtain] = useState<WelcomeCurtain>('intro');
  const logo = useSharedValue(motionEnabled ? 0 : 1);
  const opacity = useSharedValue(1);
  const prep = useSharedValue(0);

  const liftCurtain = () => {
    'worklet';
    opacity.set(
      withTiming(0, { duration: 480, easing: CURTAIN_EASE }, (finished) => {
        if (finished) scheduleOnRN(setCurtain, null);
      }),
    );
  };

  useEffect(() => {
    if (!motionEnabled) {
      const id = setTimeout(() => setCurtain(null), 700);
      return () => clearTimeout(id);
    }
    // Drawn once the tour behind it has mounted, so the first strokes do not stutter.
    const stop = runWhenSettled(() => {
      logo.set(
        withTiming(1, { duration: LOGO_DRAW_MS, easing: Easing.linear }, (finished) => {
          if (!finished) return;
          opacity.set(
            withDelay(
              320,
              withTiming(0, { duration: 480, easing: CURTAIN_EASE }, (done) => {
                if (done) scheduleOnRN(setCurtain, null);
              }),
            ),
          );
        }),
      );
    });
    return () => {
      stop();
      cancelAnimation(logo);
      cancelAnimation(opacity);
    };
  }, [opacity, logo, motionEnabled]);

  const skipIntro = () => {
    if (curtain !== 'intro') return;
    tap('light');
    cancelAnimation(logo);
    logo.set(1);
    liftCurtain();
  };

  /**
   * Brings the curtain back, draws the logo once more, then runs the `prep` beat for `prepMs`
   * and calls `onReady` (on the JS thread) when it completes.
   */
  const playOutro = (prepMs: number, onReady: () => void) => {
    cancelAnimation(logo);
    logo.set(0);
    prep.set(0);
    opacity.set(0);
    setCurtain('outro');
    opacity.set(
      withTiming(1, { duration: 360, easing: CURTAIN_EASE }, (finished) => {
        if (!finished) return;
        logo.set(
          withTiming(1, { duration: LOGO_DRAW_MS, easing: Easing.linear }, (done) => {
            if (!done) return;
            prep.set(
              withTiming(1, { duration: prepMs, easing: Easing.linear }, (ready) => {
                if (ready) scheduleOnRN(onReady);
              }),
            );
          }),
        );
      }),
    );
  };

  return { curtain, logo, opacity, prep, skipIntro, playOutro };
}
