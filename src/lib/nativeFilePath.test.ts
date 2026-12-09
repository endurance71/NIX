import { beforeEach, describe, expect, it, vi } from 'vitest';

import { toNativeFilePath } from './nativeFilePath';

const nativeStripImage = vi.fn();
const nativeStripVideo = vi.fn();

vi.mock('expo', () => ({
  NativeModule: class {},
  requireNativeModule: () => ({
    stripImageLocationAsync: nativeStripImage,
    stripVideoSharingMetadataAsync: nativeStripVideo,
  }),
}));

vi.mock('expo-file-system/legacy', () => ({
  makeDirectoryAsync: vi.fn(async () => undefined),
}));

// Staged uploads live in Library/Application Support; the native uploader returns
// URL.absoluteString, so the space arrives percent-encoded.
const STAGED_SOURCE =
  'file:///var/mobile/Containers/Data/Application/ABC/Library/Application%20Support/NiX/Uploads/job-1/source.jpg';
const STAGED_SOURCE_PATH =
  '/var/mobile/Containers/Data/Application/ABC/Library/Application Support/NiX/Uploads/job-1/source.jpg';

describe('toNativeFilePath', () => {
  it('decodes a percent-encoded file URI into the real filesystem path', () => {
    expect(toNativeFilePath(STAGED_SOURCE)).toBe(STAGED_SOURCE_PATH);
  });

  it('accepts the file:/// and file://localhost forms', () => {
    expect(toNativeFilePath('file:///tmp/a%20b/c.jpg')).toBe('/tmp/a b/c.jpg');
    expect(toNativeFilePath('file://localhost/tmp/a%20b/c.jpg')).toBe('/tmp/a b/c.jpg');
  });

  it('leaves a plain path untouched, even with a literal percent sign', () => {
    expect(toNativeFilePath('/tmp/100%/c.jpg')).toBe('/tmp/100%/c.jpg');
  });

  it('keeps the raw path when the encoding is malformed', () => {
    expect(toNativeFilePath('file:///tmp/bad%zz.jpg')).toBe('/tmp/bad%zz.jpg');
  });
});

describe('nix-media-overlay strip wrappers', () => {
  beforeEach(() => {
    nativeStripImage.mockReset().mockResolvedValue(null);
    nativeStripVideo.mockReset().mockResolvedValue(null);
  });

  it('hands the photo location strip the decoded staged path', async () => {
    const { stripImageLocationAsync } = await import('../../modules/nix-media-overlay');
    await stripImageLocationAsync(STAGED_SOURCE, 'file:///tmp/share-safe/out.jpg');
    expect(nativeStripImage).toHaveBeenCalledWith(STAGED_SOURCE_PATH, '/tmp/share-safe/out.jpg');
  });

  it('hands the video metadata strip the decoded staged path', async () => {
    const { stripVideoSharingMetadataAsync } = await import('../../modules/nix-media-overlay');
    const videoSource = STAGED_SOURCE.replace('source.jpg', 'source.mp4');
    await stripVideoSharingMetadataAsync(videoSource, 'file:///tmp/share-safe/out.mp4');
    expect(nativeStripVideo).toHaveBeenCalledWith(
      STAGED_SOURCE_PATH.replace('source.jpg', 'source.mp4'),
      '/tmp/share-safe/out.mp4',
    );
  });
});
