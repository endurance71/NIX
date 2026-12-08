import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONNECTION_BANNER_DELAY_MS,
  getConnectionBanner,
  resetConnectionBannerForTests,
  setConnectionBannerSessionOffline,
} from './connectionBanner';
import { applyNetInfoState, LINK_DOWN_DEBOUNCE_MS, resetConnectivityForTests } from './connectivity';

vi.mock('react-native', () => ({ AppState: { addEventListener: vi.fn(() => ({ remove() {} })) } }));
vi.mock('@react-native-community/netinfo', () => ({
  default: {
    configure: vi.fn(),
    addEventListener: vi.fn(() => () => {}),
    refresh: vi.fn(async () => null),
    fetch: vi.fn(),
  },
}));

const ONLINE = { isConnected: true, isInternetReachable: true };
const LINK_DOWN = { isConnected: false, isInternetReachable: false };

function goOffline() {
  applyNetInfoState(LINK_DOWN);
  vi.advanceTimersByTime(LINK_DOWN_DEBOUNCE_MS);
}

describe('connection banner', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetConnectivityForTests();
    resetConnectionBannerForTests();
    applyNetInfoState(ONLINE);
  });
  afterEach(() => {
    resetConnectionBannerForTests();
    resetConnectivityForTests();
    vi.useRealTimers();
  });

  it('shows "offline" only after the delay', () => {
    goOffline();
    setConnectionBannerSessionOffline(true);
    vi.advanceTimersByTime(CONNECTION_BANNER_DELAY_MS - 1);
    expect(getConnectionBanner()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(getConnectionBanner()).toBe('offline');
  });

  it('never shows a banner for a session that verifies within the delay', () => {
    goOffline();
    setConnectionBannerSessionOffline(true);
    vi.advanceTimersByTime(1_000);
    applyNetInfoState(ONLINE);
    vi.advanceTimersByTime(1_000);
    setConnectionBannerSessionOffline(false);
    vi.advanceTimersByTime(CONNECTION_BANNER_DELAY_MS * 2);
    expect(getConnectionBanner()).toBeNull();
  });

  it('says "connecting" when the network is back but the session is still offline', () => {
    setConnectionBannerSessionOffline(true);
    vi.advanceTimersByTime(CONNECTION_BANNER_DELAY_MS);
    expect(getConnectionBanner()).toBe('connecting');
  });

  it('switches offline → connecting immediately once visible, and hides immediately', () => {
    goOffline();
    setConnectionBannerSessionOffline(true);
    vi.advanceTimersByTime(CONNECTION_BANNER_DELAY_MS);
    expect(getConnectionBanner()).toBe('offline');
    applyNetInfoState(ONLINE);
    expect(getConnectionBanner()).toBe('connecting');
    setConnectionBannerSessionOffline(false);
    expect(getConnectionBanner()).toBeNull();
  });

  it('starts the delay over for the next episode', () => {
    setConnectionBannerSessionOffline(true);
    vi.advanceTimersByTime(CONNECTION_BANNER_DELAY_MS);
    setConnectionBannerSessionOffline(false);
    setConnectionBannerSessionOffline(true);
    expect(getConnectionBanner()).toBeNull();
    vi.advanceTimersByTime(CONNECTION_BANNER_DELAY_MS);
    expect(getConnectionBanner()).toBe('connecting');
  });
});
