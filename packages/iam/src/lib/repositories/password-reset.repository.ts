import type {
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
}
