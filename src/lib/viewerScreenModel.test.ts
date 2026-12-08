import type { TFunction } from 'i18next';
import { describe, expect, it, vi } from 'vitest';
import {
  buildViewerSender,
  initialViewerQueueState,
  isViewerBootLoading,
  loadWithViewerRetry,
  takeViewerVideoPreload,
  viewerSeedItem,
  viewerSignedUrlTtlSec,
  viewerErrorAction,
  viewerVideoLoop,
  type NixQueueItem,
  type VideoPreload,
} from './viewerScreenModel';

const t = ((key: string, options?: Record<string, unknown>) =>
  options ? `${key}:${JSON.stringify(options)}` : key) as unknown as TFunction;

function item(overrides: Partial<NixQueueItem> = {}): NixQueueItem {
  return {
    id: 'n1',
    media_path: 'a/b.jpg',
    view_duration_sec: 5,
    media_type: 'image',
    playback_duration_ms: null,
    thumbnail_b64: null,
    ...overrides,
  };
}

describe('viewerSeedItem', () => {
  const params = {
    paramId: 'n1',
    paramPath: 'a/b.jpg',
    paramViewDurationSec: 7,
    paramMediaType: 'video',
    paramPlaybackDurationMs: 3000,
    paramThumbnailB64: 'abc',
  };

  it('maps the route params to a queue item', () => {
    expect(viewerSeedItem(params)).toEqual({
      id: 'n1',
      media_path: 'a/b.jpg',
      view_duration_sec: 7,
      media_type: 'video',
      playback_duration_ms: 3000,
      thumbnail_b64: 'abc',
    });
  });

  it('needs both the id and the path', () => {
    expect(viewerSeedItem({ ...params, paramId: undefined })).toBeNull();
    expect(viewerSeedItem({ ...params, paramPath: '' })).toBeNull();
  });
});

describe('viewerErrorAction', () => {
  it('fails with the error, or starts loading when it is cleared', () => {
    const error = { kind: 'transient' as const, message: 'x', reason: 'r' };
    expect(viewerErrorAction(error)).toEqual({ type: 'fail', error });
    expect(viewerErrorAction(null)).toEqual({ type: 'load' });
  });
});

describe('initialViewerQueueState', () => {
  it('starts loading with the seed as the only slide', () => {
    const seed = item();
    expect(initialViewerQueueState(seed)).toEqual({
      queueLoading: true,
      queue: [seed],
      slideIndex: 0,
      closing: false,
    });
    expect(initialViewerQueueState(null).queue).toEqual([]);
  });
});

describe('viewerSignedUrlTtlSec', () => {
  it('adds video lengths and photo view times to a 90 s base', () => {
    expect(viewerSignedUrlTtlSec([])).toBe(90);
    expect(
      viewerSignedUrlTtlSec([
        item({ view_duration_sec: 10 }),
        item({ media_type: 'video', playback_duration_ms: 4500, view_duration_sec: 99 }),
        item({ media_type: 'video', playback_duration_ms: null, view_duration_sec: 3 }),
      ]),
    ).toBe(90 + 10 + 4.5 + 3);
  });

  it('caps the lifetime at ten minutes', () => {
    expect(viewerSignedUrlTtlSec([item({ view_duration_sec: 1000 })])).toBe(600);
  });
});

describe('isViewerBootLoading', () => {
  const ready = {
    capturePolicyPending: false,
    viewerStatus: 'ready' as const,
    queueLoading: false,
    queueLength: 1,
    closing: false,
    viewerError: null,
  };

  it('waits for the capture policy, the machine and the queue', () => {
    expect(isViewerBootLoading(ready)).toBe(false);
    expect(isViewerBootLoading({ ...ready, capturePolicyPending: true })).toBe(true);
    expect(isViewerBootLoading({ ...ready, viewerStatus: 'booting' })).toBe(true);
    expect(isViewerBootLoading({ ...ready, queueLoading: true })).toBe(true);
  });

  it('treats an empty queue as loading unless closing or failed', () => {
    expect(isViewerBootLoading({ ...ready, queueLength: 0 })).toBe(true);
    expect(isViewerBootLoading({ ...ready, queueLength: 0, closing: true })).toBe(false);
    expect(
      isViewerBootLoading({
        ...ready,
        queueLength: 0,
        viewerError: { kind: 'transient', message: 'x', reason: 'r' },
      }),
    ).toBe(false);
  });
});

describe('viewerVideoLoop', () => {
  it('loops unlimited slides and every slide while advancing is manual', () => {
    expect(viewerVideoLoop(item({ view_duration_sec: 0 }), true)).toBe(true);
    expect(viewerVideoLoop(item({ view_duration_sec: 5 }), true)).toBe(false);
    expect(viewerVideoLoop(item({ view_duration_sec: 5 }), false)).toBe(true);
    expect(viewerVideoLoop(null, true)).toBe(false);
  });
});

describe('buildViewerSender', () => {
  const base = {
    senderId: 'u1',
    senderName: 'Ania',
    senderProfile: {
      username: 'ania',
      display_name: 'Ania K',
      avatar_storage_path: 'avatars/u1.jpg',
      avatar_emoji: null,
    },
    avatarUrls: { 'avatars/u1.jpg': 'https://signed' },
    createdAt: null,
    openedAtMs: 0,
    t,
  };

  it('is null without a sender', () => {
    expect(buildViewerSender({ ...base, senderId: undefined })).toBeNull();
  });

  it('resolves the signed avatar and the fallback initial', () => {
    expect(buildViewerSender(base)).toEqual({
      name: 'Ania',
      avatarUrl: 'https://signed',
      avatarPath: 'avatars/u1.jpg',
      avatarEmoji: null,
      fallbackInitial: 'Ania K',
      timeLabel: null,
    });
  });

  it('copes with a missing profile', () => {
    expect(buildViewerSender({ ...base, senderName: null, senderProfile: null })).toEqual({
      name: null,
      avatarUrl: null,
      avatarPath: null,
      avatarEmoji: null,
      fallbackInitial: null,
      timeLabel: null,
    });
  });
});

describe('loadWithViewerRetry', () => {
  const unauthorized = { status: 401, message: 'JWT expired' };
  const transient = new Error('network down');
  const missing = { status: 404, message: 'Object not found' };

  it('refreshes the session once after an unauthorized failure', async () => {
    const load = vi.fn().mockRejectedValueOnce(unauthorized).mockResolvedValueOnce('ok');
    const refresh = vi.fn().mockResolvedValue({ error: null });
    await expect(loadWithViewerRetry(load, refresh)).resolves.toBe('ok');
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('throws the refresh error', async () => {
    const refreshError = new Error('refresh failed');
    const load = vi.fn().mockRejectedValue(unauthorized);
    const refresh = vi.fn().mockResolvedValue({ error: refreshError });
    await expect(loadWithViewerRetry(load, refresh)).rejects.toBe(refreshError);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('retries a transient failure once', async () => {
    const load = vi.fn().mockRejectedValue(transient);
    const refresh = vi.fn();
    await expect(loadWithViewerRetry(load, refresh)).rejects.toBe(transient);
    expect(load).toHaveBeenCalledTimes(2);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('allows one refresh and one transient retry in the same load', async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(unauthorized)
      .mockRejectedValueOnce(transient)
      .mockRejectedValueOnce(unauthorized);
    const refresh = vi.fn().mockResolvedValue({ error: null });
    await expect(loadWithViewerRetry(load, refresh)).rejects.toBe(unauthorized);
    expect(load).toHaveBeenCalledTimes(3);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('never retries missing media', async () => {
    const load = vi.fn().mockRejectedValue(missing);
    await expect(loadWithViewerRetry(load, vi.fn())).rejects.toBe(missing);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('takeViewerVideoPreload', () => {
  function preload(overrides: Partial<VideoPreload> = {}) {
    const release = vi.fn();
    const value: VideoPreload = {
      nixId: 'n1',
      mediaPath: 'a/b.mp4',
      uri: 'https://signed',
      player: { release } as unknown as VideoPreload['player'],
      expiresAt: 100_000,
      ...overrides,
    };
    return { value, release };
  }
  const video = item({ id: 'n1', media_path: 'a/b.mp4', media_type: 'video' });

  it('hands over a fresh preload for the same media and empties the slot', () => {
    const { value, release } = preload();
    const slot = { current: value as VideoPreload | null };
    expect(takeViewerVideoPreload(slot, video, 0)).toBe(value);
    expect(slot.current).toBeNull();
    expect(release).not.toHaveBeenCalled();
  });

  it('keeps a preload for other media in the slot', () => {
    const { value } = preload({ mediaPath: 'other.mp4' });
    const slot = { current: value as VideoPreload | null };
    expect(takeViewerVideoPreload(slot, video, 0)).toBeNull();
    expect(slot.current).toBe(value);
  });

  it('releases a preload within 30 s of its URL expiry', () => {
    const { value, release } = preload({ expiresAt: 100_000 });
    const slot = { current: value as VideoPreload | null };
    expect(takeViewerVideoPreload(slot, video, 70_000)).toBeNull();
    expect(slot.current).toBeNull();
    expect(release).toHaveBeenCalledTimes(1);
  });
});
