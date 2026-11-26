/** Carrier booking bounds enforced by `reverse_parcel_measurement_check`. */
export const REVERSE_PARCEL_MAX_WEIGHT_G = 50_000;
export const REVERSE_PARCEL_MAX_SIDE_CM = 200;

export interface ReverseParcel {
  readonly weightG: number;
  readonly lengthCm: number;
  readonly widthCm: number;
  readonly heightCm: number;
}

export interface ReverseParcelLine {
  readonly qty: number;
  /** Catalog unit measurements; null when the product is not readable in this scope. */
  readonly unit: ReverseParcel | null;
}

export interface ReverseParcelEstimateInput {
  readonly lines: readonly ReverseParcelLine[];
  /** Units originally picked into the parcel. */
  readonly parcelUnits: number;
  /** Actual measurements recorded when the original parcel was packed. */
  readonly packed: ReverseParcel | null;
}

function whole(value: number): number {
  return Math.ceil(value);
}

function withinBounds(parcel: ReverseParcel): ReverseParcel | null {
  const sides = [parcel.lengthCm, parcel.widthCm, parcel.heightCm];
  return parcel.weightG >= 1 &&
    parcel.weightG <= REVERSE_PARCEL_MAX_WEIGHT_G &&
    sides.every((side) => side >= 1 && side <= REVERSE_PARCEL_MAX_SIDE_CM)
    ? parcel
    : null;
}

/**
 * Declared measurements for booking a reverse waybill; the carrier reweighs at pickup.
 * A whole-parcel return reuses the packed parcel. A partial return sums catalog unit weight
 * and takes the largest unit side per axis, never exceeding the packed parcel. Returns null
 * when no trustworthy measurement exists, leaving the request for Ops authorization.
 */
export function estimateReverseParcel(
  input: ReverseParcelEstimateInput,
): ReverseParcel | null {
  const units = input.lines.reduce((sum, line) => sum + line.qty, 0);
  const packed = input.packed
    ? {
        weightG: whole(input.packed.weightG),
        lengthCm: whole(input.packed.lengthCm),
        widthCm: whole(input.packed.widthCm),
        heightCm: whole(input.packed.heightCm),
      }
    : null;
  if (packed && units > 0 && units === input.parcelUnits) {
    return withinBounds(packed);
  }
  if (units === 0 || input.lines.some((line) => !line.unit)) return null;
  const known = input.lines.flatMap((line) =>
    line.unit ? [{ qty: line.qty, unit: line.unit }] : [],
  );
  const catalog = {
    weightG: known.reduce(
      (sum, line) => sum + whole(line.unit.weightG) * line.qty,
      0,
    ),
    lengthCm: Math.max(...known.map((line) => whole(line.unit.lengthCm))),
    widthCm: Math.max(...known.map((line) => whole(line.unit.widthCm))),
    heightCm: Math.max(...known.map((line) => whole(line.unit.heightCm))),
  };
  return withinBounds(
    packed
      ? {
          weightG: Math.min(catalog.weightG, packed.weightG),
          lengthCm: Math.min(catalog.lengthCm, packed.lengthCm),
          widthCm: Math.min(catalog.widthCm, packed.widthCm),
          heightCm: Math.min(catalog.heightCm, packed.heightCm),
        }
      : catalog,
  );
}
