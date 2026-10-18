import { Injectable } from '@nestjs/common';
import type { OrcaRlsContext } from '@orca/db';

import { computeAllocationSuggestion } from '../domain/allocation-calculator';
import type { AllocationSuggestionResult } from '../domain/allocation-suggestion.types';
import { asnError } from '../domain/asn.errors';
import { SalesVelocityService } from './sales-velocity.service';

export interface AllocationSuggestionInput {
  readonly tenantId: string;
  readonly productId: string;
  readonly totalQuantity: number;
  readonly declaredExpiryOn?: string | Date | null;
}

@Injectable()
export class AllocationSuggestionService {
  constructor(private readonly velocityService: SalesVelocityService) {}

  /**
   * Generates warehouse split suggestions according to BR-55:
   * - Proportional regional share based on preceding 30 days of sales.
   * - Cap each warehouse at what can be sold before the lot expires (shelf-life cap).
   * - Redistribute excess units to faster-selling regions/warehouses.
   * - If insufficient sales history, disclose configured regional baseline.
   */
  async getSuggestion(
    input: AllocationSuggestionInput,
    context?: OrcaRlsContext,
  ): Promise<AllocationSuggestionResult> {
    const { tenantId, productId, totalQuantity, declaredExpiryOn } = input;

    if (!Number.isInteger(totalQuantity) || totalQuantity <= 0) {
      throw asnError(
        'INVALID_LINE',
        'Total quantity must be a positive integer.',
      );
    }

    if (totalQuantity > 1000000) {
      throw asnError(
        'INVALID_LINE',
        'Total quantity cannot exceed 1,000,000 units.',
      );
    }

    // Compute or fetch fresh velocity summary for the product
    const velocitySummary = await this.velocityService.computeProductVelocity(
      tenantId,
      productId,
      context,
    );

    const warehouseInputs = velocitySummary.warehouses.map((w) => ({
      warehouseId: w.warehouseId,
      warehouseCode: w.warehouseCode,
      warehouseName: w.warehouseName,
      region: w.region,
      total30DaySold: w.total30DaySold,
    }));

    return computeAllocationSuggestion({
      productId: velocitySummary.productId,
      sku: velocitySummary.sku,
      productName: velocitySummary.productName,
      totalQuantity,
      declaredExpiryOn: declaredExpiryOn ?? null,
      warehouses: warehouseInputs,
    });
  }
}
