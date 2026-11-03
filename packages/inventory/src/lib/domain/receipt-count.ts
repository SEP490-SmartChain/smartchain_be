import { createHash } from 'node:crypto';

import { ApplicationError } from '@orca/shared';

import { meetsInboundShelfLife } from './fefo-plan';

export interface CountLotInput {
  readonly lotCode?: string;
  readonly receivedQty: number;
  readonly manufacturedOn?: string;
  readonly expiresOn?: string;
}

export interface ReceiptCountInput {
  readonly generateLotCodes?: boolean;
  readonly operationKey: string;
  readonly expectedVersion: number;
  readonly inboundLineId: string;
  readonly receivedQty: number;
  readonly lots: readonly CountLotInput[];
}

export function countError(
  reason:
    | 'INVALID_INPUT'
    | 'INVALID_LOT'
    | 'NOT_FOUND'
    | 'INVALID_STATE'
    | 'STALE'
    | 'KEY_CONFLICT'
    | 'ALREADY_COUNTED'
    | 'LOT_CONFLICT'
    | 'FORBIDDEN',
  message: string,
): ApplicationError {
  return new ApplicationError({
    category:
      reason === 'NOT_FOUND'
        ? 'NOT_FOUND'
        : reason === 'FORBIDDEN'
          ? 'AUTHORIZATION'
          : reason === 'INVALID_INPUT' || reason === 'INVALID_LOT'
            ? 'VALIDATION'
            : 'CONFLICT',
    code: `INBOUND.COUNT_${reason}`,
    message,
    messageKey:
      reason === 'NOT_FOUND'
        ? 'common.notFound'
        : reason === 'FORBIDDEN'
          ? 'common.forbidden'
          : reason === 'INVALID_INPUT' || reason === 'INVALID_LOT'
            ? 'inbound.countInvalid'
            : 'inbound.countConflict',
  });
}

/** Hash business input, excluding the optimistic token so an uncertain retry is stable. */
export function countPayloadHash(
  asnId: string,
  input: ReceiptCountInput,
  allowUntracked = false,
): string {
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (
    !uuid.test(asnId) ||
    !uuid.test(input.inboundLineId) ||
    !uuid.test(input.operationKey) ||
    !Number.isInteger(input.expectedVersion) ||
    input.expectedVersion < 1 ||
    input.expectedVersion >= 2_147_483_647 ||
    !Number.isInteger(input.receivedQty) ||
    input.receivedQty < 0 ||
    input.receivedQty > 1_000_000 ||
    !Array.isArray(input.lots) ||
    input.lots.length > 50
  ) {
    throw countError(
      'INVALID_INPUT',
      'Use a valid receipt version and an actual quantity from 0 to 1000000.',
    );
  }
  const codes = new Set<string>();
  const lots = input.lots
    .map((lot) => {
      if (!lot || typeof lot !== 'object')
        throw countError(
          'INVALID_INPUT',
          'Each lot must contain physical count data.',
        );
      const code: string =
        typeof lot.lotCode === 'string' ? lot.lotCode.trim() : '';
      if (
        (!code && !allowUntracked && input.generateLotCodes !== true) ||
        code.length > 100 ||
        Array.from(code).some(
          (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
        ) ||
        (code !== '' && codes.has(code)) ||
        !Number.isInteger(lot.receivedQty) ||
        lot.receivedQty <= 0 ||
        lot.receivedQty > 1_000_000
      ) {
        throw countError(
          'INVALID_INPUT',
          'Each physical lot needs a unique code and a positive integer quantity.',
        );
      }
      if (code !== '') codes.add(code);
      for (const date of [lot.manufacturedOn, lot.expiresOn])
        if (date !== undefined) countDate(date);
      return {
        lotCode: code || null,
        receivedQty: lot.receivedQty,
        manufacturedOn: lot.manufacturedOn ?? null,
        expiresOn: lot.expiresOn ?? null,
      };
    })
    .sort((a, b) =>
      `${a.lotCode ?? ''}\u0000${a.receivedQty}\u0000${a.manufacturedOn ?? ''}\u0000${a.expiresOn ?? ''}`.localeCompare(
        `${b.lotCode ?? ''}\u0000${b.receivedQty}\u0000${b.manufacturedOn ?? ''}\u0000${b.expiresOn ?? ''}`,
        'en',
      ),
    );
  if (
    (!allowUntracked || lots.length > 0) &&
    lots.reduce((sum, lot) => sum + lot.receivedQty, 0) !== input.receivedQty
  ) {
    throw countError(
      'INVALID_INPUT',
      'Lot quantities must equal the observed quantity; use no lots when zero units arrived.',
    );
  }
  return createHash('sha256')
    .update(
      JSON.stringify({
        asnId: asnId.toLowerCase(),
        inboundLineId: input.inboundLineId.toLowerCase(),
        generateLotCodes: input.generateLotCodes === true,
        receivedQty: input.receivedQty,
        lots,
      }),
    )
    .digest('hex');
}

export function countDate(value: string): Date {
  const date = new Date(value);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value.startsWith('0000-') ||
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw countError(
      'INVALID_LOT',
      'Enter a real calendar date in YYYY-MM-DD format.',
    );
  }
  return date;
}

export function countLotDates(
  input: CountLotInput,
  product: {
    manufactureRequired?: boolean;
    trackExpiry: boolean;
    shelfLifeDays: number | null;
    minimumPct: number;
  },
  localDate: string,
  existing?: { manufacturedOn: Date | null; expiresOn: Date | null },
): {
  manufacturedOn: Date | null;
  expiresOn: Date | null;
  requiresQuarantine: boolean;
} {
  const manufacturedOn = input.manufacturedOn
    ? countDate(input.manufacturedOn)
    : (existing?.manufacturedOn ?? null);
  if (product.manufactureRequired && !manufacturedOn)
    throw countError(
      'INVALID_LOT',
      'This SKU requires the manufacture date printed on its packaging.',
    );
  let expiresOn = input.expiresOn ? countDate(input.expiresOn) : null;
  if (
    !expiresOn &&
    product.trackExpiry &&
    manufacturedOn &&
    product.shelfLifeDays !== null &&
    product.shelfLifeDays > 0
  ) {
    expiresOn = new Date(
      manufacturedOn.getTime() + product.shelfLifeDays * 86_400_000,
    );
    if (
      !Number.isFinite(expiresOn.getTime()) ||
      expiresOn.getUTCFullYear() > 9999
    )
      throw countError(
        'INVALID_LOT',
        'The derived expiry is outside the supported calendar.',
      );
  }
  if (
    manufacturedOn &&
    (manufacturedOn.getTime() > Date.parse(localDate) ||
      (expiresOn && expiresOn <= manufacturedOn))
  ) {
    throw countError(
      'INVALID_LOT',
      'Manufacture must not be in the future and expiry must be after manufacture.',
    );
  }
  if (
    existing &&
    (manufacturedOn?.getTime() !== existing.manufacturedOn?.getTime() ||
      expiresOn?.getTime() !== existing.expiresOn?.getTime())
  ) {
    throw countError(
      'LOT_CONFLICT',
      'Lot dates differ from the recorded provenance. Check the packaging or use the discrepancy flow.',
    );
  }
  let requiresQuarantine =
    expiresOn !== null && expiresOn.getTime() <= Date.parse(localDate);
  if (product.trackExpiry) {
    try {
      requiresQuarantine = !meetsInboundShelfLife({
        expiresOn,
        manufacturedOn,
        shelfLifeDays: product.shelfLifeDays,
        localDate,
        minimumPct: product.minimumPct,
      });
    } catch (error) {
      if (
        error instanceof ApplicationError &&
        error.code === 'INVENTORY.MISSING_EXPIRY'
      )
        throw countError(
          'INVALID_LOT',
          'Expiry-controlled goods need expiry and a verifiable shelf-life duration.',
        );
      throw error;
    }
  }
  return { manufacturedOn, expiresOn, requiresQuarantine };
}
