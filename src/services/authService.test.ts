import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  signInWithPassword,
  signUpWithPassword,
  requestPasswordReset,
  updatePassword,
  reauthenticatePasswordChange,
  signOut,
} from './authService';

const { mockAuth } = vi.hoisted(() => ({
  mockAuth: {
    signInWithPassword: vi.fn(),
    signUp: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    updateUser: vi.fn(),
    reauthenticate: vi.fn(),
    signInWithIdToken: vi.fn(),
    signOut: vi.fn(),
  },
}));

vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: mockAuth,
  },
}));

describe('authService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loguje przez e-mail i hasło', async () => {
    mockAuth.signInWithPassword.mockResolvedValue({ data: null, error: null });

    await signInWithPassword('test@example.com', 'password123');

    expect(mockAuth.signInWithPassword).toHaveBeenCalledWith({
      email: 'test@example.com',
      password: 'password123',
    });
  });

  it('rejestruje konto z redirect url', async () => {
    mockAuth.signUp.mockResolvedValue({ data: null, error: null });

    await signUpWithPassword('test@example.com', 'password123');

    expect(mockAuth.signUp).toHaveBeenCalledWith({
      email: 'test@example.com',
      password: 'password123',
      options: {
        emailRedirectTo: 'nix://auth/callback',
        data: {
          language: 'en',
          locale: 'en',
        },
      },
    });
  });

  it('rejestruje konto z przekazanym locale', async () => {
    mockAuth.signUp.mockResolvedValue({ data: null, error: null });

    await signUpWithPassword('test@example.com', 'password123', 'pl');

    expect(mockAuth.signUp).toHaveBeenCalledWith({
      email: 'test@example.com',
      password: 'password123',
      options: {
        emailRedirectTo: 'nix://auth/callback',
        data: {
          language: 'pl',
          locale: 'pl',
        },
      },
    });
  });

  it('wysyła e-mail resetu hasła', async () => {
    mockAuth.resetPasswordForEmail.mockResolvedValue({ data: null, error: null });

    await requestPasswordReset('test@example.com');

    expect(mockAuth.resetPasswordForEmail).toHaveBeenCalledWith('test@example.com', {
      redirectTo: 'nix://auth/callback',
    });
  });

  it('aktualizuje hasło użytkownika', async () => {
    mockAuth.updateUser.mockResolvedValue({ data: null, error: null });

    await updatePassword('new-password-123');

    expect(mockAuth.updateUser).toHaveBeenCalledWith({
      password: 'new-password-123',
    });
  });

  it('aktualizuje hasło użytkownika z nonce', async () => {
    mockAuth.updateUser.mockResolvedValue({ data: null, error: null });

    await updatePassword('new-password-123', undefined, '654321');

    expect(mockAuth.updateUser).toHaveBeenCalledWith({
      password: 'new-password-123',
      nonce: '654321',
    });
  });

  it('aktualizuje hasło użytkownika z aktualnym hasłem', async () => {
    mockAuth.updateUser.mockResolvedValue({ data: null, error: null });

    await updatePassword('new-password-123', 'old-password-123');

    expect(mockAuth.updateUser).toHaveBeenCalledWith({
      password: 'new-password-123',
      current_password: 'old-password-123',
    });
  });

  it('wysyła nonce do ponownej autoryzacji zmiany hasła', async () => {
    mockAuth.reauthenticate.mockResolvedValue({ data: null, error: null });

    await reauthenticatePasswordChange();

    expect(mockAuth.reauthenticate).toHaveBeenCalledTimes(1);
  });

  it('wywołuje signOut', async () => {
    mockAuth.signOut.mockResolvedValue({ error: null });

    await signOut();

    expect(mockAuth.signOut).toHaveBeenCalledTimes(1);
  });

  it('wylogowuje lokalnie, gdy globalne wylogowanie się nie uda (offline)', async () => {
    const offline = new Error('Failed to fetch');
    mockAuth.signOut
      .mockResolvedValueOnce({ error: offline })
      .mockResolvedValueOnce({ error: null });

    const result = await signOut();

    expect(mockAuth.signOut).toHaveBeenNthCalledWith(2, { scope: 'local' });
    expect(result.error).toBeNull();
  });

  it('zwraca pierwotny błąd, gdy nawet lokalne wylogowanie się nie uda', async () => {
    const offline = new Error('Failed to fetch');
    mockAuth.signOut
      .mockResolvedValueOnce({ error: offline })
      .mockResolvedValueOnce({ error: new Error('storage') });

    const result = await signOut();

    expect(result.error).toBe(offline);
  });
});
