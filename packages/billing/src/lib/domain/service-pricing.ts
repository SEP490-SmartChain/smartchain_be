import { Prisma } from '@prisma/client';

import { SERVICE_FEE_UNITS, type ServiceFeeType } from '@orca/shared';

import { commercialError } from './commercial.errors';

export interface ServicePriceLine {
  readonly feeType: ServiceFeeType;
  readonly unit: string;
  readonly lowerBound: string;
  readonly upperBound: string | null;
  readonly unitPriceVnd: string;
  readonly rounding: 'CEIL_VND';
}

const QUANTITY = /^(0|[1-9]\d{0,13})(\.\d{1,6})?$/;
const MONEY = /^(0|[1-9]\d{0,19})$/;
// A 20-digit VND rate times a 20-digit scaled quantity must retain its fractional
// remainder until CEIL_VND; changing Prisma.Decimal's global precision affects other modules.
const ExactDecimal = Prisma.Decimal.clone({ precision: 60 });

export function serviceQuantity(
  value: string,
  allowZero = false,
): Prisma.Decimal {
  if (!QUANTITY.test(value)) invalid('INVALID_QUANTITY');
  const quantity = new ExactDecimal(value);
  if (allowZero ? quantity.lt(0) : quantity.lte(0)) invalid('INVALID_QUANTITY');
  return quantity;
}

export function validateServiceLines(lines: readonly ServicePriceLine[]): void {
  if (lines.length === 0 || lines.length > 100) invalid('INVALID_TARIFF_LINES');
  for (const line of lines) {
    if (
      !Object.hasOwn(SERVICE_FEE_UNITS, line.feeType) ||
      SERVICE_FEE_UNITS[line.feeType] !== line.unit ||
      !MONEY.test(line.unitPriceVnd) ||
      line.rounding !== 'CEIL_VND'
    )
      invalid('INVALID_TARIFF_LINE');
    const lower = serviceQuantity(line.lowerBound, true);
    if (line.upperBound !== null && serviceQuantity(line.upperBound).lte(lower))
      invalid('INVALID_TARIFF_BAND');
  }
  for (const type of Object.keys(SERVICE_FEE_UNITS)) {
    const bands = lines
      .filter((line) => line.feeType === type)
      .sort((a, b) => new Prisma.Decimal(a.lowerBound).cmp(b.lowerBound));
    if (bands.length === 0) continue;
    if (!new Prisma.Decimal(bands[0]?.lowerBound ?? '-1').equals(0))
      invalid('TARIFF_BAND_GAP');
    for (let index = 1; index < bands.length; index++) {
      const previous = bands[index - 1];
      const current = bands[index];
      if (
        !previous ||
        !current ||
        previous.upperBound === null ||
        !new Prisma.Decimal(previous.upperBound).equals(current.lowerBound)
      )
        invalid('TARIFF_BAND_GAP');
    }
    if (bands[bands.length - 1]?.upperBound !== null)
      invalid('TARIFF_BAND_GAP');
  }
}

/** Tier selection uses the chargeable operation quantity and [lower, upper) bounds. */
export function priceServiceQuantity(
  type: ServiceFeeType,
  quantity: string,
  includedRemaining: string,
  lines: readonly ServicePriceLine[],
): {
  includedQty: string;
  chargeableQty: string;
  unitPriceVnd: string;
  amountVnd: string;
  appliedRate: ServicePriceLine;
} {
  const qty = serviceQuantity(quantity);
  const included = Prisma.Decimal.min(
    qty,
    serviceQuantity(includedRemaining, true),
  );
  const chargeable = qty.minus(included);
  const matches = lines.filter(
    (line) =>
      line.feeType === type &&
      SERVICE_FEE_UNITS[type] === line.unit &&
      new Prisma.Decimal(line.lowerBound).lte(chargeable) &&
      (line.upperBound === null ||
        new Prisma.Decimal(line.upperBound).gt(chargeable)),
  );
  // Even included work must reference an explicit valid rate, never silently treat a missing tariff as free.
  if (matches.length !== 1) invalid('TARIFF_RATE_UNAVAILABLE');
  const line = matches[0];
  if (!line || !MONEY.test(line.unitPriceVnd) || line.rounding !== 'CEIL_VND')
    invalid('INVALID_TARIFF_LINE');
  const amount = chargeable.times(line.unitPriceVnd).ceil();
  if (amount.gt('99999999999999999999')) invalid('AMOUNT_OUT_OF_RANGE');
  return {
    includedQty: included.toString(),
    chargeableQty: chargeable.toString(),
    unitPriceVnd: line.unitPriceVnd,
    amountVnd: amount.toFixed(0),
    // Included work still needs its configured rate, separate from its zero charge.
    appliedRate: {
      feeType: line.feeType,
      unit: line.unit,
      lowerBound: line.lowerBound,
      upperBound: line.upperBound,
      unitPriceVnd: line.unitPriceVnd,
      rounding: line.rounding,
    },
  };
}

function invalid(reason: string): never {
  throw commercialError(
    reason,
    'The service quantity or tariff configuration is invalid.',
    'VALIDATION',
  );
}
