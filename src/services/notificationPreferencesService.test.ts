import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  getNotificationPreferences,
  resetNotificationPreferencesRpcFallback,
  saveNotificationPreferences,
} from './notificationPreferencesService';

const mockRpc = vi.fn();
const mockMaybeSingle = vi.fn();

vi.mock('../lib/supabase', () => ({
  supabase: {
    rpc: (...args: unknown[]) => mockRpc(...args),
    from: () => ({ select: () => ({ maybeSingle: () => mockMaybeSingle() }) }),
  },
}));

// nixService pulls in the photo cache and native modules; only its missing-RPC check is needed here.
vi.mock('./nixService', () => ({
  isMissingRpcError: (error: { code?: string } | null) => error?.code === 'PGRST202',
}));

const missingFunction = {
  code: 'PGRST202',
  message: 'Could not find the function public.set_notification_preferences(...) in the schema cache',
};

describe('notification preferences', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetNotificationPreferencesRpcFallback();
  });

  it('defaults every category, streak reminders included, to on', async () => {
    mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    await expect(getNotificationPreferences()).resolves.toEqual({
      messages_enabled: true,
      reactions_enabled: true,
      friends_enabled: true,
      streaks_enabled: true,
    });
  });

  it('reads the streak flag, and treats a backend without the column as on', async () => {
    mockMaybeSingle.mockResolvedValueOnce({
      data: { messages_enabled: true, reactions_enabled: false, friends_enabled: true, streaks_enabled: false },
      error: null,
    });
    await expect(getNotificationPreferences()).resolves.toMatchObject({
      reactions_enabled: false,
      streaks_enabled: false,
    });

    mockMaybeSingle.mockResolvedValueOnce({
      data: { messages_enabled: true, reactions_enabled: true, friends_enabled: true },
      error: null,
    });
    await expect(getNotificationPreferences()).resolves.toMatchObject({ streaks_enabled: true });
  });

  it('saves all four flags through the 4-argument RPC', async () => {
    mockRpc.mockResolvedValue({ data: { ok: true }, error: null });
    await saveNotificationPreferences({ ...DEFAULT_NOTIFICATION_PREFERENCES, streaks_enabled: false });
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith('set_notification_preferences', {
      p_messages_enabled: true,
      p_reactions_enabled: true,
      p_friends_enabled: true,
      p_streaks_enabled: false,
    });
  });

  it('falls back to the 3-argument RPC on an older backend and remembers it', async () => {
    mockRpc
      .mockResolvedValueOnce({ data: null, error: missingFunction })
      .mockResolvedValue({ data: { ok: true }, error: null });
    await saveNotificationPreferences({ ...DEFAULT_NOTIFICATION_PREFERENCES, messages_enabled: false });
    expect(mockRpc).toHaveBeenLastCalledWith('set_notification_preferences', {
      p_messages_enabled: false,
      p_reactions_enabled: true,
      p_friends_enabled: true,
    });

    mockRpc.mockClear();
    await saveNotificationPreferences(DEFAULT_NOTIFICATION_PREFERENCES);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc.mock.calls[0][1]).not.toHaveProperty('p_streaks_enabled');
  });

  it('surfaces other errors without a fallback call', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'permission denied' } });
    await expect(saveNotificationPreferences(DEFAULT_NOTIFICATION_PREFERENCES)).rejects.toMatchObject({
      code: '42501',
    });
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });
});
