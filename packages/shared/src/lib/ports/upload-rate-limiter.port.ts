export interface UploadRateLimitDecision {
  readonly isAllowed: boolean;
  readonly retryAfterSeconds: number;
}

export abstract class UploadRateLimiter {
  abstract consume(
    tenantId: string,
    actorUserId: string,
  ): Promise<UploadRateLimitDecision>;
}
