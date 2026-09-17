import type {
  ConsumeResetTokenInput,
  ConsumeResetTokenResult,
  ResetOwner,
  ResetTokenInput,
  ResetTokenResult,
} from '../domain/password-reset.types';

export abstract class PasswordResetRepository {
  /**
   * Pre-authentication lookup: resolves the single eligible tenant account for an
   * email, or `null` when there is no match or the match is ambiguous.
   */
  abstract findTarget(email: string): Promise<ResetOwner | null>;

  /**
   * Persists the hashed reset token for a delivery. Re-checks account eligibility
   * inside the tenant transaction so an account disabled between request and
   * delivery is suppressed. Idempotent on retry via the delivery id.
   */
  abstract createResetToken(input: ResetTokenInput): Promise<ResetTokenResult>;

  /**
   * Pre-authentication token lookup and consumption: resolves the owning tenant
   * from the token hash, re-checks account eligibility, rejects a new password
   * identical to the current one (outcome `same_as_current`, token left unused),
   * then atomically claims the token (single use), sets the new password hash,
   * invalidates other outstanding reset tokens and revokes all active sessions
   * for the user.
   */
  abstract consumeResetToken(
    input: ConsumeResetTokenInput,
  ): Promise<ConsumeResetTokenResult>;

  /**
   * Read-only pre-flight check: resolves the token pre-auth and re-checks
   * account eligibility, without claiming the token or mutating anything.
   * Lets the client show an "invalid link" state before the user fills in a
   * new password.
   */
  abstract verifyResetToken(tokenHash: string, now: Date): Promise<boolean>;
}
