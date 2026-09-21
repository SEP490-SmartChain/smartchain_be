export abstract class PasswordResetRateLimiter {
  abstract consumeIp(ipDigest: string): Promise<boolean>;
  abstract reserveEmail(emailDigest: string): Promise<boolean>;
  abstract consumeConfirmAttempt(ipDigest: string): Promise<boolean>;
}
