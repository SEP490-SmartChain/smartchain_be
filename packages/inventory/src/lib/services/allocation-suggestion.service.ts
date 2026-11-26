import { Injectable } from '@nestjs/common';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { InventoryClock } from '../adapters/inventory-clock';
import {
  eligibleStock,
  replenishmentSettings,
  warehouseNotificationSetting,
} from './replenishment-stock';

import { computeAllocationSuggestion } from '../domain/allocation-calculator';
import type { AllocationSuggestionResult } from '../domain/allocation-suggestion.types';
import { asnError } from '../domain/asn.errors';
import { readSellerAsnWarehouseScope } from '../repositories/asn-warehouse-scope';
import { SalesVelocityService } from './sales-velocity.service';

export interface AllocationSuggestionInput {
  readonly tenantId: string;
  readonly productId: string;
  readonly totalQuantity: number;
  readonly declaredExpiryOn?: string | Date | null;
}

@Injectable()
export class AllocationSuggestionService {
  constructor(
    private readonly velocityService: SalesVelocityService,
    private readonly db: PrismaService,
    private readonly clock: InventoryClock,
  ) {}

  /**
   * Generates warehouse split suggestions according to BR-55:
   * - Proportional regional share based on preceding 30 days of sales.
   * - Cap each warehouse at what can be sold before the lot expires (shelf-life cap).
   * - Redistribute excess units to faster-selling regions/warehouses.
   * - If insufficient sales history, disclose configured regional baseline.
   */
  async getSuggestion(
    input: AllocationSuggestionInput,
    context: OrcaRlsContext,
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

    return this.db.withOrcaContext(context, async (tx) => {
      const scope = await readSellerAsnWarehouseScope(tx);
      const velocitySummary = await this.velocityService.computeInTransaction(
        tx,
        tenantId,
        productId,
        scope.mode === 'SELECTED' ? scope.warehouseIds : undefined,
      );
      const stock = await eligibleStock(
        tx,
        tenantId,
        productId,
        this.clock.now(),
      );
      const settings = await replenishmentSettings(tx, tenantId);
      const product = await tx.product.findFirstOrThrow({
        where: { id: productId, tenantId },
        select: { minOutboundDays: true },
      });
      return computeAllocationSuggestion({
        productId,
        sku: velocitySummary.sku,
        productName: velocitySummary.productName,
        totalQuantity,
        declaredExpiryOn: declaredExpiryOn ?? null,
        now: this.clock.now(),
        hasSufficientHistory: velocitySummary.hasSufficientHistory,
        regionalBaseline: this.velocityService.regionalBaseline(),
        warehouses: velocitySummary.warehouses.map((w) => ({
          ...w,
          availableStock: stock.get(w.warehouseId) ?? 0,
          transitDays:
            warehouseNotificationSetting(settings, w.warehouseId)
              ?.transitDays ?? 0,
          minOutboundDays: product.minOutboundDays,
        })),
      });
    });
  }
}
