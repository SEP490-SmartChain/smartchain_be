import { randomUUID } from 'node:crypto';
import type { EvidenceObject } from '@orca/shared';
import { pickError } from './pick-scan';

export interface PickEvidenceScope {
  tenantId: string;
  warehouseId: string;
  lineId: string;
  actorId: string;
}
const types = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
} as const;
export function pickEvidenceObject(
  key: string,
  scope: PickEvidenceScope,
  own = true,
): EvidenceObject {
  const prefix = `tenants/${scope.tenantId}/warehouses/${scope.warehouseId}/pick-lines/${scope.lineId}/`;
  const parts = key.startsWith(prefix)
    ? key
        .slice(prefix.length)
        .match(
          /^([0-9a-f-]{36})\/([0-9a-f-]{36})-([1-9][0-9]{0,6})-([0-9a-f]{64})\.(png|jpg|webp)$/,
        )
    : null;
  const actor = parts?.[1],
    size = Number(parts?.[3]),
    hash = parts?.[4],
    extension = parts?.[5];
  if (
    !parts ||
    (own && actor !== scope.actorId) ||
    !hash ||
    size < 12 ||
    size > 5 * 1024 * 1024 ||
    !extension ||
    !(extension in types)
  )
    throw pickError(
      'INVALID_EVIDENCE',
      'Upload a verified image for this assigned pick line.',
      'VALIDATION',
    );
  return {
    objectKey: key,
    fileSizeBytes: size,
    sha256: hash,
    contentType: types[extension as keyof typeof types],
  };
}
export function newPickEvidence(
  scope: PickEvidenceScope,
  input: { contentType: string; fileSizeBytes: number; sha256: string },
): EvidenceObject {
  const extension = Object.entries(types).find(
    ([, type]) => type === input.contentType,
  )?.[0];
  if (
    !extension ||
    !/^[a-f0-9]{64}$/.test(input.sha256) ||
    !Number.isSafeInteger(input.fileSizeBytes)
  )
    throw pickError(
      'INVALID_EVIDENCE',
      'Use a PNG, JPEG or WebP image up to 5 MiB.',
      'VALIDATION',
    );
  return pickEvidenceObject(
    `tenants/${scope.tenantId}/warehouses/${scope.warehouseId}/pick-lines/${scope.lineId}/${scope.actorId}/${randomUUID()}-${input.fileSizeBytes}-${input.sha256}.${extension}`,
    scope,
  );
}
