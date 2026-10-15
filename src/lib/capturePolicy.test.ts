import { describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import type { CapturePolicy } from '../services/capturePolicyService';
import {
  resolveCapturePolicyForFriend,
  shouldBlockCapture,
  viewerCapturePolicyQueryOptions,
} from './capturePolicy';

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Mirrors the viewer's `useQuery` on the core observer: one viewer opening. */
function openViewer(client: QueryClient, fetchPolicy: (senderId: string) => Promise<CapturePolicy>) {
  const observer = new QueryObserver(client, viewerCapturePolicyQueryOptions('sender-1', fetchPolicy));
  const close = observer.subscribe(() => undefined);
  return { result: () => observer.getCurrentResult(), close };
}

describe('capturePolicy', () => {
  it('defaults to deny when friend has no explicit preference', () => {
    const policy = resolveCapturePolicyForFriend({}, 'friend-1');
    expect(policy).toBe('deny');
    expect(shouldBlockCapture(policy)).toBe(true);
  });

  it('uses allow override for a specific friend', () => {
    const policy = resolveCapturePolicyForFriend({ 'friend-1': 'allow' }, 'friend-1');
    expect(policy).toBe('allow');
    expect(shouldBlockCapture(policy)).toBe(false);
  });
});

describe('viewerCapturePolicyQueryOptions', () => {
  // 2026-10-15 App Review recording: the sender allowed screenshots, the viewer still enabled
  // capture protection and iOS screen recording covered the photo with a black block.
  it('does not reuse a deny from an earlier opening after the sender allowed capture', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let senderPolicy: CapturePolicy = 'deny';
    const fetchPolicy = vi.fn(async () => senderPolicy);

    const first = openViewer(client, fetchPolicy);
    await settle();
    expect(first.result().data).toBe('deny');
    first.close();
    await settle();

    senderPolicy = 'allow';
    const second = openViewer(client, fetchPolicy);
    // Still loading (the viewer shows its spinner), never the old deny.
    expect(second.result().isPending).toBe(true);
    expect(second.result().data).toBeUndefined();
    await settle();
    expect(second.result().data).toBe('allow');
    expect(shouldBlockCapture(second.result().data!)).toBe(false);
    expect(fetchPolicy).toHaveBeenLastCalledWith('sender-1');
    second.close();
  });

  it('does not reuse an allow after the sender revoked it', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let senderPolicy: CapturePolicy = 'allow';
    const fetchPolicy = vi.fn(async () => senderPolicy);

    const first = openViewer(client, fetchPolicy);
    await settle();
    first.close();
    await settle();

    senderPolicy = 'deny';
    const second = openViewer(client, fetchPolicy);
    expect(second.result().data).toBeUndefined();
    await settle();
    expect(second.result().data).toBe('deny');
    second.close();
  });

  it('denies without asking the server when the sender is unknown', async () => {
    const fetchPolicy = vi.fn(async (): Promise<CapturePolicy> => 'allow');
    const client = new QueryClient();
    await expect(
      client.fetchQuery(viewerCapturePolicyQueryOptions(null, fetchPolicy)),
    ).resolves.toBe('deny');
    expect(fetchPolicy).not.toHaveBeenCalled();
  });
});
