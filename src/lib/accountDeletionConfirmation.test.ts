import { describe, expect, it } from 'vitest';
import {
  accountDeletionConfirmationMatches,
  isAccountDeletionDisabled,
} from './accountDeletionConfirmation';

describe('accountDeletionConfirmationMatches', () => {
  it('accepts the username with or without @, ignoring case and spaces', () => {
    expect(accountDeletionConfirmationMatches('nix_user', 'nix_user', null)).toBe(true);
    expect(accountDeletionConfirmationMatches('  @NIX_User ', 'nix_user', null)).toBe(true);
  });

  it('accepts the account e-mail', () => {
    expect(accountDeletionConfirmationMatches('Tester@Example.com', '', 'tester@example.com')).toBe(true);
  });

  it('rejects empty input and anything else', () => {
    expect(accountDeletionConfirmationMatches('', '', '')).toBe(false);
    expect(accountDeletionConfirmationMatches('  @ ', 'nix_user', 'a@b.c')).toBe(false);
    expect(accountDeletionConfirmationMatches('other', 'nix_user', 'a@b.c')).toBe(false);
    expect(accountDeletionConfirmationMatches('nix_user', '', undefined)).toBe(false);
  });
});

describe('isAccountDeletionDisabled', () => {
  const ready = {
    canUseNetworkSession: true,
    loading: false,
    confirmationMatches: true,
    hasPassword: true,
    password: 'secret',
  };

  it('is enabled only when online, idle, confirmed and with a password where needed', () => {
    expect(isAccountDeletionDisabled(ready)).toBe(false);
    expect(isAccountDeletionDisabled({ ...ready, hasPassword: false, password: '' })).toBe(false);
  });

  it('is disabled when any requirement is missing', () => {
    expect(isAccountDeletionDisabled({ ...ready, canUseNetworkSession: false })).toBe(true);
    expect(isAccountDeletionDisabled({ ...ready, loading: true })).toBe(true);
    expect(isAccountDeletionDisabled({ ...ready, confirmationMatches: false })).toBe(true);
    expect(isAccountDeletionDisabled({ ...ready, password: '' })).toBe(true);
  });
});
