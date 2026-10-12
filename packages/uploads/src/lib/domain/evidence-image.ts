import { createHash } from 'node:crypto';

import { ApplicationError } from '@smartchain/shared';

import type { EvidenceObject } from '../ports/evidence-storage.port';

export const EVIDENCE_MAX_BYTES = 5 * 1024 * 1024;

export function invalidEvidence(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'UPLOAD.EVIDENCE_INVALID',
    message: 'Use an unchanged JPEG, PNG or WebP image up to 5 MB.',
    messageKey: 'upload.evidenceInvalid',
  });
}

export function validateEvidenceObject(input: EvidenceObject): void {
  if (
    !['image/jpeg', 'image/png', 'image/webp'].includes(input.contentType) ||
    !Number.isInteger(input.fileSizeBytes) ||
    input.fileSizeBytes < 12 ||
    input.fileSizeBytes > EVIDENCE_MAX_BYTES ||
    !/^[0-9a-f]{64}$/.test(input.sha256) ||
    !input.objectKey ||
    input.objectKey.length > 1024 ||
    input.objectKey
      .split('/')
      .some((part) => !part || part === '.' || part === '..')
  ) {
    throw invalidEvidence();
  }
}

/** File signatures reject mislabeled text/SVG; SHA-256 binds every byte. */
export function verifyEvidenceBytes(
  input: EvidenceObject,
  bytes: Uint8Array,
): void {
  validateEvidenceObject(input);
  const buffer = Buffer.from(bytes);
  const isImage =
    input.contentType === 'image/png'
      ? buffer
          .subarray(0, 8)
          .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : input.contentType === 'image/jpeg'
        ? buffer[0] === 255 &&
          buffer[1] === 216 &&
          buffer[2] === 255 &&
          buffer[buffer.length - 2] === 255 &&
          buffer[buffer.length - 1] === 217
        : buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
          buffer.subarray(8, 12).toString('ascii') === 'WEBP';
  if (
    !isImage ||
    buffer.length !== input.fileSizeBytes ||
    createHash('sha256').update(buffer).digest('hex') !== input.sha256
  ) {
    throw invalidEvidence();
  }
}
