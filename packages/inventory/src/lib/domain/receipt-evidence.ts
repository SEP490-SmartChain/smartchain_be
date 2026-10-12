import { ApplicationError, type EvidenceObject } from '@smartchain/shared';

export interface ReceiptEvidenceInput {
  readonly operationKey: string;
  readonly contentType: EvidenceObject['contentType'];
  readonly fileSizeBytes: number;
  readonly sha256: string;
}

export function evidenceError(
  reason:
    | 'INVALID'
    | 'NOT_FOUND'
    | 'FORBIDDEN'
    | 'CONFLICT'
    | 'LIMIT'
    | 'UNVERIFIED',
) {
  return new ApplicationError({
    category:
      reason === 'NOT_FOUND'
        ? 'NOT_FOUND'
        : reason === 'FORBIDDEN'
          ? 'AUTHORIZATION'
          : reason === 'INVALID'
            ? 'VALIDATION'
            : 'CONFLICT',
    code: `INBOUND.EVIDENCE_${reason}`,
    message: 'Receipt image evidence cannot be used for this operation.',
    messageKey:
      reason === 'NOT_FOUND'
        ? 'common.notFound'
        : reason === 'FORBIDDEN'
          ? 'common.forbidden'
          : reason === 'INVALID'
            ? 'upload.evidenceInvalid'
            : 'inbound.evidenceConflict',
  });
}

export function validateReceiptEvidence(input: ReceiptEvidenceInput): void {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      input.operationKey,
    ) ||
    !['image/png', 'image/jpeg', 'image/webp'].includes(input.contentType) ||
    !Number.isInteger(input.fileSizeBytes) ||
    input.fileSizeBytes < 12 ||
    input.fileSizeBytes > 5 * 1024 * 1024 ||
    !/^[0-9a-f]{64}$/.test(input.sha256)
  )
    throw evidenceError('INVALID');
}
