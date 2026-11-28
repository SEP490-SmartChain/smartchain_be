import { dispatchFailure } from './dispatch-state';
import { computeParcelCod, type ParcelCodFreeze } from './parcel-cod-freeze';

export interface DispatchCandidate {
  readonly accountId: string;
  readonly carrierId: string;
  readonly carrierCode: string;
  readonly serviceId: string;
  readonly serviceCode: string;
  readonly serviceName?: string;
  readonly purchaseVnd: string;
  readonly rateCardId: string | null;
  readonly rateCardVersion: number | null;
  readonly chargeableWeightG: number;
}
interface DispatchSnapshotFields {
  readonly packingVersion: number;
  readonly contractId: string;
  readonly freightTariffId: string;
  readonly freightLineId: string | null;
  readonly sellerFeeVnd: string;
  readonly freightMarkupVnd?: string;
  readonly freightMarkupVersion?: number;
  readonly manualQuoteExpiresAt?: string;
  readonly codVnd: string;
  readonly declaredValueVnd: string;
  readonly environment: 'SANDBOX' | 'PRODUCTION';
  readonly candidates: readonly DispatchCandidate[];
  readonly ruleId: string | null;
  readonly ruleVersion: number | null;
}
export type DispatchSnapshot = DispatchSnapshotFields &
  (
    | { readonly version: 1 | 2; readonly autoCodFreeze?: never }
    | { readonly version: 3; readonly autoCodFreeze: ParcelCodFreeze }
  );

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function money(v: unknown): v is string {
  return typeof v === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(v);
}
export function parseDispatchSnapshot(v: unknown): DispatchSnapshot {
  if (
    !isObject(v) ||
    (v['version'] !== 1 && v['version'] !== 2 && v['version'] !== 3) ||
    !Number.isSafeInteger(v['packingVersion']) ||
    Number(v['packingVersion']) < 1 ||
    !['contractId', 'freightTariffId'].every(
      (k) => typeof v[k] === 'string' && UUID.test(v[k]),
    ) ||
    !(
      (v['freightLineId'] === null && v['version'] !== 1) ||
      (typeof v['freightLineId'] === 'string' && UUID.test(v['freightLineId']))
    ) ||
    !money(v['sellerFeeVnd']) ||
    !money(v['codVnd']) ||
    !money(v['declaredValueVnd']) ||
    !['SANDBOX', 'PRODUCTION'].includes(String(v['environment'])) ||
    !(
      v['ruleId'] === null ||
      (typeof v['ruleId'] === 'string' && UUID.test(v['ruleId']))
    ) ||
    !(
      v['ruleVersion'] === null ||
      (Number.isSafeInteger(v['ruleVersion']) && Number(v['ruleVersion']) > 0)
    ) ||
    !Array.isArray(v['candidates']) ||
    !v['candidates'].length ||
    v['candidates'].length > 20
  )
    throw dispatchFailure('INVALID_DISPATCH_SNAPSHOT');
  for (const candidate of v['candidates']) {
    if (
      !isObject(candidate) ||
      !['accountId', 'carrierId', 'serviceId'].every(
        (k) => typeof candidate[k] === 'string' && UUID.test(candidate[k]),
      ) ||
      !(
        (candidate['rateCardId'] === null && v['version'] !== 1) ||
        (typeof candidate['rateCardId'] === 'string' &&
          UUID.test(candidate['rateCardId']))
      ) ||
      typeof candidate['carrierCode'] !== 'string' ||
      !/^[A-Z_]{1,30}$/.test(candidate['carrierCode']) ||
      typeof candidate['serviceCode'] !== 'string' ||
      !candidate['serviceCode'] ||
      candidate['serviceCode'].length > 50 ||
      !money(candidate['purchaseVnd']) ||
      !(
        (candidate['rateCardVersion'] === null && v['version'] !== 1) ||
        (Number.isSafeInteger(candidate['rateCardVersion']) &&
          Number(candidate['rateCardVersion']) >= 1)
      ) ||
      !Number.isSafeInteger(candidate['chargeableWeightG']) ||
      Number(candidate['chargeableWeightG']) < 1
    )
      throw dispatchFailure('INVALID_DISPATCH_SNAPSHOT');
  }
  if (v['version'] === 3) {
    const freeze = v['autoCodFreeze'];
    const candidate: unknown = v['candidates'][0];
    if (
      !isObject(freeze) ||
      !isObject(candidate) ||
      v['candidates'].length !== 1 ||
      typeof freeze['goodsDueVnd'] !== 'string' ||
      typeof freeze['quotedFeeVnd'] !== 'string' ||
      freeze['finalCodVnd'] !== v['codVnd'] ||
      freeze['quotedFeeVnd'] !== v['sellerFeeVnd'] ||
      !money(candidate['purchaseVnd']) ||
      (
        BigInt(candidate['purchaseVnd']) +
        BigInt(
          money(v['freightMarkupVnd']) ? String(v['freightMarkupVnd']) : '0',
        )
      ).toString() !== freeze['quotedFeeVnd'] ||
      freeze['packingVersion'] !== v['packingVersion'] ||
      !Number.isSafeInteger(freeze['orderVersion']) ||
      Number(freeze['orderVersion']) < 1 ||
      freeze['carrierAccountId'] !== candidate['accountId'] ||
      freeze['carrierId'] !== candidate['carrierId'] ||
      freeze['serviceId'] !== candidate['serviceId'] ||
      typeof freeze['quotedAt'] !== 'string' ||
      typeof freeze['expiresAt'] !== 'string' ||
      !Number.isFinite(Date.parse(freeze['quotedAt'])) ||
      !Number.isFinite(Date.parse(freeze['expiresAt'])) ||
      Date.parse(freeze['expiresAt']) <= Date.parse(freeze['quotedAt']) ||
      computeParcelCod(freeze['goodsDueVnd'], freeze['quotedFeeVnd']) !==
        freeze['finalCodVnd']
    )
      throw dispatchFailure('INVALID_DISPATCH_SNAPSHOT');
  }
  if (
    v['manualQuoteExpiresAt'] !== undefined &&
    (typeof v['manualQuoteExpiresAt'] !== 'string' ||
      !Number.isFinite(Date.parse(v['manualQuoteExpiresAt'])) ||
      v['candidates'].length !== 1)
  )
    throw dispatchFailure('INVALID_DISPATCH_SNAPSHOT');
  if (
    (v['freightMarkupVnd'] !== undefined ||
      v['freightMarkupVersion'] !== undefined) &&
    (!money(v['freightMarkupVnd']) ||
      !Number.isSafeInteger(v['freightMarkupVersion']) ||
      Number(v['freightMarkupVersion']) < 1 ||
      !isObject(v['candidates'][0]) ||
      !v['candidates'].some(
        (candidate: DispatchCandidate) =>
          (
            BigInt(candidate.purchaseVnd) +
            BigInt(String(v['freightMarkupVnd']))
          ).toString() === v['sellerFeeVnd'],
      ))
  )
    throw dispatchFailure('INVALID_DISPATCH_SNAPSHOT');
  // Each field has been validated, including all nested candidates and money precision.
  return v as unknown as DispatchSnapshot;
}
