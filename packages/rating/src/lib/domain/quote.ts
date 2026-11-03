import type { ParcelPreviewDto } from '../dto/tariff.dto';
import type { calculateFreight, Lane } from './freight';

export type FreightCalculation = ReturnType<typeof calculateFreight>;
export interface QuoteCandidate {
  carrierId: string;
  serviceId: string;
  eligible: boolean;
  reason: string | null;
  purchase: FreightCalculation | null;
  purchaseVolumeCount: number;
  rateCardId?: string;
  groupId?: string;
  version?: number;
}
export interface ParcelQuote {
  packageId: string;
  warehouseId: string;
  lane: Lane;
  measurements: ParcelPreviewDto;
  sellerTariffId: string;
  sellerTariffVersion: number;
  sellerTariffRevision?: number;
  sellerLineId: string;
  seller: FreightCalculation;
  candidates: QuoteCandidate[];
  complete: boolean;
}
function record(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function calculation(v: unknown): v is FreightCalculation {
  return (
    record(v) &&
    ['freightVnd', 'returnFeeVnd', 'declaredValueFeeVnd', 'totalVnd'].every(
      (k) => typeof v[k] === 'string' && /^\d{1,24}$/.test(v[k]),
    ) &&
    ['volumetricWeightGram', 'chargeableWeightGram'].every(
      (k) => typeof v[k] === 'string' && /^\d+\.\d{6}$/.test(v[k]),
    ) &&
    typeof v['roundedWeightGram'] === 'number' &&
    Number.isSafeInteger(v['roundedWeightGram']) &&
    v['roundedWeightGram'] > 0
  );
}
export function isParcelQuote(v: unknown): v is ParcelQuote {
  if (
    !record(v) ||
    !['packageId', 'warehouseId', 'sellerTariffId', 'sellerLineId'].every(
      (k) => typeof v[k] === 'string',
    ) ||
    !['INTRA_PROVINCE', 'INTRA_REGION', 'INTER_REGION'].includes(
      String(v['lane']),
    ) ||
    typeof v['sellerTariffVersion'] !== 'number' ||
    !record(v['measurements']) ||
    !calculation(v['seller']) ||
    typeof v['complete'] !== 'boolean' ||
    !Array.isArray(v['candidates'])
  )
    return false;
  return v['candidates'].every(
    (c) =>
      record(c) &&
      typeof c['carrierId'] === 'string' &&
      typeof c['serviceId'] === 'string' &&
      typeof c['purchaseVolumeCount'] === 'number' &&
      ((c['eligible'] === false &&
        typeof c['reason'] === 'string' &&
        c['purchase'] === null) ||
        (c['eligible'] === true &&
          c['reason'] === null &&
          calculation(c['purchase']) &&
          typeof c['rateCardId'] === 'string' &&
          typeof c['groupId'] === 'string' &&
          typeof c['version'] === 'number')),
  );
}
