import { Injectable } from '@nestjs/common';
import {
  ApplicationError,
  PurchaseCostPort,
  type PurchaseCostCard,
} from '@orca/shared';

import {
  calculateFreight,
  chargeableWeight,
  parsePolicy,
} from '../domain/freight';

/** A 1 cm cube: its volumetric weight is far below any real parcel, so actual weight decides. */
const NEGLIGIBLE_SIDE_CM = '1';

/** Prices a purchase card at a weight with the arithmetic shipment rating uses. */
@Injectable()
export class PurchaseCostService extends PurchaseCostPort {
  override priceAt(card: PurchaseCostCard, weightG: number): number | null {
    try {
      const policy = parsePolicy(card.policy);
      const parcel = {
        weightGram: weightG,
        lengthCm: NEGLIGIBLE_SIDE_CM,
        widthCm: NEGLIGIBLE_SIDE_CM,
        heightCm: NEGLIGIBLE_SIDE_CM,
      };
      const rounded = chargeableWeight(parcel, policy).roundedWeightGram;
      const band = card.bands.find(
        (row) =>
          rounded >= row.minWeightG &&
          (row.maxWeightG === null || rounded < row.maxWeightG),
      );
      if (!band) return null;
      return Number(
        calculateFreight(parcel, band, policy, 'OUTBOUND').totalVnd,
      );
    } catch (error) {
      if (error instanceof ApplicationError) return null;
      throw error;
    }
  }
}
