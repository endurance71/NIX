import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NetInfo from '@react-native-community/netinfo';
import {
  applyNetInfoState,
  buildReachabilityConfiguration,
  getConnectivity,
  handleAppStateChange,
  LINK_DOWN_DEBOUNCE_MS,
  resetConnectivityForTests,
  subscribeToReconnect,
  UNREACHABLE_DEBOUNCE_MS,
} from './connectivity';
import { reportServerResponse, resetNetworkEvidenceForTests } from './networkEvidence';

vi.mock('react-native', () => ({ AppState: { addEventListener: vi.fn(() => ({ remove() {} })) } }));
vi.mock('@react-native-community/netinfo', () => ({
  default: {
    configure: vi.fn(),
    addEventListener: vi.fn(() => () => {}),
    refresh: vi.fn(async () => ({ isConnected: true, isInternetReachable: null })),
    fetch: vi.fn(async () => ({ isConnected: true, isInternetReachable: true })),
  },
}));

const ONLINE = { isConnected: true, isInternetReachable: true };
const LINK_DOWN = { isConnected: false, isInternetReachable: false };
const PROBE_FAILED = { isConnected: true, isInternetReachable: false };

describe('connectivity store', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetConnectivityForTests();
    resetNetworkEvidenceForTests();
    vi.mocked(NetInfo.refresh).mockClear();
  });
  afterEach(() => { resetConnectivityForTests(); vi.useRealTimers(); });

  it('applies a missing link immediately at cold start', () => {
    applyNetInfoState(LINK_DOWN);
    expect(getConnectivity()).toEqual({ online: false, known: true });
  });

  it('does not trust a single failed probe at cold start', () => {
    applyNetInfoState(PROBE_FAILED);
    expect(getConnectivity()).toEqual({ online: true, known: true });
    vi.advanceTimersByTime(UNREACHABLE_DEBOUNCE_MS);
    expect(getConnectivity().online).toBe(false);
  });

  it('ignores a link blip shorter than the link debounce', () => {
    applyNetInfoState(ONLINE);
    applyNetInfoState(LINK_DOWN);
    vi.advanceTimersByTime(LINK_DOWN_DEBOUNCE_MS - 500);
    applyNetInfoState(ONLINE);
    vi.advanceTimersByTime(5_000);
    expect(getConnectivity().online).toBe(true);
  });

  it('goes offline after a sustained link loss and back online immediately', () => {
    applyNetInfoState(ONLINE);
    const onReconnect = vi.fn();
    subscribeToReconnect(onReconnect);
    applyNetInfoState(LINK_DOWN);
    vi.advanceTimersByTime(LINK_DOWN_DEBOUNCE_MS);
    expect(getConnectivity().online).toBe(false);
    applyNetInfoState(ONLINE);
    expect(getConnectivity().online).toBe(true);
    expect(onReconnect).toHaveBeenCalledTimes(1);
  });

  it('rides out a failed probe that NetInfo only retries 5 s later (weak signal)', () => {
    applyNetInfoState(ONLINE);
    applyNetInfoState(PROBE_FAILED);
    // NetInfo's next probe comes after reachabilityShortTimeout (5 s) and may take a few seconds.
    vi.advanceTimersByTime(8_000);
    expect(getConnectivity().online).toBe(true);
    applyNetInfoState(ONLINE);
    vi.advanceTimersByTime(UNREACHABLE_DEBOUNCE_MS);
    expect(getConnectivity().online).toBe(true);
  });

  it('goes offline when the probe keeps failing and the backend is silent', () => {
    applyNetInfoState(ONLINE);
    applyNetInfoState(PROBE_FAILED);
    vi.advanceTimersByTime(UNREACHABLE_DEBOUNCE_MS);
    expect(getConnectivity().online).toBe(false);
  });

  it('lets a recent backend response overrule a failing probe', () => {
    applyNetInfoState(ONLINE);
    applyNetInfoState(PROBE_FAILED);
    vi.advanceTimersByTime(UNREACHABLE_DEBOUNCE_MS - 1_000);
    reportServerResponse();
    vi.advanceTimersByTime(UNREACHABLE_DEBOUNCE_MS - 1_000);
    expect(getConnectivity().online).toBe(true);
    // The evidence ages out while the probe still fails: offline after all.
    vi.advanceTimersByTime(2_000);
    expect(getConnectivity().online).toBe(false);
  });

  it('comes back online on a backend response after a probe-only outage', () => {
    applyNetInfoState(ONLINE);
    applyNetInfoState(PROBE_FAILED);
    vi.advanceTimersByTime(UNREACHABLE_DEBOUNCE_MS);
    expect(getConnectivity().online).toBe(false);
    reportServerResponse();
    expect(getConnectivity().online).toBe(true);
  });

  it('does not let a backend response override a missing link', () => {
    applyNetInfoState(ONLINE);
    applyNetInfoState(LINK_DOWN);
    vi.advanceTimersByTime(LINK_DOWN_DEBOUNCE_MS);
    reportServerResponse();
    expect(getConnectivity().online).toBe(false);
  });

  it('shortens a pending probe debounce when the link drops too', () => {
    applyNetInfoState(ONLINE);
    applyNetInfoState(PROBE_FAILED);
    applyNetInfoState(LINK_DOWN);
    vi.advanceTimersByTime(LINK_DOWN_DEBOUNCE_MS);
    expect(getConnectivity().online).toBe(false);
  });

  it('restarts the debounce and probes again when the app wakes up', () => {
    applyNetInfoState(ONLINE);
    applyNetInfoState(PROBE_FAILED);
    vi.advanceTimersByTime(UNREACHABLE_DEBOUNCE_MS - 1_000);
    handleAppStateChange('active');
    expect(NetInfo.refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(UNREACHABLE_DEBOUNCE_MS - 1_000);
    expect(getConnectivity().online).toBe(true);
  });

  it('treats an unknown reachability (null) as online', () => {
    applyNetInfoState({ isConnected: true, isInternetReachable: null });
    expect(getConnectivity().online).toBe(true);
  });
});

describe('reachability probe', () => {
  const configuration = buildReachabilityConfiguration('https://project.supabase.co/', 'anon')!;
  const respond = (status: number, contentType: string) =>
    ({ status, headers: new Headers({ 'content-type': contentType }) }) as Response;

  it('probes our own backend health endpoint with GET and the anon key', () => {
    expect(configuration).toMatchObject({
      reachabilityUrl: 'https://project.supabase.co/auth/v1/health',
      reachabilityMethod: 'GET',
      reachabilityHeaders: { apikey: 'anon' },
    });
  });

  it('accepts the JSON health answer and rejects a captive portal page', async () => {
    await expect(configuration.reachabilityTest!(respond(200, 'application/json'))).resolves.toBe(true);
    await expect(configuration.reachabilityTest!(respond(200, 'text/html'))).resolves.toBe(false);
    await expect(configuration.reachabilityTest!(respond(503, 'application/json'))).resolves.toBe(false);
  });

  it('keeps the library default when the backend is not configured', () => {
    expect(buildReachabilityConfiguration(undefined, 'anon')).toBeNull();
  });
});
