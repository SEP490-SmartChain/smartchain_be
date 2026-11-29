import { dispatchFailure } from './dispatch-state';

const MAX_PARCEL_COD = 50_000_000n;
const WHOLE_VND = /^(0|[1-9][0-9]{0,11})$/;

export interface ParcelCodFreeze {
  readonly goodsDueVnd: string;
  readonly quotedFeeVnd: string;
  readonly finalCodVnd: string;
  readonly quotedAt: string;
  readonly expiresAt: string;
  readonly orderVersion: number;
  readonly packingVersion: number;
  readonly carrierAccountId: string;
  readonly carrierId: string;
  readonly serviceId: string;
}

/** Use the same COD ceiling as the outbound carrier booking adapter. */
export function computeParcelCod(goodsVnd: string, feeVnd: string): string {
  if (!WHOLE_VND.test(goodsVnd) || !WHOLE_VND.test(feeVnd))
    throw dispatchFailure('INVALID_PACKED_MONEY');
  const cod = BigInt(goodsVnd) + BigInt(feeVnd);
  if (cod > MAX_PARCEL_COD) throw dispatchFailure('AUTO_COD_OUT_OF_RANGE');
  return cod.toString();
}
