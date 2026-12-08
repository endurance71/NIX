/**
 * The typed confirmation on the delete-account screen: the username or the account e-mail;
 * either one shows the person means this account. A leading `@` and letter case are ignored.
 */
export function accountDeletionConfirmationMatches(
  confirmation: string,
  username: string,
  email: string | null | undefined,
): boolean {
  const typedConfirmation = confirmation.trim().replace(/^@/, '').toLowerCase();
  return Boolean(typedConfirmation) && (
    (Boolean(username) && typedConfirmation === username.toLowerCase())
    || (Boolean(email) && typedConfirmation === email?.toLowerCase())
  );
}

/** The delete action stays disabled offline, while working, until confirmed and (if any) with a password. */
export function isAccountDeletionDisabled({
  canUseNetworkSession,
  loading,
  confirmationMatches,
  hasPassword,
  password,
}: {
  canUseNetworkSession: boolean;
  loading: boolean;
  confirmationMatches: boolean;
  hasPassword: boolean;
  password: string;
}): boolean {
  return !canUseNetworkSession || loading || !confirmationMatches || (hasPassword && !password);
}
