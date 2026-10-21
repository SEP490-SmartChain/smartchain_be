import { Injectable } from '@nestjs/common';
import {
  compareCarrierSettlement,
  normalizeCarrierRemittance,
  type CarrierRemittanceInput,
} from '../domain/carrier-remittance';

@Injectable()
export class ReconciliationService {
  /**
   * Normalize carrier evidence at the application boundary. Persistence and
   * money posting deliberately stay outside this pure calculation service.
   */
  normalizeRemittance(input: CarrierRemittanceInput) {
    return normalizeCarrierRemittance(input);
  }

  /** Compare frozen packed-order evidence without mutating financial state. */
  compareCarrierSettlement(input: {
    readonly remittance: CarrierRemittanceInput;
    readonly expectedCodVnd: string;
    readonly expectedPurchaseFreightVnd: string;
    readonly actualPurchaseFreightVnd: string;
    readonly freightToleranceVnd: string;
  }) {
    return compareCarrierSettlement(input);
  }
}
