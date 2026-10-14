import { Prisma } from '@prisma/client';

import { ApplicationError } from '@smartchain/shared';

export type Lane = 'INTRA_PROVINCE' | 'INTRA_REGION' | 'INTER_REGION';
export interface Measurements {
  weightGram: number;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
}
export interface FreightPolicy {
  version: 1;
  divisor: number;
  roundingGram: number;
  returnFeeVnd: string;
  declaredValuePpm: number;
}
export interface FreightBand {
  minWeightG: number;
  maxWeightG: number | null;
  includedWeightG: number;
  stepWeightG: number;
  basePriceVnd: string;
  stepPriceVnd: string;
}
export function ratingError(code: string, conflict = false): ApplicationError {
  return new ApplicationError({
    category: conflict
      ? 'CONFLICT'
      : code.endsWith('NOT_FOUND')
        ? 'NOT_FOUND'
        : code.startsWith('INVALID_')
          ? 'VALIDATION'
          : 'BUSINESS_RULE',
    code: `RATING.${code}`,
    message: `Freight rating could not be completed (${code}).`,
  });
}
function positiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}
export function money(value: string): Prisma.Decimal {
  if (!/^\d{1,20}$/.test(value)) throw ratingError('INVALID_MONEY');
  return new Prisma.Decimal(value);
}
export function parsePolicy(value: unknown): FreightPolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw ratingError('INVALID_POLICY');
  const p = value as Record<string, unknown>;
  if (
    p['version'] !== 1 ||
    typeof p['divisor'] !== 'number' ||
    !positiveInteger(p['divisor']) ||
    typeof p['roundingGram'] !== 'number' ||
    !positiveInteger(p['roundingGram']) ||
    typeof p['returnFeeVnd'] !== 'string' ||
    typeof p['declaredValuePpm'] !== 'number' ||
    !Number.isSafeInteger(p['declaredValuePpm']) ||
    p['declaredValuePpm'] < 0 ||
    p['declaredValuePpm'] > 1_000_000
  )
    throw ratingError('INVALID_POLICY');
  money(p['returnFeeVnd']);
  return {
    version: 1,
    divisor: p['divisor'],
    roundingGram: p['roundingGram'],
    returnFeeVnd: p['returnFeeVnd'],
    declaredValuePpm: p['declaredValuePpm'],
  };
}
export function laneFor(
  from: string,
  to: string,
  fromRegion: string,
  toRegion: string,
): Lane {
  if (!from || !to) throw ratingError('UNKNOWN_REGION');
  if (from === to) return 'INTRA_PROVINCE';
  if (!fromRegion || !toRegion) throw ratingError('UNKNOWN_REGION');
  return fromRegion === toRegion ? 'INTRA_REGION' : 'INTER_REGION';
}
export function chargeableWeight(input: Measurements, policy: FreightPolicy) {
  if (!positiveInteger(input.weightGram))
    throw ratingError('INVALID_MEASUREMENTS');
  const dims = [input.lengthCm, input.widthCm, input.heightCm].map((v) => {
    if (!/^\d{1,6}(\.\d{1,2})?$/.test(v))
      throw ratingError('INVALID_MEASUREMENTS');
    const d = new Prisma.Decimal(v);
    if (d.lte(0)) throw ratingError('INVALID_MEASUREMENTS');
    return d;
  });
  if (!positiveInteger(policy.divisor) || !positiveInteger(policy.roundingGram))
    throw ratingError('INVALID_POLICY');
  const volumetric = dims
    .reduce((a, d) => a.mul(d), new Prisma.Decimal(1))
    .mul(1000)
    .div(policy.divisor);
  const chargeable = Prisma.Decimal.max(input.weightGram, volumetric);
  const rounded = chargeable
    .div(policy.roundingGram)
    .ceil()
    .mul(policy.roundingGram);
  if (rounded.gt(2_147_483_647)) throw ratingError('WEIGHT_LIMIT');
  return {
    volumetricWeightGram: volumetric.toFixed(6),
    chargeableWeightGram: chargeable.toFixed(6),
    roundedWeightGram: rounded.toNumber(),
  };
}
/** Weight intervals are [min,max); the included base is explicit, never inferred from min. */
export function calculateFreight(
  measurements: Measurements,
  band: FreightBand,
  policy: FreightPolicy,
  direction: 'OUTBOUND' | 'RETURN',
  declaredValueVnd = '0',
) {
  parsePolicy(policy);
  const weight = chargeableWeight(measurements, policy);
  if (
    !Number.isSafeInteger(band.minWeightG) ||
    band.minWeightG < 0 ||
    !positiveInteger(band.includedWeightG) ||
    !positiveInteger(band.stepWeightG) ||
    (band.maxWeightG !== null && band.maxWeightG <= band.minWeightG)
  )
    throw ratingError('INVALID_BAND');
  if (
    weight.roundedWeightGram < band.minWeightG ||
    (band.maxWeightG !== null && weight.roundedWeightGram >= band.maxWeightG)
  )
    throw ratingError('MISSING_BAND');
  const steps = Math.ceil(
    Math.max(0, weight.roundedWeightGram - band.includedWeightG) /
      band.stepWeightG,
  );
  for (const value of [
    band.basePriceVnd,
    band.stepPriceVnd,
    policy.returnFeeVnd,
    declaredValueVnd,
  ])
    money(value);
  const base =
    BigInt(band.basePriceVnd) + BigInt(band.stepPriceVnd) * BigInt(steps);
  const returnFee = direction === 'RETURN' ? BigInt(policy.returnFeeVnd) : 0n;
  const declaredFee =
    (BigInt(declaredValueVnd) * BigInt(policy.declaredValuePpm) + 999999n) /
    1000000n;
  const total = base + returnFee + declaredFee;
  if (total >= 10n ** 20n) throw ratingError('MONEY_LIMIT');
  return {
    ...weight,
    freightVnd: base.toString(),
    returnFeeVnd: returnFee.toString(),
    declaredValueFeeVnd: declaredFee.toString(),
    totalVnd: total.toString(),
  };
}
export function validateBands(
  bands: FreightBand[],
  requireCoverage = true,
): void {
  if (!bands.length || bands.length > 100) throw ratingError('INVALID_BANDS');
  const sorted = [...bands].sort((a, b) => a.minWeightG - b.minWeightG);
  if (requireCoverage && sorted.at(0)?.minWeightG !== 0)
    throw ratingError('BAND_GAP');
  let previous: FreightBand | undefined;
  for (const b of sorted) {
    if (
      !Number.isSafeInteger(b.minWeightG) ||
      b.minWeightG < 0 ||
      !positiveInteger(b.includedWeightG) ||
      !positiveInteger(b.stepWeightG) ||
      (b.maxWeightG !== null &&
        (!positiveInteger(b.maxWeightG) || b.maxWeightG <= b.minWeightG))
    )
      throw ratingError('INVALID_BAND');
    money(b.basePriceVnd);
    money(b.stepPriceVnd);
    if (
      previous &&
      (previous.maxWeightG === null || previous.maxWeightG > b.minWeightG)
    )
      throw ratingError('BAND_OVERLAP');
    if (previous && requireCoverage && previous.maxWeightG !== b.minWeightG)
      throw ratingError('BAND_GAP');
    previous = b;
  }
}
