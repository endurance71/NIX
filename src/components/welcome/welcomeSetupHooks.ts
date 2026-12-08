import { useEffect, useRef, useState } from 'react';
import { Camera } from 'expo-camera';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../hooks/useAuth';
import { useMemoriesAlbum } from '../../hooks/useMemoriesAlbum';
import { notify, selection } from '../../lib/haptics';
import { queryKeys } from '../../lib/queryKeys';
import {
  cameraAccessAfterRequest,
  cameraAccessFromPermissions,
  runInOrder,
  type CameraAccess,
  type WelcomeSetupStep,
} from '../../lib/welcomeSetup';
import { getCurrentUserProfile, updateCurrentUserProfile } from '../../services/profileService';

/**
 * One task at a time: `run` ignores a call while the previous task is still running, and
 * `busy` is true meanwhile (the step's button is disabled). A rejected task still clears `busy`
 * and the rejection is passed on to the caller.
 */
export function useExclusiveTask() {
  const [busy, setBusy] = useState(false);
  const run = (task: () => Promise<void>): Promise<void> => {
    if (busy) return Promise.resolve();
    setBusy(true);
    return task().finally(() => setBusy(false));
  };
  return { busy, run };
}

/**
 * Camera and microphone access for the camera step: read once on mount, and `request` shows the
 * camera prompt and then the microphone prompt, one after the other (never together).
 */
export function useCameraAccess() {
  const [access, setAccess] = useState<CameraAccess | null>(null);

  useEffect(() => {
    let alive = true;
    void Promise.all([Camera.getCameraPermissionsAsync(), Camera.getMicrophonePermissionsAsync()]).then(
      ([camera, mic]) => {
        if (!alive) return;
        setAccess(cameraAccessFromPermissions(camera, mic));
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, []);

  const request = async () => {
    const [camera, mic] = await runInOrder([
      () => Camera.requestCameraPermissionsAsync(),
      () => Camera.requestMicrophonePermissionsAsync(),
    ]);
    setAccess(cameraAccessAfterRequest(camera, mic));
  };

  return { access, request };
}

/**
 * A granted permission is a success, felt the moment its badge pops in. Keyed by step: arriving
 * on a step that was granted earlier is not a new success.
 */
export function useSuccessWhenGranted(step: WelcomeSetupStep, granted: boolean) {
  const grantedRef = useRef({ step, granted });
  useEffect(() => {
    const before = grantedRef.current;
    if (before.step === step && granted && !before.granted) notify('success');
    grantedRef.current = { step, granted };
  }, [granted, step]);
}

/**
 * The account-privacy and Memories choices. Both apply right away: privacy is saved to the
 * profile (and rolled back if that fails), Memories to the local album preference.
 */
export function useWelcomeSetupChoices() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const album = useMemoriesAlbum();
  const profile = useQuery({
    queryKey: queryKeys.currentUserProfile(userId),
    queryFn: getCurrentUserProfile,
    enabled: Boolean(userId),
  });
  const [privateChoice, setPrivateChoice] = useState<boolean | null>(null);
  const isPrivate = privateChoice ?? profile.data?.is_private ?? false;

  const choosePrivacy = (value: boolean) => {
    if (value === isPrivate) return;
    selection();
    setPrivateChoice(value);
    void updateCurrentUserProfile({ is_private: value }).then(
      () => queryClient.invalidateQueries({ queryKey: queryKeys.currentUserProfile(userId) }),
      () => setPrivateChoice(!value),
    );
  };

  const chooseMemories = (value: boolean) => {
    if (album.preference === (value ? 'on' : 'off')) return;
    selection();
    void album.setSavingEnabled(value).catch(() => undefined);
  };

  return { isPrivate, memoriesPreference: album.preference, choosePrivacy, chooseMemories };
}
