import * as FileSystem from 'expo-file-system/legacy';
import { ImageManipulator, SaveFormat, type ImageRef } from 'expo-image-manipulator';
import type { VideoThumbnail } from 'expo-video';
import { generateVideoThumbnailAtTime } from '../lib/videoThumbnails';
import { nowMs, trackDuration, trackEvent } from '../lib/telemetry';
import { withTimeout, getCompressionTimeout } from '../lib/compressionTimeout';
import { selectVideoCompressionProfile } from '../lib/durableUploadPolicy';
import { DomainError } from './errors';
import { stripImageLocationAsync, stripVideoSharingMetadataAsync } from '../../modules/nix-media-overlay';

export function buildContentType(fileUri: string) {
  const ext = fileUri.split('?')[0].split('.').pop()?.toLowerCase() || 'jpg';
  const normalizedExt = ext === 'jpg' ? 'jpeg' : ext;
  return {
    ext,
    contentType: `image/${normalizedExt}`,
  };
}

export const NIX_ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export const MAX_IMAGE_FILE_SIZE_BYTES = 4 * 1024 * 1024;
const TARGET_IMAGE_LONG_EDGE = 1440;
const TARGET_IMAGE_QUALITY = 0.75;
/** Skip re-encode when camera/gallery file is already within size + dimension budget. */
const IMAGE_FAST_PATH_MAX_BYTES = 1.5 * 1024 * 1024;
/**
 * Limit pliku wideo akceptowanego przez aplikację. Po przejściu na resumable
 * (TUS) upload OOM nie jest już wąskim gardłem; zostawiamy bezpieczny bufor
 * względem 400 MB limitu bucketa.
 */
export const MAX_VIDEO_FILE_SIZE_BYTES = 100 * 1024 * 1024;

const THUMBNAIL_TARGET_WIDTH = 240;
const THUMBNAIL_FALLBACK_WIDTH = 200;
const THUMBNAIL_TARGET_QUALITY = 0.55;
const THUMBNAIL_FALLBACK_QUALITY = 0.4;
/** Maksymalny rozmiar binarki miniatury (≈45 KB) — synchronicznie z CHECK w SQL. */
const THUMBNAIL_MAX_BINARY_BYTES = 45 * 1024;

type MediaUploadPhase = 'reading' | 'compressing' | 'thumbnail' | 'uploading' | 'creating_record' | 'cleanup';

export type MediaUploadProgress = {
  phase: MediaUploadPhase;
  progress: number;
  bytesSent?: number;
  bytesTotal?: number;
  attempt?: number;
};

export type MediaUploadOptions = {
  onProgress?: (progress: MediaUploadProgress) => void;
  signal?: AbortSignal;
  clientUploadId?: string;
  /** Playback duration hint for bitrate-aware fast-path (video only). */
  playbackDurationMs?: number;
  /** Source image dimensions from capture — skip resize when already small enough. */
  sourceWidth?: number;
  sourceHeight?: number;
  /** Force the one allowed 960px / 0.9 Mbps recovery pass after HTTP 413. */
  forceAggressiveCompression?: boolean;
};

export type PreparedMedia = {
  uri: string;
  originalUri: string;
  originalSizeBytes: number | null;
  sizeBytes: number | null;
  temporaryUris: string[];
  thumbnailUri?: string | null;
  thumbnailTemporaryUris?: string[];
  /**
   * Embedded miniatura jako data URL JPEG (`data:image/jpeg;base64,...`).
   * Trafia do `nixes.thumbnail_b64` i jest serwowana odbiorcy bez dodatkowego
   * pobrania ze Storage. `null`, jeśli nie udało się zmieścić w limicie.
   */
  thumbnailDataUrl?: string | null;
};

function emitProgress(options: MediaUploadOptions | undefined, progress: MediaUploadProgress) {
  options?.onProgress?.(progress);
}

/**
 * Video preparation runs several steps (transcode, optional aggressive second pass, thumbnail).
 * Each owns a slice of 0…1 and the emitted value never decreases, so the upload ring cannot jump
 * back when the next step starts (SEND-3).
 */
const VIDEO_PREPARE_BANDS = {
  compressing: [0, 0.8],
  aggressivePass: [0.8, 0.9],
  thumbnail: [0.9, 1],
} as const;

function createMonotonicProgressEmitter(options: MediaUploadOptions | undefined) {
  let last = 0;
  return (phase: MediaUploadPhase, band: readonly [number, number], fraction: number) => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
    const value = band[0] + (band[1] - band[0]) * clamped;
    if (value < last) return;
    last = value;
    emitProgress(options, { phase, progress: value });
  };
}

/** A unique cache path for a media copy without location or identifying metadata. */
function makeShareSafeUri(extension: string) {
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${FileSystem.cacheDirectory ?? ''}nix-share-safe/${suffix}.${extension}`;
}

function makeShareSafeVideoUri() {
  return makeShareSafeUri('mp4');
}

function imageExtension(fileUri: string) {
  const match = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(fileUri);
  return match ? match[1].toLowerCase() : 'jpg';
}

type VideoCompressorModule = typeof import('react-native-compressor');
let videoCompressorModule: Promise<VideoCompressorModule> | null = null;

/**
 * react-native-compressor is only needed when a video is actually transcoded; loading it on first
 * use keeps its native module out of app start (PERF-4).
 */
function loadVideoCompressor() {
  videoCompressorModule ??= import('react-native-compressor').catch((error: unknown) => {
    videoCompressorModule = null;
    throw error;
  });
  return videoCompressorModule.then((module) => module.Video);
}

async function getFileSizeBytes(uri: string): Promise<number | null> {
  try {
    const info = await FileSystem.getInfoAsync(uri);
    return info.exists && typeof info.size === 'number' ? info.size : null;
  } catch {
    return null;
  }
}

export function releasePreparedMedia(uris: readonly string[]) {
  // Fire-and-forget: best-effort cleanup runs in the background to avoid
  // blocking the upload path. System cache can also evict these files.
  void Promise.all(
    uris.map(async (uri) => {
      try {
        if (!uri.startsWith('file://')) return;
        await FileSystem.deleteAsync(uri, { idempotent: true });
      } catch {
        // Silently ignored — system cache may also evict these.
      }
    })
  );
}

function isTestRuntime() {
  return process.env.NODE_ENV === 'test' || typeof navigator === 'undefined';
}

function longEdgeResize(width: number, height: number) {
  return height > width ? { height: TARGET_IMAGE_LONG_EDGE } : { width: TARGET_IMAGE_LONG_EDGE };
}

async function saveImageForUpload(image: ImageRef): Promise<{ uri: string }> {
  return image.saveAsync({
    compress: TARGET_IMAGE_QUALITY,
    format: SaveFormat.JPEG,
  });
}

/**
 * Re-encodes an image to JPEG, scaling its longer edge down to TARGET_IMAGE_LONG_EDGE. Never
 * upscales. With known source dimensions the resize is decided up front (one render); without
 * them (e.g. a freshly baked overlay) the image is decoded first and its real size decides.
 */
async function reencodeImageForUpload(
  fileUri: string,
  sourceWidth?: number,
  sourceHeight?: number
): Promise<{ uri: string }> {
  const context = ImageManipulator.manipulate(fileUri);
  try {
    const dimensionsKnown =
      typeof sourceWidth === 'number'
      && typeof sourceHeight === 'number'
      && sourceWidth > 0
      && sourceHeight > 0;
    if (dimensionsKnown && Math.max(sourceWidth, sourceHeight) > TARGET_IMAGE_LONG_EDGE) {
      context.resize(longEdgeResize(sourceWidth, sourceHeight));
    }
    const decoded = await context.renderAsync();
    try {
      if (dimensionsKnown || Math.max(decoded.width, decoded.height) <= TARGET_IMAGE_LONG_EDGE) {
        return await saveImageForUpload(decoded);
      }
      const resizeContext = ImageManipulator.manipulate(decoded);
      try {
        resizeContext.resize(longEdgeResize(decoded.width, decoded.height));
        const resized = await resizeContext.renderAsync();
        try {
          return await saveImageForUpload(resized);
        } finally {
          resized.release();
        }
      } finally {
        resizeContext.release();
      }
    } finally {
      decoded.release();
    }
  } finally {
    context.release();
  }
}

export async function prepareImageForUpload(fileUri: string, options?: MediaUploadOptions): Promise<PreparedMedia> {
  const prepared = await prepareImageCandidate(fileUri, options);
  if (isTestRuntime() || prepared.uri !== fileUri) return prepared;
  // Sent unchanged (fast path, a re-encode that saved too little, or a failed re-encode): a HEIC
  // from the gallery still carries its GPS block, and no location data may leave the device.
  let strippedUri: string | null;
  try {
    strippedUri = await stripImageLocationAsync(fileUri, makeShareSafeUri(imageExtension(fileUri)));
  } catch (error) {
    trackEvent('image_location_strip_failed', {
      media_type: 'image',
      error_message: error instanceof Error ? error.message : 'Unknown location strip error',
    });
    throw new DomainError('INVALID_MEDIA', 'Could not remove photo location metadata');
  }
  if (!strippedUri) return prepared;
  trackEvent('image_location_stripped', { media_type: 'image' });
  return {
    ...prepared,
    uri: strippedUri,
    sizeBytes: (await getFileSizeBytes(strippedUri)) ?? prepared.sizeBytes,
    temporaryUris: [...prepared.temporaryUris, strippedUri],
  };
}

async function prepareImageCandidate(fileUri: string, options?: MediaUploadOptions): Promise<PreparedMedia> {
  const startedAt = nowMs();
  const originalSizeBytes = await getFileSizeBytes(fileUri);
  emitProgress(options, { phase: 'compressing', progress: 0.05 });

  if (isTestRuntime()) {
    return {
      uri: fileUri,
      originalUri: fileUri,
      originalSizeBytes,
      sizeBytes: originalSizeBytes,
      temporaryUris: [],
    };
  }

  try {
    // Skip resize when source dimensions are known and already within target.
    const sourceWidth = options?.sourceWidth;
    const sourceHeight = options?.sourceHeight;
    const dimensionsKnown =
      typeof sourceWidth === 'number'
      && typeof sourceHeight === 'number'
      && sourceWidth > 0
      && sourceHeight > 0;
    const longestEdge = dimensionsKnown
      ? Math.max(sourceWidth, sourceHeight)
      : Number.POSITIVE_INFINITY;
    const needsResize = longestEdge > TARGET_IMAGE_LONG_EDGE;
    const knownWithinBudget =
      dimensionsKnown
      && !needsResize
      && typeof originalSizeBytes === 'number'
      && originalSizeBytes > 0
      && originalSizeBytes <= IMAGE_FAST_PATH_MAX_BYTES;

    if (knownWithinBudget) {
      emitProgress(options, { phase: 'compressing', progress: 1 });
      trackDuration('compression_ms', startedAt, {
        status: 'success',
        media_type: 'image',
        media_original_bytes: originalSizeBytes,
        media_compressed_bytes: originalSizeBytes,
        fast_path: true,
      });
      return {
        uri: fileUri,
        originalUri: fileUri,
        originalSizeBytes,
        sizeBytes: originalSizeBytes,
        temporaryUris: [],
      };
    }

    console.warn('[upload] image reencode start', {
      bytes: originalSizeBytes,
      sourceWidth,
      sourceHeight,
      needsResize,
    });
    const result = await withTimeout(
      reencodeImageForUpload(fileUri, sourceWidth, sourceHeight),
      getCompressionTimeout(originalSizeBytes)
    );
    console.warn('[upload] image reencode done', { uriTail: result.uri.slice(-40) });
    const compressedSizeBytes = await getFileSizeBytes(result.uri);
    const shouldKeepOriginal =
      result.uri !== fileUri &&
      typeof originalSizeBytes === 'number' &&
      typeof compressedSizeBytes === 'number' &&
      compressedSizeBytes >= originalSizeBytes * 0.9;
    if (shouldKeepOriginal) {
      releasePreparedMedia([result.uri]);
    }
    const selectedUri = shouldKeepOriginal ? fileUri : result.uri;
    const sizeBytes = shouldKeepOriginal ? originalSizeBytes : compressedSizeBytes;
    emitProgress(options, { phase: 'compressing', progress: 1 });
    trackDuration('compression_ms', startedAt, {
      status: 'success',
      media_type: 'image',
      media_original_bytes: originalSizeBytes,
      media_compressed_bytes: sizeBytes,
    });
    return {
      uri: selectedUri,
      originalUri: fileUri,
      originalSizeBytes,
      sizeBytes,
      temporaryUris: selectedUri === fileUri ? [] : [selectedUri],
    };
  } catch (error) {
    trackDuration('compression_ms', startedAt, {
      status: 'failure',
      media_type: 'image',
      error_message: error instanceof Error ? error.message : 'Unknown image compression error',
    });
    console.warn('[upload] image reencode failed; using original', {
      message: error instanceof Error ? error.message : String(error),
    });
    return {
      uri: fileUri,
      originalUri: fileUri,
      originalSizeBytes,
      sizeBytes: originalSizeBytes,
      temporaryUris: [],
    };
  }
}

/**
 * Generuje data URL JPEG dla miniatury wideo z kontrolą rozmiaru.
 * Próbuje najpierw 240px @ q=0.55; przy przekroczeniu limitu schodzi do 200px @ q=0.4.
 * Zwraca `{ dataUrl, byteLength }` lub `null`, jeśli nie udało się zmieścić w limicie.
 */
async function buildThumbnailDataUrl(
  thumbnailSource: VideoThumbnail,
  temporaryUris: string[]
): Promise<{ dataUrl: string; byteLength: number } | null> {
  type Variant = { width: number; quality: number };
  const variants: Variant[] = [
    { width: THUMBNAIL_TARGET_WIDTH, quality: THUMBNAIL_TARGET_QUALITY },
    { width: THUMBNAIL_FALLBACK_WIDTH, quality: THUMBNAIL_FALLBACK_QUALITY },
  ];

  const tryVariantAt = async (index: number): Promise<{ dataUrl: string; byteLength: number } | null> => {
    if (index >= variants.length) return null;
    const variant = variants[index];
    try {
      const context = ImageManipulator.manipulate(thumbnailSource);
      context.resize({ width: variant.width });
      const image = await context.renderAsync();
      let result: { uri: string };
      try {
        result = await image.saveAsync({
          compress: variant.quality,
          format: SaveFormat.JPEG,
        });
      } finally {
        image.release();
        context.release();
      }

      temporaryUris.push(result.uri);

      const base64 = await FileSystem.readAsStringAsync(result.uri, {
        encoding: 'base64',
      });
      const byteLength = Math.floor((base64.length * 3) / 4);
      if (byteLength <= THUMBNAIL_MAX_BINARY_BYTES) {
        return { dataUrl: `data:image/jpeg;base64,${base64}`, byteLength };
      }
    } catch (error) {
      trackEvent('thumbnail_b64_variant_failed', {
        media_type: 'video',
        width: variant.width,
        quality: variant.quality,
        error_message: error instanceof Error ? error.message : 'Unknown thumbnail variant error',
      });
    }
    return tryVariantAt(index + 1);
  };

  return tryVariantAt(0);
}

export function isFastPathEligible(
  fileUri: string,
  originalSizeBytes: number | null | undefined,
  playbackDurationMs: number | null | undefined,
  sourceDimensions: { width?: number | null; height?: number | null } = {}
): boolean {
  const estimatedBitrate =
    typeof originalSizeBytes === 'number' &&
    typeof playbackDurationMs === 'number' &&
    playbackDurationMs > 0
      ? (originalSizeBytes * 8) / (playbackDurationMs / 1000)
      : null;
  const profile = selectVideoCompressionProfile({
    sourceBitrate: estimatedBitrate,
    sourceSizeBytes: null,
    sourceWidth: sourceDimensions.width,
    sourceHeight: sourceDimensions.height,
    hevcEnabled: false,
    hevcSupported: false,
  });
  return typeof originalSizeBytes === 'number'
    && originalSizeBytes > 0
    && originalSizeBytes <= MAX_VIDEO_FILE_SIZE_BYTES
    && fileUri.startsWith('file://')
    && profile.passthrough;
}

export async function prepareVideoForUpload(fileUri: string, options?: MediaUploadOptions): Promise<PreparedMedia> {
  const startedAt = nowMs();
  const originalSizeBytes = await getFileSizeBytes(fileUri);
  const emitVideoProgress = createMonotonicProgressEmitter(options);
  emitVideoProgress('compressing', VIDEO_PREPARE_BANDS.compressing, 0.02);

  if (isTestRuntime()) {
    return {
      uri: fileUri,
      originalUri: fileUri,
      originalSizeBytes,
      sizeBytes: originalSizeBytes,
      temporaryUris: [],
      thumbnailUri: null,
      thumbnailTemporaryUris: [],
      thumbnailDataUrl: null,
    };
  }

  let compressedUri = fileUri;
  const temporaryUris: string[] = [];
  const thumbnailTemporaryUris: string[] = [];

  const thumbnailPromise = generateVideoThumbnailAtTime(fileUri, 0);
  const sourceBitrate =
    typeof originalSizeBytes === 'number'
    && typeof options?.playbackDurationMs === 'number'
    && options.playbackDurationMs > 0
      ? (originalSizeBytes * 8) / (options.playbackDurationMs / 1000)
      : null;
  const balancedProfile = selectVideoCompressionProfile({
    sourceBitrate,
    sourceSizeBytes: null,
    sourceWidth: options?.sourceWidth,
    sourceHeight: options?.sourceHeight,
    hevcEnabled: false,
    hevcSupported: false,
  });
  const selectedProfile = options?.forceAggressiveCompression
    ? selectVideoCompressionProfile({
        sourceBitrate: null,
        sourceSizeBytes: MAX_VIDEO_FILE_SIZE_BYTES + 1,
        hevcEnabled: false,
        hevcSupported: false,
      })
    : balancedProfile;

  const fastPathEligible = !options?.forceAggressiveCompression
    && isFastPathEligible(fileUri, originalSizeBytes, options?.playbackDurationMs, {
      width: options?.sourceWidth,
      height: options?.sourceHeight,
    });

  if (fastPathEligible) {
    const estimatedBitrate = typeof originalSizeBytes === 'number' && typeof options?.playbackDurationMs === 'number' && options.playbackDurationMs > 0
      ? (originalSizeBytes * 8) / (options.playbackDurationMs / 1000)
      : undefined;
    trackEvent('compression_skipped', {
      media_type: 'video',
      media_original_bytes: originalSizeBytes,
      reason: 'fast_path',
      target_bitrate: balancedProfile.bitrate,
      estimated_bitrate: estimatedBitrate,
    });
    emitVideoProgress('compressing', VIDEO_PREPARE_BANDS.compressing, 1);
  } else {
    try {
      console.warn('[upload] video compress start', {
        bytes: originalSizeBytes,
        bitrate: selectedProfile.bitrate,
      });
      const VideoCompressor = await loadVideoCompressor();
      compressedUri = await withTimeout(
        VideoCompressor.compress(
          fileUri,
          {
            compressionMethod: 'manual',
            bitrate: selectedProfile.bitrate,
            audioBitrate: selectedProfile.audioBitrate,
            maxSize: selectedProfile.maxSize,
            minimumFileSizeForCompress: 1,
            progressDivider: 5,
          },
          (progress) => {
            emitVideoProgress('compressing', VIDEO_PREPARE_BANDS.compressing, progress);
          }
        ),
        getCompressionTimeout(originalSizeBytes)
      );
      if (compressedUri !== fileUri) temporaryUris.push(compressedUri);
      console.warn('[upload] video compress done', { uriTail: compressedUri.slice(-40) });

      const firstPassSize = await getFileSizeBytes(compressedUri);
      if (
        !options?.forceAggressiveCompression
        && typeof firstPassSize === 'number'
        && firstPassSize > MAX_VIDEO_FILE_SIZE_BYTES
      ) {
        const aggressiveProfile = selectVideoCompressionProfile({
          sourceBitrate: null,
          sourceSizeBytes: firstPassSize,
          hevcEnabled: false,
          hevcSupported: false,
        });
        const aggressiveUri = await withTimeout(
          VideoCompressor.compress(
            compressedUri,
            {
              compressionMethod: 'manual',
              bitrate: aggressiveProfile.bitrate,
              audioBitrate: aggressiveProfile.audioBitrate,
              maxSize: aggressiveProfile.maxSize,
              minimumFileSizeForCompress: 1,
              progressDivider: 5,
            },
            (progress) => {
              emitVideoProgress('compressing', VIDEO_PREPARE_BANDS.aggressivePass, progress);
            }
          ),
          getCompressionTimeout(firstPassSize)
        );
        if (aggressiveUri !== compressedUri) {
          temporaryUris.push(aggressiveUri);
          compressedUri = aggressiveUri;
        }
        trackEvent('compression_aggressive_pass', {
          media_type: 'video',
          first_pass_bytes: firstPassSize,
          final_bytes: await getFileSizeBytes(compressedUri),
        });
      }
    } catch (error) {
      trackEvent('compression_fallback', {
        media_type: 'video',
        error_message: error instanceof Error ? error.message : 'Unknown video compression error',
      });
      console.warn('[upload] video compress failed; using source', {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // The fast path and the compression fallback send the source file itself. A gallery video can
  // carry its recording location, which must not leave the device (no location data is
  // processed), so the container is rewritten without it. The transcodes above drop it natively.
  const sendsSourceFile = compressedUri === fileUri;
  if (sendsSourceFile) {
    try {
      const strippedUri = await stripVideoSharingMetadataAsync(fileUri, makeShareSafeVideoUri());
      if (strippedUri) {
        temporaryUris.push(strippedUri);
        compressedUri = strippedUri;
        trackEvent('video_metadata_stripped', { media_type: 'video', reason: fastPathEligible ? 'fast_path' : 'fallback' });
      }
    } catch (error) {
      trackEvent('video_metadata_strip_failed', {
        media_type: 'video',
        error_message: error instanceof Error ? error.message : 'Unknown metadata strip error',
      });
      throw new DomainError('INVALID_MEDIA', 'Could not remove video location metadata');
    }
  }

  let thumbnailUri: string | null = null;
  let thumbnailDataUrl: string | null = null;
  try {
    emitVideoProgress('thumbnail', VIDEO_PREPARE_BANDS.thumbnail, 0);
    const thumbRef = await thumbnailPromise;
    if (thumbRef) {
      const previewContext = ImageManipulator.manipulate(thumbRef);
      const previewImage = await previewContext.renderAsync();
      let previewSaved: { uri: string };
      try {
        previewSaved = await previewImage.saveAsync({
          compress: 0.88,
          format: SaveFormat.JPEG,
        });
      } finally {
        previewImage.release();
        previewContext.release();
      }
      thumbnailUri = previewSaved.uri;
      thumbnailTemporaryUris.push(previewSaved.uri);

      const dataUrlResult = await buildThumbnailDataUrl(thumbRef, thumbnailTemporaryUris);
      if (dataUrlResult) {
        thumbnailDataUrl = dataUrlResult.dataUrl;
        trackEvent('thumbnail_b64_size_bytes', {
          media_type: 'video',
          bytes: dataUrlResult.byteLength,
        });
      } else {
        trackEvent('thumbnail_b64_skipped', {
          media_type: 'video',
          reason: 'over_limit',
          limit_bytes: THUMBNAIL_MAX_BINARY_BYTES,
        });
      }
    } else {
      trackEvent('thumbnail_generation_failed', {
        media_type: 'video',
        error_message: 'generateVideoThumbnailAtTime returned null',
      });
    }
    emitVideoProgress('thumbnail', VIDEO_PREPARE_BANDS.thumbnail, 1);
  } catch (error) {
    trackEvent('thumbnail_generation_failed', {
      media_type: 'video',
      error_message: error instanceof Error ? error.message : 'Unknown thumbnail error',
    });
  }

  const sizeBytes = await getFileSizeBytes(compressedUri);
  trackDuration('compression_ms', startedAt, {
    status: fastPathEligible ? 'skipped' : sendsSourceFile ? 'fallback' : 'success',
    media_type: 'video',
    media_original_bytes: originalSizeBytes,
    media_compressed_bytes: sizeBytes,
    compression_profile: selectedProfile.aggressive ? 'aggressive' : 'balanced',
    thumbnail_generated: Boolean(thumbnailUri),
    thumbnail_b64_embedded: Boolean(thumbnailDataUrl),
  });

  return {
    uri: compressedUri,
    originalUri: fileUri,
    originalSizeBytes,
    sizeBytes,
    temporaryUris,
    thumbnailUri,
    thumbnailTemporaryUris,
    thumbnailDataUrl,
  };
}

async function fetchArrayBufferViaXhr(fileUri: string): Promise<ArrayBuffer> {
  return await new Promise<ArrayBuffer>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.onerror = () => reject(new DomainError('INVALID_MEDIA', 'Nie udało się odczytać pliku lokalnego.'));
    xhr.onload = () => {
      const res = xhr.response;
      if (res instanceof ArrayBuffer) {
        resolve(res);
        return;
      }
      reject(new DomainError('INVALID_MEDIA', 'Nie udało się odczytać pliku lokalnego.'));
    };
    xhr.responseType = 'arraybuffer';
    xhr.open('GET', fileUri, true);
    xhr.send();
  });
}

/**
 * Bajty do uploadu — bez Blobów. W RN Blob + FormData w storage-js potrafi zapisać 0 B w bucketcie.
 */
export async function getImageBytes(fileUri: string): Promise<Uint8Array> {
  let buffer: ArrayBuffer | null = null;

  try {
    const response = await fetch(fileUri);
    if (!response.ok) {
      throw new Error(`fetch status ${response.status}`);
    }
    buffer = await response.arrayBuffer();
    if (buffer.byteLength > 0) {
      return new Uint8Array(buffer);
    }
  } catch {
    // Fallback: XHR bywa stabilniejszy na iOS (file:// / ph://).
  }

  if (typeof XMLHttpRequest === 'undefined') {
    throw new DomainError('INVALID_MEDIA', 'Nie udało się odczytać pliku do wysyłki.');
  }

  buffer = await fetchArrayBufferViaXhr(fileUri);
  if (buffer.byteLength <= 0) {
    throw new DomainError('INVALID_MEDIA', 'Plik jest pusty lub uszkodzony.');
  }
  return new Uint8Array(buffer);
}
