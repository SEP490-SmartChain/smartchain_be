import { createHash } from 'node:crypto';

import { ApplicationError } from '@orca/shared';

import { countDate } from './receipt-count';

export interface PackagingRequest {
  operationKey: string;
  expectedVersion: number;
  inboundLineId: string;
  evidenceId: string;
}
export interface PackagingAcceptance {
  confirmed: true;
  lotCode?: string;
  manufacturedOn?: string;
  expiresOn?: string;
}
export type AcceptedPackaging = {
  lotCode: string | null;
  manufacturedOn: string | null;
  expiresOn: string | null;
  requiresQuarantine: boolean;
};
export interface PackagingProposal {
  v: 1;
  state: 'RUNNING' | 'READY' | 'FALLBACK';
  actorId: string;
  asnId: string;
  inboundLineId: string;
  evidenceId: string;
  evidenceSha256: string;
  receiptVersion: number;
  receivingRound: number;
  sourceVersion: string;
  requestHash: string;
  inferenceId?: string;
  result?: { lotText: string | null; expiryText: string | null };
  reason?: 'DISABLED' | 'QUOTA_EXCEEDED' | 'UNAVAILABLE';
  accepted?: AcceptedPackaging;
}
export interface PackagingAvailability {
  enabled: boolean;
  images: Array<{ id: string; createdAt: string; note: string | null }>;
}
export interface PackagingProjection {
  id: string;
  receiptId: string;
  inboundLineId: string;
  evidenceId: string;
  receiptVersion: number;
  receivingRound: number;
  state: 'RUNNING' | 'READY' | 'FALLBACK' | 'ACCEPTED';
  model: string | null;
  confidence: number | null;
  lotText: string | null;
  expiryText: string | null;
  reason: 'DISABLED' | 'QUOTA_EXCEEDED' | 'UNAVAILABLE' | null;
  accepted: AcceptedPackaging | null;
}
export const PACKAGING_SOURCE = 'RECEIPT_PACKAGING';
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function packagingError(
  reason: 'INVALID' | 'FORBIDDEN' | 'NOT_FOUND' | 'STALE' | 'CONFLICT',
): ApplicationError {
  return new ApplicationError({
    category:
      reason === 'FORBIDDEN'
        ? 'AUTHORIZATION'
        : reason === 'NOT_FOUND'
          ? 'NOT_FOUND'
          : reason === 'INVALID'
            ? 'VALIDATION'
            : 'CONFLICT',
    code: `INBOUND.PACKAGING_${reason}`,
    message:
      reason === 'INVALID'
        ? 'Use a verified packaging image and confirm the fields against the package.'
        : reason === 'FORBIDDEN'
          ? 'Current assigned Warehouse Staff access is required.'
          : reason === 'NOT_FOUND'
            ? 'Packaging evidence is not visible in this receipt.'
            : 'The receipt or suggestion changed. Reload and check the saved evidence before continuing.',
    messageKey:
      reason === 'INVALID'
        ? 'inbound.packagingInvalid'
        : reason === 'FORBIDDEN'
          ? 'common.forbidden'
          : reason === 'NOT_FOUND'
            ? 'common.notFound'
            : 'inbound.packagingConflict',
  });
}
export function packagingRequestHash(
  asnId: string,
  input: PackagingRequest,
): string {
  if (
    ![asnId, input.operationKey, input.inboundLineId, input.evidenceId].every(
      (id) => typeof id === 'string' && UUID.test(id),
    ) ||
    !Number.isInteger(input.expectedVersion) ||
    input.expectedVersion < 1 ||
    input.expectedVersion >= 2147483647
  )
    throw packagingError('INVALID');
  return createHash('sha256')
    .update(
      JSON.stringify({
        asnId: asnId.toLowerCase(),
        inboundLineId: input.inboundLineId.toLowerCase(),
        evidenceId: input.evidenceId.toLowerCase(),
        expectedVersion: input.expectedVersion,
      }),
    )
    .digest('hex');
}
export function normalizePackagingAcceptance(
  input: PackagingAcceptance,
): Omit<AcceptedPackaging, 'requiresQuarantine'> {
  if (input.confirmed !== true) throw packagingError('INVALID');
  if (input.lotCode !== undefined && typeof input.lotCode !== 'string')
    throw packagingError('INVALID');
  const lotCode = input.lotCode?.trim() || null;
  if (
    lotCode &&
    (lotCode.length > 100 ||
      [...lotCode].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
  )
    throw packagingError('INVALID');
  for (const value of [input.manufacturedOn, input.expiresOn])
    if (value !== undefined) countDate(value);
  if (!lotCode && !input.expiresOn) throw packagingError('INVALID');
  return {
    lotCode,
    manufacturedOn: input.manufacturedOn ?? null,
    expiresOn: input.expiresOn ?? null,
  };
}

/** Stored JSON is untrusted too; no field is spread into an API projection. */
export function readPackagingProposal(value: unknown): PackagingProposal {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw packagingError('CONFLICT');
  const p = value as Record<string, unknown>;
  if (
    p.v !== 1 ||
    !['RUNNING', 'READY', 'FALLBACK'].includes(String(p.state)) ||
    !['actorId', 'asnId', 'inboundLineId', 'evidenceId'].every(
      (key) => typeof p[key] === 'string' && UUID.test(p[key]),
    ) ||
    typeof p.evidenceSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(p.evidenceSha256) ||
    typeof p.requestHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(p.requestHash) ||
    !Number.isInteger(p.receiptVersion) ||
    Number(p.receiptVersion) < 1 ||
    !Number.isInteger(p.receivingRound) ||
    Number(p.receivingRound) < 1 ||
    typeof p.sourceVersion !== 'string' ||
    !Number.isFinite(Date.parse(p.sourceVersion))
  )
    throw packagingError('CONFLICT');
  const nested = (v: unknown): Record<string, unknown> => {
    if (!v || typeof v !== 'object' || Array.isArray(v))
      throw packagingError('CONFLICT');
    return v as Record<string, unknown>;
  };
  if (p.state === 'READY') {
    const result = nested(p.result);
    if (
      typeof p.inferenceId !== 'string' ||
      !UUID.test(p.inferenceId) ||
      !['lotText', 'expiryText'].every(
        (k) =>
          result[k] === null ||
          (typeof result[k] === 'string' && result[k].length <= 100),
      ) ||
      Object.keys(result).some((k) => !['lotText', 'expiryText'].includes(k)) ||
      p.reason !== undefined
    )
      throw packagingError('CONFLICT');
  } else if (
    p.result !== undefined ||
    p.inferenceId !== undefined ||
    p.accepted !== undefined ||
    (p.state === 'FALLBACK'
      ? !['DISABLED', 'QUOTA_EXCEEDED', 'UNAVAILABLE'].includes(
          String(p.reason),
        )
      : p.reason !== undefined)
  )
    throw packagingError('CONFLICT');
  if (p.accepted !== undefined) {
    const a = nested(p.accepted);
    if (
      Object.keys(a).length !== 4 ||
      Object.keys(a).some(
        (k) =>
          ![
            'lotCode',
            'manufacturedOn',
            'expiresOn',
            'requiresQuarantine',
          ].includes(k),
      ) ||
      !(a.lotCode === null || typeof a.lotCode === 'string') ||
      typeof a.requiresQuarantine !== 'boolean' ||
      !['manufacturedOn', 'expiresOn'].every(
        (k) =>
          a[k] === null ||
          (typeof a[k] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a[k])),
      )
    )
      throw packagingError('CONFLICT');
    try {
      normalizePackagingAcceptance({
        confirmed: true,
        ...(a.lotCode ? { lotCode: String(a.lotCode) } : {}),
        ...(a.manufacturedOn
          ? { manufacturedOn: String(a.manufacturedOn) }
          : {}),
        ...(a.expiresOn ? { expiresOn: String(a.expiresOn) } : {}),
      });
    } catch {
      throw packagingError('CONFLICT');
    }
  }
  return value as PackagingProposal;
}
