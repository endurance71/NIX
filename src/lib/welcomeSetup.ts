import type { TFunction } from 'i18next';
import type { PushNotificationUiState } from '../context/pushNotifications';
import { ACCENT_PRESETS, type AccentPresetId } from '../theme/accent-presets';

/** Pure rules for the post-tour set-up (`WelcomeSetup`): step order, permission steps, summary. */

export type WelcomeSetupStep = 'notifications' | 'camera' | 'accent' | 'privacy' | 'memories';

/** The order the steps (and so the permission prompts) appear in. */
export const WELCOME_SETUP_STEPS: readonly WelcomeSetupStep[] = ['notifications', 'camera', 'accent', 'privacy', 'memories'];

/** What the user chose, shown back as a checklist while the app gets ready. */
export type WelcomeSetupSummary = { key: WelcomeSetupStep; label: string; done: boolean }[];

/** canAsk: iOS can still show the camera or microphone prompt (it never shows it twice). */
export type CameraAccess = { granted: boolean; canAsk: boolean };

type PermissionStatus = { granted: boolean; canAskAgain: boolean };

/** Camera and microphone read together: the step is on only when both are granted. */
export function cameraAccessFromPermissions(camera: PermissionStatus, mic: PermissionStatus): CameraAccess {
  return {
    granted: camera.granted && mic.granted,
    canAsk: (!camera.granted && camera.canAskAgain) || (!mic.granted && mic.canAskAgain),
  };
}

/** After the prompts were shown: whatever the answer, the step never asks again. */
export function cameraAccessAfterRequest(camera: { granted: boolean }, mic: { granted: boolean }): CameraAccess {
  return { granted: camera.granted && mic.granted, canAsk: false };
}

/**
 * Runs the requests strictly one after another, each starting once the previous one settled,
 * and resolves with their results in order. For system permission prompts: iOS shows one at a
 * time and their order is part of the onboarding, so they must never overlap. A rejection stops
 * the chain (later requests are not started).
 */
export function runInOrder<T>(requests: readonly (() => Promise<T>)[]): Promise<T[]> {
  return requests.reduce<Promise<T[]>>(
    (previous, request) => previous.then((results) => request().then((result) => [...results, result])),
    Promise.resolve([]),
  );
}

/**
 * What the main button does on a step:
 * - `askNotifications`: the first tap shows the system prompt, the next one moves on
 *   (decided at tap time, see `WelcomeSetup`);
 * - `askCamera`: shows the camera and microphone prompts;
 * - `next`: moves on.
 * `granted`: the step's permission is already on; it says so and waits for Continue.
 */
export type WelcomeSetupPrimary = { action: 'next' | 'askNotifications' | 'askCamera'; granted: boolean };

export function resolveWelcomeSetupPrimary(
  step: WelcomeSetupStep,
  pushState: PushNotificationUiState,
  cameraAccess: CameraAccess | null,
): WelcomeSetupPrimary {
  if (step === 'notifications') {
    const granted = pushState === 'enabled';
    const canAsk = pushState !== 'denied' && pushState !== 'unavailable';
    return { action: !granted && canAsk ? 'askNotifications' : 'next', granted };
  }
  if (step === 'camera') {
    const granted = cameraAccess?.granted === true;
    return { action: !granted && (cameraAccess?.canAsk ?? true) ? 'askCamera' : 'next', granted };
  }
  return { action: 'next', granted: false };
}

export type WelcomeSetupChoices = {
  notificationsOn: boolean;
  cameraOn: boolean;
  accentPresetId: AccentPresetId;
  isPrivate: boolean;
  memoriesOn: boolean;
};

export function buildWelcomeSetupSummary(t: TFunction, choices: WelcomeSetupChoices): WelcomeSetupSummary {
  const accentLabelKey =
    ACCENT_PRESETS.find((preset) => preset.id === choices.accentPresetId)?.labelKey ?? 'profile.accentPresets.blue';
  return [
    { key: 'notifications', label: t('welcome.setup.summary.notifications'), done: choices.notificationsOn },
    { key: 'camera', label: t('welcome.setup.summary.camera'), done: choices.cameraOn },
    { key: 'accent', label: t('welcome.setup.summary.accent', { color: t(accentLabelKey) }), done: true },
    {
      key: 'privacy',
      label: choices.isPrivate ? t('welcome.setup.summary.private') : t('welcome.setup.summary.public'),
      done: true,
    },
    { key: 'memories', label: t('welcome.setup.summary.memories'), done: choices.memoriesOn },
  ];
}
