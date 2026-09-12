export abstract class PasswordResetRateLimiter {
  abstract consumeIp(ipDigest: string): Promise<boolean>;
  abstract reserveEmail(emailDigest: string): Promise<boolean>;
}
