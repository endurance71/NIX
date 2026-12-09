import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_IMAGE_FILE_SIZE_BYTES,
  MAX_VIDEO_FILE_SIZE_BYTES,
  isFastPathEligible,
  prepareImageForUpload,
  prepareVideoForUpload,
} from './mediaService';

const {
  mockUpload,
  mockGetCurrentUser,
  mockGetInfoAsync,
  mockVideoCompress,
  mockStripMetadata,
  mockStripImageLocation,
} = vi.hoisted(() => ({
  mockUpload: vi.fn(),
  mockGetCurrentUser: vi.fn(),
  mockGetInfoAsync: vi.fn(),
  mockVideoCompress: vi.fn().mockResolvedValue('file:///tmp/compressed.mp4'),
  mockStripMetadata: vi.fn().mockResolvedValue(null),
  mockStripImageLocation: vi.fn().mockResolvedValue(null),
}));

const mockImageState = vi.hoisted(() => ({
  decoded: { width: 0, height: 0 },
  resizeCalls: [] as { width?: number; height?: number }[],
  rendered: [] as { width: number; height: number }[],
}));

vi.mock('../../modules/nix-media-overlay', () => ({
  stripVideoSharingMetadataAsync: mockStripMetadata,
  stripImageLocationAsync: mockStripImageLocation,
}));

vi.mock('../lib/supabase', () => ({
  supabase: {
    storage: {
      from: () => ({
        upload: mockUpload,
      }),
    },
  },
}));

vi.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///tmp/cache/',
  getInfoAsync: mockGetInfoAsync,
  deleteAsync: vi.fn().mockResolvedValue(undefined),
  readAsStringAsync: vi.fn().mockResolvedValue(''),
}));

vi.mock('react-native-compressor', () => ({
  Video: {
    compress: mockVideoCompress,
  },
}));

vi.mock('expo-image-manipulator', () => {
  const makeImage = (width: number, height: number) => ({
    width,
    height,
    saveAsync: vi.fn().mockResolvedValue({ uri: 'file:///tmp/out.jpg' }),
    release: vi.fn(),
  });
  const manipulate = vi.fn((source: unknown) => {
    // A context starts from the decoded size of its source (file → test-configured size,
    // ImageRef → its own size) and applies resize() keeping the aspect ratio.
    const start =
      typeof source === 'string'
        ? mockImageState.decoded
        : { width: (source as { width: number }).width, height: (source as { height: number }).height };
    let target = { ...start };
    const context = {
      resize: vi.fn((size: { width?: number; height?: number }) => {
        if (size.height !== undefined) {
          target = { width: Math.round((start.width * size.height) / start.height), height: size.height };
        } else if (size.width !== undefined) {
          target = { width: size.width, height: Math.round((start.height * size.width) / start.width) };
        }
        mockImageState.resizeCalls.push(size);
        return context;
      }),
      renderAsync: vi.fn(async () => {
        const image = makeImage(target.width, target.height);
        mockImageState.rendered.push(image);
        return image;
      }),
      release: vi.fn(),
    };
    return context;
  });
  return {
    ImageManipulator: { manipulate },
    SaveFormat: { JPEG: 'jpeg' },
  };
});

vi.mock('../lib/videoThumbnails', () => ({
  generateVideoThumbnailAtTime: vi.fn().mockResolvedValue(null),
}));

vi.mock('./profileService', () => ({
  getCurrentUser: mockGetCurrentUser,
}));

describe('mediaService', () => {
  it('limits prepared images to 4 MiB while allowing larger source images', async () => {
    const { CHAT_PASTE_MAX_IMAGE_BYTES } = await import('../lib/chatPaste');
    expect(MAX_IMAGE_FILE_SIZE_BYTES).toBe(4 * 1024 * 1024);
    expect(CHAT_PASTE_MAX_IMAGE_BYTES).toBeGreaterThanOrEqual(MAX_IMAGE_FILE_SIZE_BYTES);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    // Domyślny rozmiar pliku — 4 bajty (testowy stub).
    mockGetInfoAsync.mockResolvedValue({ exists: true, size: 4 });
    mockVideoCompress.mockResolvedValue('file:///tmp/compressed.mp4');
  });











  it('przekazuje audioBitrate 96 kbps do Video.compress na syntetycznym materiale', async () => {
    // isTestRuntime() omija native compress — tymczasowo wyłącz skrót.
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    vi.stubGlobal('navigator', { product: 'ReactNative' });
    // 8 MB / 12 s ≈ 5.3 Mb/s → powyżej passthrough 1.8 Mb/s.
    mockGetInfoAsync.mockResolvedValue({ exists: true, size: 8 * 1024 * 1024 });
    mockVideoCompress.mockResolvedValue('file:///tmp/compressed.mp4');

    try {
      await prepareVideoForUpload('file:///tmp/synth-video.mp4', { playbackDurationMs: 12_000 });
    } finally {
      process.env.NODE_ENV = prevEnv;
      vi.unstubAllGlobals();
    }

    expect(mockVideoCompress).toHaveBeenCalledTimes(1);
    expect(mockVideoCompress).toHaveBeenCalledWith(
      'file:///tmp/synth-video.mp4',
      expect.objectContaining({
        compressionMethod: 'manual',
        bitrate: 1_800_000,
        audioBitrate: 96_000,
        maxSize: 1280,
      }),
      expect.any(Function)
    );
  });

  it('przekazuje audioBitrate 96 kbps także w agresywnym drugim przebiegu kompresji', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    vi.stubGlobal('navigator', { product: 'ReactNative' });
    const overLimit = MAX_VIDEO_FILE_SIZE_BYTES + 1024;
    mockGetInfoAsync
      .mockResolvedValueOnce({ exists: true, size: overLimit }) // original
      .mockResolvedValueOnce({ exists: true, size: overLimit }) // first-pass still too large
      .mockResolvedValue({ exists: true, size: 4 * 1024 * 1024 }); // after aggressive / final
    mockVideoCompress
      .mockResolvedValueOnce('file:///tmp/compressed-pass1.mp4')
      .mockResolvedValueOnce('file:///tmp/compressed-pass2.mp4');

    try {
      await prepareVideoForUpload('file:///tmp/synth-large.mp4', { playbackDurationMs: 12_000 });
    } finally {
      process.env.NODE_ENV = prevEnv;
      vi.unstubAllGlobals();
    }

    expect(mockVideoCompress).toHaveBeenCalledTimes(2);
    expect(mockVideoCompress).toHaveBeenNthCalledWith(
      1,
      'file:///tmp/synth-large.mp4',
      expect.objectContaining({ audioBitrate: 96_000 }),
      expect.any(Function)
    );
    expect(mockVideoCompress).toHaveBeenNthCalledWith(
      2,
      'file:///tmp/compressed-pass1.mp4',
      expect.objectContaining({
        audioBitrate: 96_000,
        bitrate: 900_000,
        maxSize: 960,
      }),
      expect.any(Function)
    );
  });






});

describe('prepareVideoForUpload progress', () => {
  async function runOutsideTestRuntime<T>(run: () => Promise<T>) {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    vi.stubGlobal('navigator', { product: 'ReactNative' });
    try {
      return await run();
    } finally {
      process.env.NODE_ENV = prevEnv;
      vi.unstubAllGlobals();
    }
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('never reports lower progress across the aggressive pass and thumbnail step', async () => {
    const overLimit = MAX_VIDEO_FILE_SIZE_BYTES + 1024;
    mockGetInfoAsync
      .mockResolvedValueOnce({ exists: true, size: overLimit })
      .mockResolvedValueOnce({ exists: true, size: overLimit })
      .mockResolvedValue({ exists: true, size: 4 * 1024 * 1024 });
    mockVideoCompress.mockImplementation(async (uri: string, _options: unknown, onProgress: (p: number) => void) => {
      onProgress(0.5);
      onProgress(1);
      return uri.includes('pass1') ? 'file:///tmp/compressed-pass2.mp4' : 'file:///tmp/compressed-pass1.mp4';
    });
    const reported: number[] = [];

    await runOutsideTestRuntime(() => prepareVideoForUpload('file:///tmp/large.mp4', {
      playbackDurationMs: 12_000,
      onProgress: ({ progress }) => reported.push(progress),
    }));

    expect(mockVideoCompress).toHaveBeenCalledTimes(2);
    expect(reported.length).toBeGreaterThan(4);
    for (let index = 1; index < reported.length; index += 1) {
      expect(reported[index]).toBeGreaterThanOrEqual(reported[index - 1]);
    }
    expect(reported.at(-1)).toBe(1);
  });

  it('skips transcoding a camera clip whose whole-file bitrate includes audio and container', async () => {
    // 12 s at ≈1.97 Mb/s (1.8 Mb/s video + audio + MP4 atoms).
    mockGetInfoAsync.mockResolvedValue({ exists: true, size: Math.round((1_970_000 * 12) / 8) });

    await runOutsideTestRuntime(() => prepareVideoForUpload('file:///tmp/camera.mp4', {
      playbackDurationMs: 12_000,
      sourceWidth: 720,
      sourceHeight: 1280,
    }));

    expect(mockVideoCompress).not.toHaveBeenCalled();
  });

  it('sends a copy without location metadata when the fast path keeps the source file', async () => {
    mockGetInfoAsync.mockResolvedValue({ exists: true, size: Math.round((1_970_000 * 12) / 8) });
    mockStripMetadata.mockResolvedValueOnce('file:///tmp/nix-share-safe/clean.mp4');

    const result = await runOutsideTestRuntime(() => prepareVideoForUpload('file:///tmp/gallery.mov', {
      playbackDurationMs: 12_000,
      sourceWidth: 720,
      sourceHeight: 1280,
    }));

    expect(mockStripMetadata).toHaveBeenCalledWith('file:///tmp/gallery.mov', expect.stringContaining('nix-share-safe/'));
    expect(result.uri).toBe('file:///tmp/nix-share-safe/clean.mp4');
    expect(result.temporaryUris).toContain('file:///tmp/nix-share-safe/clean.mp4');
  });

  it('keeps the source file when it carries no identifying metadata', async () => {
    mockGetInfoAsync.mockResolvedValue({ exists: true, size: Math.round((1_970_000 * 12) / 8) });
    mockStripMetadata.mockResolvedValueOnce(null);

    const result = await runOutsideTestRuntime(() => prepareVideoForUpload('file:///tmp/camera.mp4', {
      playbackDurationMs: 12_000,
      sourceWidth: 720,
      sourceHeight: 1280,
    }));

    expect(result.uri).toBe('file:///tmp/camera.mp4');
  });

  it('does not send the source file when its metadata cannot be removed', async () => {
    mockGetInfoAsync.mockResolvedValue({ exists: true, size: Math.round((1_970_000 * 12) / 8) });
    mockStripMetadata.mockRejectedValueOnce(new Error('export failed'));

    await expect(runOutsideTestRuntime(() => prepareVideoForUpload('file:///tmp/gallery.mov', {
      playbackDurationMs: 12_000,
      sourceWidth: 720,
      sourceHeight: 1280,
    }))).rejects.toMatchObject({ code: 'INVALID_MEDIA' });
  });

  it('sends a gallery photo kept as is without its GPS block', async () => {
    mockGetInfoAsync.mockResolvedValue({ exists: true, size: 300 * 1024 });
    mockStripImageLocation.mockResolvedValueOnce('file:///tmp/cache/nix-share-safe/clean.heic');

    const result = await runOutsideTestRuntime(() => prepareImageForUpload('file:///tmp/IMG_0001.HEIC', {
      sourceWidth: 1200,
      sourceHeight: 900,
    }));

    expect(mockStripImageLocation).toHaveBeenCalledWith('file:///tmp/IMG_0001.HEIC', expect.stringMatching(/nix-share-safe\/.+\.heic$/));
    expect(result.uri).toBe('file:///tmp/cache/nix-share-safe/clean.heic');
    expect(result.temporaryUris).toContain('file:///tmp/cache/nix-share-safe/clean.heic');
  });

  it('does not send a photo whose location cannot be removed', async () => {
    mockGetInfoAsync.mockResolvedValue({ exists: true, size: 300 * 1024 });
    mockStripImageLocation.mockRejectedValueOnce(new Error('copy failed'));

    await expect(runOutsideTestRuntime(() => prepareImageForUpload('file:///tmp/IMG_0002.HEIC', {
      sourceWidth: 1200,
      sourceHeight: 900,
    }))).rejects.toMatchObject({ code: 'INVALID_MEDIA' });
  });

  it('does not strip a transcoded file, which has no source metadata left', async () => {
    const overLimit = MAX_VIDEO_FILE_SIZE_BYTES + 1024;
    mockGetInfoAsync.mockResolvedValue({ exists: true, size: overLimit });
    mockVideoCompress.mockResolvedValue('file:///tmp/compressed.mp4');

    await runOutsideTestRuntime(() => prepareVideoForUpload('file:///tmp/large.mov', { playbackDurationMs: 12_000 }));

    expect(mockStripMetadata).not.toHaveBeenCalled();
  });
});

describe('prepareImageForUpload resize', () => {
  async function prepareWithoutKnownSize(width: number, height: number) {
    mockImageState.decoded = { width, height };
    mockImageState.resizeCalls = [];
    mockImageState.rendered = [];
    mockGetInfoAsync
      .mockResolvedValueOnce({ exists: true, size: 3 * 1024 * 1024 }) // baked original
      .mockResolvedValue({ exists: true, size: 600 * 1024 }); // re-encoded JPEG
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    vi.stubGlobal('navigator', { product: 'ReactNative' });
    try {
      // A baked photo reaches the queue without sourceWidth/sourceHeight.
      return await prepareImageForUpload('file:///tmp/nix-text-overlay-baked.jpg');
    } finally {
      process.env.NODE_ENV = prevEnv;
      vi.unstubAllGlobals();
    }
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('scales a portrait image of unknown size by its height and never upscales it', async () => {
    const prepared = await prepareWithoutKnownSize(1290, 2796);

    expect(mockImageState.resizeCalls).toEqual([{ height: 1440 }]);
    const output = mockImageState.rendered.at(-1)!;
    expect(output.height).toBe(1440);
    expect(output.width).toBeLessThan(1290);
    expect(Math.max(output.width, output.height)).toBe(1440);
    expect(prepared.uri).toBe('file:///tmp/out.jpg');
  });

  it('scales a landscape image of unknown size by its width', async () => {
    await prepareWithoutKnownSize(2796, 1290);

    expect(mockImageState.resizeCalls).toEqual([{ width: 1440 }]);
    expect(mockImageState.rendered.at(-1)).toMatchObject({ width: 1440 });
  });

  it('does not resize an image of unknown size that is already within 1440 px', async () => {
    const prepared = await prepareWithoutKnownSize(1080, 1350);

    expect(mockImageState.resizeCalls).toEqual([]);
    expect(mockImageState.rendered).toHaveLength(1);
    expect(mockImageState.rendered[0]).toMatchObject({ width: 1080, height: 1350 });
    expect(prepared.uri).toBe('file:///tmp/out.jpg');
  });
});

describe('isFastPathEligible', () => {
  it('zwraca false dla małego, ale bardzo wysokobitratowego klipu', () => {
    expect(isFastPathEligible('file:///test.mp4', 5 * 1024 * 1024, 1000)).toBe(false);
  });

  it('zwraca true dla pliku z bitratem poniżej docelowych 1,8 Mb/s', () => {
    const size = 10 * 1024 * 1024;
    const duration = 60_000;
    expect(isFastPathEligible('file:///test.mp4', size, duration)).toBe(true);
  });

  it('zwraca false dla pliku z bitratem wyższym niż profil docelowy', () => {
    const size = 20 * 1024 * 1024; // 20 MB
    const duration = 10000; // 10s
    // 20 MB * 8 / 10s = 16 Mbps
    expect(isFastPathEligible('file:///test.mp4', size, duration)).toBe(false);
  });

  it('nie omija kompresji dla pliku ponad 100 MB nawet przy niskim bitrate', () => {
    expect(
      isFastPathEligible(
        'file:///test.mp4',
        MAX_VIDEO_FILE_SIZE_BYTES + 1,
        20 * 60_000
      )
    ).toBe(false);
  });

  it('toleruje audio i kontener dla klipu z kamery o znanych wymiarach', () => {
    const size = Math.round((1_970_000 * 10) / 8);
    expect(isFastPathEligible('file:///test.mp4', size, 10_000)).toBe(false);
    expect(isFastPathEligible('file:///test.mp4', size, 10_000, { width: 720, height: 1280 })).toBe(true);
    expect(isFastPathEligible('file:///test.mp4', size, 10_000, { width: 1080, height: 1920 })).toBe(false);
  });

  it('zwraca false, gdy uri nie jest lokalne', () => {
    expect(isFastPathEligible('http://example.com/video.mp4', 5 * 1024 * 1024, 5000)).toBe(false);
  });
});
