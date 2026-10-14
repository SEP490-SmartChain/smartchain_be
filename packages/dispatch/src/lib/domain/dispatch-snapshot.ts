import { dispatchFailure } from './dispatch-state';

export interface DispatchCandidate {
  readonly accountId: string;
  readonly carrierId: string;
  readonly carrierCode: string;
  readonly serviceId: string;
  readonly serviceCode: string;
  readonly purchaseVnd: string;
  readonly rateCardId: string;
  readonly rateCardVersion: number;
  readonly chargeableWeightG: number;
}
export interface DispatchSnapshot {
  readonly version: 1;
  readonly packingVersion: number;
  readonly contractId: string;
  readonly freightTariffId: string;
  readonly freightLineId: string;
  readonly sellerFeeVnd: string;
  readonly codVnd: string;
  readonly declaredValueVnd: string;
  readonly environment: 'SANDBOX' | 'PRODUCTION';
  readonly candidates: readonly DispatchCandidate[];
  readonly ruleId: string | null;
  readonly ruleVersion: number | null;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function money(v: unknown): boolean {
  return typeof v === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(v);
}
export function parseDispatchSnapshot(v: unknown): DispatchSnapshot {
  if (
    !isObject(v) ||
    v['version'] !== 1 ||
    !Number.isSafeInteger(v['packingVersion']) ||
    Number(v['packingVersion']) < 1 ||
    !['contractId', 'freightTariffId', 'freightLineId'].every(
      (k) => typeof v[k] === 'string' && UUID.test(v[k]),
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
      !['accountId', 'carrierId', 'serviceId', 'rateCardId'].every(
        (k) => typeof candidate[k] === 'string' && UUID.test(candidate[k]),
      ) ||
      typeof candidate['carrierCode'] !== 'string' ||
      !/^[A-Z_]{1,30}$/.test(candidate['carrierCode']) ||
      typeof candidate['serviceCode'] !== 'string' ||
      !candidate['serviceCode'] ||
      candidate['serviceCode'].length > 50 ||
      !money(candidate['purchaseVnd']) ||
      !Number.isSafeInteger(candidate['rateCardVersion']) ||
      Number(candidate['rateCardVersion']) < 1 ||
      !Number.isSafeInteger(candidate['chargeableWeightG']) ||
      Number(candidate['chargeableWeightG']) < 1
    )
      throw dispatchFailure('INVALID_DISPATCH_SNAPSHOT');
  }
  // Each field has been validated, including all nested candidates and money precision.
  return v as unknown as DispatchSnapshot;
}
