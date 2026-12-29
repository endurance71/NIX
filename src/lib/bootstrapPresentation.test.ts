import { describe, expect, it } from 'vitest';
import {
  resolveBootstrapFailure,
  resolveBootstrapRedirect,
  shouldReleaseSplash,
} from './bootstrapPresentation';

describe('bootstrap presentation decisions', () => {
  it('preserves failure priority when several checks fail', () => {
    const failures = {
      storageError: true,
      snapshotError: true,
      profileError: true,
      ageError: true,
      status: 'recoverableError' as const,
    };
    expect(resolveBootstrapFailure(failures).stage).toBe('auth_storage');
    expect(resolveBootstrapFailure({ ...failures, storageError: false }).stage).toBe(
      'profile_snapshot',
    );
    expect(
      resolveBootstrapFailure({ ...failures, storageError: false, snapshotError: false }).stage,
    ).toBe('profile');
    expect(
      resolveBootstrapFailure({
        ...failures,
        storageError: false,
        snapshotError: false,
        profileError: false,
      }).stage,
    ).toBe('age_attestation');
    expect(
      resolveBootstrapFailure({
        storageError: false,
        snapshotError: false,
        profileError: false,
        ageError: false,
        status: 'readyFromSnapshot',
      }).stage,
    ).toBeNull();
  });
  it('keeps loading and recoverable errors on the current screen', () => {
    const input = {
      appReady: false,
      status: 'loading' as const,
      hasSession: false,
      needsOnboarding: false,
      segments: ['(tabs)'],
    };
    expect(resolveBootstrapRedirect(input)).toBeNull();
    expect(
      resolveBootstrapRedirect({ ...input, appReady: true, status: 'recoverableError' }),
    ).toBeNull();
    expect(resolveBootstrapRedirect({ ...input, appReady: true, status: 'anonymous' })).toBe(
      '/(auth)/login',
    );
  });
  it('preserves password recovery, onboarding and a verified offline session', () => {
    const input = {
      appReady: true,
      status: 'readyFromSnapshot' as const,
      hasSession: true,
      needsOnboarding: false,
      segments: ['(auth)', 'login'],
    };
    expect(resolveBootstrapRedirect(input)).toBe('/(tabs)');
    expect(
      resolveBootstrapRedirect({ ...input, needsOnboarding: true, status: 'needsOnboarding' }),
    ).toBe('/(auth)/onboarding');
    expect(
      resolveBootstrapRedirect({
        ...input,
        needsOnboarding: true,
        segments: ['(auth)', 'onboarding'],
      }),
    ).toBeNull();
    for (const needsOnboarding of [false, true]) {
      expect(
        resolveBootstrapRedirect({
          ...input,
          needsOnboarding,
          segments: ['(auth)', 'reset-password'],
        }),
      ).toBeNull();
    }
    expect(resolveBootstrapRedirect({ ...input, segments: ['(tabs)', 'inbox'] })).toBeNull();
  });
});

describe('splash release', () => {
  type Route = Partial<Parameters<typeof resolveBootstrapRedirect>[0]>;
  const splashReleased = (route: Route, { redirectLanded = true, timedOut = false } = {}) => {
    const input = {
      appReady: true,
      status: 'anonymous' as const,
      hasSession: false,
      needsOnboarding: false,
      segments: ['(tabs)'],
      ...route,
    };
    return shouldReleaseSplash({
      ready: input.appReady,
      redirectPending: resolveBootstrapRedirect(input) !== null,
      redirectLanded,
      timedOut,
    });
  };

  it('holds the splash over the tabs until a signed-out user is on sign-in', () => {
    expect(splashReleased({ segments: ['(tabs)'] })).toBe(false);
    expect(splashReleased({ segments: ['(auth)', 'login'] })).toBe(true);
  });
  it('holds the splash until the sign-in screen is shown, not just routed to', () => {
    const signIn = { segments: ['(auth)', 'login'] };
    expect(splashReleased(signIn, { redirectLanded: false })).toBe(false);
    expect(splashReleased(signIn, { redirectLanded: false, timedOut: true })).toBe(true);
  });
  it('holds the splash over a deep-linked screen a signed-out user cannot open', () => {
    expect(splashReleased({ segments: ['chat', '[peerId]'] })).toBe(false);
  });
  it('holds the splash until onboarding is on screen', () => {
    const onboarding = { status: 'needsOnboarding' as const, hasSession: true, needsOnboarding: true };
    expect(splashReleased({ ...onboarding, segments: ['(tabs)'] })).toBe(false);
    expect(splashReleased({ ...onboarding, segments: ['(auth)', 'onboarding'] })).toBe(true);
  });
  it('does not delay a signed-in or offline start, or a deep link', () => {
    const signedIn = { status: 'readyFromSnapshot' as const, hasSession: true };
    expect(splashReleased({ ...signedIn, segments: ['(tabs)'] })).toBe(true);
    expect(splashReleased({ ...signedIn, segments: ['chat', '[peerId]'] })).toBe(true);
  });
  it('shows a bootstrap error right away', () => {
    expect(splashReleased({ status: 'recoverableError' })).toBe(true);
  });
  it('never waits forever for a redirect that does not land', () => {
    expect(splashReleased({ segments: ['(tabs)'] }, { redirectLanded: false, timedOut: true })).toBe(true);
  });
  it('a redirect timeout alone does not release the splash before the app is ready', () => {
    expect(splashReleased({ appReady: false, status: 'loading' }, { timedOut: true })).toBe(false);
  });
});
