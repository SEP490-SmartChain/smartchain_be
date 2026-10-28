import { randomUUID } from 'node:crypto';

import { ApplicationError, type EvidenceObject } from '@orca/shared';

export interface HandoverEvidenceScope {
  warehouseId: string;
  manifestId: string;
  actorId: string;
  membershipHash: string;
}
const types = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
} as const;
function invalidEvidence(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'PACK.INVALID_EVIDENCE',
    message:
      'Upload a photograph of the signed handover document for this manifest (JPEG, PNG or WebP, maximum 5 MiB).',
    messageKey: 'upload.evidenceInvalid',
  });
}
export function handoverEvidenceObject(
  key: string,
  scope: HandoverEvidenceScope,
  own = true,
): EvidenceObject {
  const prefix = `warehouses/${scope.warehouseId}/manifests/${scope.manifestId}/${scope.membershipHash}/`;
  const parts = key.startsWith(prefix)
    ? key
        .slice(prefix.length)
        .match(
          /^([0-9a-f-]{36})\/([0-9a-f-]{36})-([1-9][0-9]{0,6})-([0-9a-f]{64})\.(png|jpg|webp)$/,
        )
    : null;
  const size = Number(parts?.[3]),
    hash = parts?.[4],
    extension = parts?.[5];
  if (
    !parts ||
    (own && parts[1] !== scope.actorId) ||
    !hash ||
    size < 12 ||
    size > 5 * 1024 * 1024 ||
    !extension ||
    !(extension in types)
  )
    throw invalidEvidence();
  return {
    objectKey: key,
    fileSizeBytes: size,
    sha256: hash,
    contentType: types[extension as keyof typeof types],
  };
}
export function newHandoverEvidence(
  scope: HandoverEvidenceScope,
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
    throw invalidEvidence();
  return handoverEvidenceObject(
    `warehouses/${scope.warehouseId}/manifests/${scope.manifestId}/${scope.membershipHash}/${scope.actorId}/${randomUUID()}-${input.fileSizeBytes}-${input.sha256}.${extension}`,
    scope,
  );
}
export function manifestCode(now: Date): string {
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(now)
    .replaceAll('-', '');
  return `BG-${date}-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
}
