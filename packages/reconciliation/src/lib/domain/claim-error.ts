import { Prisma } from '@prisma/client';
import { ApplicationError } from '@orca/shared';

const allowed = new Set([
  'FORBIDDEN',
  'NOT_FOUND',
  'INPUT_INVALID',
  'IDEMPOTENCY_CONFLICT',
  'QUANTITY_EXCEEDED',
  'CONTRACT_SNAPSHOT_REQUIRED',
  'DECLARED_COST_MISMATCH',
  'DECLARED_COST_REQUIRED',
  'LEGACY_REVIEW_REQUIRED',
  'CLOSED',
  'STALE_VERSION',
  'EVIDENCE_REQUIRED',
  'CARRIER_REQUIRED',
  'CARRIER_DISPUTE_MISMATCH',
  'INVESTIGATION_REQUIRED',
  'SELLER_NOT_COMPENSABLE',
  'EVIDENCE_NOT_FOUND',
  'EVIDENCE_FROZEN',
  'EVIDENCE_INVALID',
  'EVIDENCE_LIMIT',
  'EVIDENCE_EXPIRED',
  'CREDIT_NOT_COMMITTED',
]);
export function claimError(code: string): ApplicationError {
  const category =
    code === 'FORBIDDEN'
      ? 'AUTHORIZATION'
      : code.endsWith('NOT_FOUND')
        ? 'NOT_FOUND'
        : [
              'INPUT_INVALID',
              'DECLARED_COST_REQUIRED',
              'EVIDENCE_INVALID',
            ].includes(code)
          ? 'VALIDATION'
          : [
                'STALE_VERSION',
                'IDEMPOTENCY_CONFLICT',
                'CLOSED',
                'EVIDENCE_FROZEN',
                'QUANTITY_EXCEEDED',
              ].includes(code)
            ? 'CONFLICT'
            : 'BUSINESS_RULE';
  return new ApplicationError({
    category,
    code: `CLAIM.${code}`,
    message: `Claim operation: ${code.toLowerCase().replace(/_/g, ' ')}.`,
    messageKey: `claim.${code}`,
  });
}
export function rethrowClaimError(error: unknown): never {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2010'
  ) {
    // Prisma redacts a raised 23505 message to "Unique constraint failed".
    if (error.meta?.['code'] === '23505')
      throw claimError('IDEMPOTENCY_CONFLICT');
    const message = error.meta?.['message'];
    const code =
      typeof message === 'string'
        ? /\bCLAIM\.([A-Z_]+)\b/.exec(message)?.[1]
        : undefined;
    if (code && allowed.has(code)) throw claimError(code);
  }
  throw error;
}
