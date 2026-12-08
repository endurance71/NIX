import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import {
  WELCOME_SETUP_STEPS,
  buildWelcomeSetupSummary,
  cameraAccessAfterRequest,
  cameraAccessFromPermissions,
  resolveWelcomeSetupPrimary,
  runInOrder,
} from './welcomeSetup';

const t = ((key: string, options?: Record<string, unknown>) =>
  options ? `${key}:${JSON.stringify(options)}` : key) as unknown as TFunction;

describe('WELCOME_SETUP_STEPS', () => {
  it('keeps the permission steps first, notifications before camera', () => {
    expect(WELCOME_SETUP_STEPS).toEqual(['notifications', 'camera', 'accent', 'privacy', 'memories']);
  });
});

describe('cameraAccessFromPermissions', () => {
  it('is granted only when both camera and microphone are', () => {
    expect(
      cameraAccessFromPermissions({ granted: true, canAskAgain: false }, { granted: true, canAskAgain: false }),
    ).toEqual({ granted: true, canAsk: false });
    expect(
      cameraAccessFromPermissions({ granted: true, canAskAgain: false }, { granted: false, canAskAgain: true }),
    ).toEqual({ granted: false, canAsk: true });
  });

  it('can ask while either missing permission can still be prompted', () => {
    expect(
      cameraAccessFromPermissions({ granted: false, canAskAgain: true }, { granted: false, canAskAgain: false }),
    ).toEqual({ granted: false, canAsk: true });
    expect(
      cameraAccessFromPermissions({ granted: false, canAskAgain: false }, { granted: false, canAskAgain: false }),
    ).toEqual({ granted: false, canAsk: false });
    // A granted permission's canAskAgain does not count.
    expect(
      cameraAccessFromPermissions({ granted: true, canAskAgain: true }, { granted: false, canAskAgain: false }),
    ).toEqual({ granted: false, canAsk: false });
  });
});

describe('cameraAccessAfterRequest', () => {
  it('never asks again after the prompts', () => {
    expect(cameraAccessAfterRequest({ granted: true }, { granted: true })).toEqual({ granted: true, canAsk: false });
    expect(cameraAccessAfterRequest({ granted: true }, { granted: false })).toEqual({ granted: false, canAsk: false });
  });
});

describe('runInOrder', () => {
  it('starts each request only after the previous one settled and keeps the results in order', async () => {
    const log: string[] = [];
    const request = (name: string, ms: number) => () => {
      log.push(`start ${name}`);
      return new Promise<string>((resolve) =>
        setTimeout(() => {
          log.push(`end ${name}`);
          resolve(name);
        }, ms),
      );
    };
    // The first is slower: run together, the second would finish first.
    await expect(runInOrder([request('camera', 20), request('mic', 1)])).resolves.toEqual(['camera', 'mic']);
    expect(log).toEqual(['start camera', 'end camera', 'start mic', 'end mic']);
  });

  it('stops at the first rejection without starting the rest', async () => {
    let secondStarted = false;
    const failure = new Error('denied');
    await expect(
      runInOrder([
        () => Promise.reject(failure),
        () => {
          secondStarted = true;
          return Promise.resolve('mic');
        },
      ]),
    ).rejects.toBe(failure);
    expect(secondStarted).toBe(false);
  });

  it('resolves with nothing for no requests', async () => {
    await expect(runInOrder([])).resolves.toEqual([]);
  });
});

describe('resolveWelcomeSetupPrimary', () => {
  it('asks for notifications until they are on, unless iOS can no longer ask', () => {
    expect(resolveWelcomeSetupPrimary('notifications', 'disabled', null)).toEqual({
      action: 'askNotifications',
      granted: false,
    });
    expect(resolveWelcomeSetupPrimary('notifications', 'loading', null).action).toBe('askNotifications');
    expect(resolveWelcomeSetupPrimary('notifications', 'error', null).action).toBe('askNotifications');
    expect(resolveWelcomeSetupPrimary('notifications', 'denied', null)).toEqual({ action: 'next', granted: false });
    expect(resolveWelcomeSetupPrimary('notifications', 'unavailable', null)).toEqual({ action: 'next', granted: false });
    expect(resolveWelcomeSetupPrimary('notifications', 'enabled', null)).toEqual({ action: 'next', granted: true });
  });

  it('asks for the camera while access is unknown or can still be prompted', () => {
    expect(resolveWelcomeSetupPrimary('camera', 'enabled', null)).toEqual({ action: 'askCamera', granted: false });
    expect(resolveWelcomeSetupPrimary('camera', 'enabled', { granted: false, canAsk: true }).action).toBe('askCamera');
    expect(resolveWelcomeSetupPrimary('camera', 'enabled', { granted: false, canAsk: false })).toEqual({
      action: 'next',
      granted: false,
    });
    expect(resolveWelcomeSetupPrimary('camera', 'disabled', { granted: true, canAsk: false })).toEqual({
      action: 'next',
      granted: true,
    });
  });

  it('moves on from the choice steps, which are never "granted"', () => {
    for (const step of ['accent', 'privacy', 'memories'] as const) {
      expect(resolveWelcomeSetupPrimary(step, 'enabled', { granted: true, canAsk: false })).toEqual({
        action: 'next',
        granted: false,
      });
    }
  });
});

describe('buildWelcomeSetupSummary', () => {
  it('lists every step in order with what was chosen', () => {
    expect(
      buildWelcomeSetupSummary(t, {
        notificationsOn: true,
        cameraOn: false,
        accentPresetId: 'teal',
        isPrivate: true,
        memoriesOn: false,
      }),
    ).toEqual([
      { key: 'notifications', label: 'welcome.setup.summary.notifications', done: true },
      { key: 'camera', label: 'welcome.setup.summary.camera', done: false },
      { key: 'accent', label: 'welcome.setup.summary.accent:{"color":"profile.accentPresets.teal"}', done: true },
      { key: 'privacy', label: 'welcome.setup.summary.private', done: true },
      { key: 'memories', label: 'welcome.setup.summary.memories', done: false },
    ]);
  });

  it('says public when the account is not private', () => {
    const summary = buildWelcomeSetupSummary(t, {
      notificationsOn: false,
      cameraOn: true,
      accentPresetId: 'blue',
      isPrivate: false,
      memoriesOn: true,
    });
    expect(summary.find((item) => item.key === 'privacy')?.label).toBe('welcome.setup.summary.public');
    expect(summary.find((item) => item.key === 'memories')?.done).toBe(true);
  });
});
