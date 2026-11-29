import { ApplicationError } from '@orca/shared';
import type { DispatchCandidate } from './dispatch-snapshot';
import { dispatchFailure } from './dispatch-state';
import { computeParcelCod } from './parcel-cod-freeze';

export const AUTO_COD_REPRICE_REQUIRED = 'DISPATCH.AUTO_COD_REPRICE_REQUIRED';
export const AUTO_COD_CANDIDATE_REJECTED =
  'DISPATCH.AUTO_COD_CANDIDATE_REJECTED';
export const AUTO_COD_MAX_INTENTS = 10;
export const AUTO_COD_QUOTE_LIFETIME_MS = 120_000;
export const AUTO_COD_MAX_QUOTE_CHECKS = 6;

interface RankedQuotes {
  readonly candidates: readonly DispatchCandidate[];
  readonly ruleId: string | null;
  readonly ruleVersion: number | null;
}

export function canBookAutoCodParcel(
  candidate: DispatchCandidate,
  parcel: {
    weightG: number;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
  },
): boolean {
  const dimensions = [parcel.lengthCm, parcel.widthCm, parcel.heightCm];
  if (
    !Number.isSafeInteger(parcel.weightG) ||
    parcel.weightG < 1 ||
    parcel.weightG > 50_000 ||
    !dimensions.every(
      (value) => Number.isFinite(value) && value > 0 && value <= 200,
    )
  )
    return false;
  if (candidate.carrierCode === 'GHTK')
    return ['road', 'fly'].includes(candidate.serviceCode);
  return (
    candidate.carrierCode === 'GHN' &&
    dimensions.every(Number.isInteger) &&
    (candidate.serviceCode === '5' ||
      (candidate.serviceCode === '2' && parcel.weightG < 20_000))
  );
}

export function carrierOptionKey(candidate: {
  readonly carrierAccountId: string;
  readonly serviceId: string;
}): string {
  return `${candidate.carrierAccountId}:${candidate.serviceId}`;
}

/** Reevaluate the routed offers on the COD that the selected carrier would collect. */
export async function stableAutoCodQuote<P extends RankedQuotes>(
  goodsDueVnd: string,
  declaredValueVnd: string,
  excluded: ReadonlySet<string>,
  price: (codVnd: string) => Promise<P>,
  markupVnd = '0',
): Promise<{
  priced: P;
  candidate: DispatchCandidate;
  finalCodVnd: string;
  quotedAt: Date;
}> {
  const declared = BigInt(declaredValueVnd);
  const seen = new Set<string>();
  let inputCod = goodsDueVnd;
  let previous: string | null = null;
  for (let check = 0; check < AUTO_COD_MAX_QUOTE_CHECKS; check++) {
    const priced = await price(inputCod);
    let selected = false;
    for (const candidate of priced.candidates) {
      const candidateKey = carrierOptionKey({
        carrierAccountId: candidate.accountId,
        serviceId: candidate.serviceId,
      });
      if (excluded.has(candidateKey)) continue;
      let finalCodVnd: string;
      try {
        finalCodVnd = computeParcelCod(
          goodsDueVnd,
          (BigInt(candidate.purchaseVnd) + BigInt(markupVnd)).toString(),
        );
      } catch (error) {
        if (
          error instanceof ApplicationError &&
          error.code === 'DISPATCH.AUTO_COD_OUT_OF_RANGE'
        )
          continue;
        throw error;
      }
      // These are the same value ceilings applied by the provider booking adapter.
      if (
        candidate.carrierCode === 'GHTK' &&
        declared + BigInt(finalCodVnd) >= 20_000_000n
      )
        continue;
      if (candidate.carrierCode === 'GHN' && declared > 5_000_000n) continue;
      const outcome = JSON.stringify([
        candidateKey,
        candidate.serviceCode,
        candidate.purchaseVnd,
        priced.ruleId,
        priced.ruleVersion,
      ]);
      if (outcome === previous && finalCodVnd === inputCod)
        return { priced, candidate, finalCodVnd, quotedAt: new Date() };
      const transition = `${inputCod}:${outcome}`;
      if (seen.has(transition))
        throw dispatchFailure('AUTO_COD_QUOTE_UNSTABLE');
      seen.add(transition);
      previous = outcome;
      inputCod = finalCodVnd;
      selected = true;
      break;
    }
    if (!selected) throw dispatchFailure('AUTO_COD_NO_ELIGIBLE_QUOTE');
  }
  throw dispatchFailure('AUTO_COD_QUOTE_UNSTABLE');
}
