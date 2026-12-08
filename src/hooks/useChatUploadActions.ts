import { useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useUploadQueueActions } from '../context/uploadQueue';
import { notifyError } from '../lib/appNotify';
import type { UploadRowAction } from '../lib/inboxPresentation';
import { runWithFinally } from '../lib/runWithFinally';

const RETRY_FEEDBACK_MIN_MS = 900;

async function withMinimumDuration<T>(promise: Promise<T>, minimumMs: number): Promise<T> {
  const startedAt = Date.now();
  try {
    return await promise;
  } finally {
    const remainingMs = minimumMs - (Date.now() - startedAt);
    if (remainingMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, remainingMs));
    }
  }
}

/**
 * Pause / resume / retry / cancel on the chat's upload rows. A row runs one action at a time; its
 * button shows the action until it settles (a retry for at least `RETRY_FEEDBACK_MIN_MS`).
 */
export function useChatUploadActions(t: TFunction) {
  const { pauseUpload, resumeUpload, retryUpload, cancelUpload } = useUploadQueueActions();
  const [busyUploadActions, setBusyUploadActions] = useState<ReadonlyMap<string, UploadRowAction>>(
    () => new Map(),
  );
  const busyUploadActionsRef = useRef(new Map<string, UploadRowAction>());

  const handleUploadAction = async (jobId: string, action: UploadRowAction) => {
    if (busyUploadActionsRef.current.has(jobId)) return;
    const operation =
      action === 'pause'
        ? pauseUpload
        : action === 'resume'
          ? resumeUpload
          : action === 'retry'
            ? retryUpload
            : cancelUpload;

    busyUploadActionsRef.current = new Map(busyUploadActionsRef.current).set(jobId, action);
    setBusyUploadActions(busyUploadActionsRef.current);
    await runWithFinally(
      async () => {
        try {
          await withMinimumDuration(
            operation(jobId),
            action === 'retry' ? RETRY_FEEDBACK_MIN_MS : 0,
          );
        } catch (error) {
          console.error(`Chat upload action ${action} failed`, error);
          notifyError(t('chat.uploadActionFailure'));
        }
      },
      () => {
        const next = new Map(busyUploadActionsRef.current);
        next.delete(jobId);
        busyUploadActionsRef.current = next;
        setBusyUploadActions(next);
      },
    );
  };

  return { busyUploadActions, handleUploadAction };
}
