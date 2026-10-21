import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AllocationCostPort, ApplicationError } from '@orca/shared';
import {
  calculateFreight,
  chargeableWeight,
  parsePolicy,
} from '../domain/freight';

@Injectable()
export class AllocationCostService extends AllocationCostPort {
  override async estimate(
    tx: Prisma.TransactionClient,
    input: {
      tenantId: string;
      warehouseId: string;
      lane: string;
      weightG: number;
      volumeCm3: string;
      declaredValueVnd: string;
    },
  ) {
    const rows = await tx.$queryRaw<
      {
        id: string;
        tariffId: string;
        minWeightG: number;
        maxWeightG: number | null;
        basePrice: string;
        stepPrice: string;
        stepWeightG: number;
        policy: Prisma.JsonValue;
      }[]
    >`SELECT * FROM public.orca_allocation_sell_rates(${input.tenantId}::uuid,${input.warehouseId}::uuid,${input.lane})`;
    const quotes = [];
    for (const row of rows) {
      try {
        const policy = parsePolicy(row.policy),
          raw = row.policy as Record<string, Prisma.JsonValue>;
        const includedWeightG = raw['includedWeightG'];
        if (typeof includedWeightG !== 'number') continue;
        // Cube with equal volume is an advisory SKU-volume estimate, never a packed parcel quote.
        const side = new Prisma.Decimal(input.volumeCm3)
          .cbrt()
          .toDecimalPlaces(2, Prisma.Decimal.ROUND_UP)
          .toFixed(2);
        const measures = {
          weightGram: input.weightG,
          lengthCm: side,
          widthCm: side,
          heightCm: side,
        };
        const weight = chargeableWeight(measures, policy).roundedWeightGram;
        if (
          weight < row.minWeightG ||
          (row.maxWeightG !== null && weight >= row.maxWeightG)
        )
          continue;
        const quote = calculateFreight(
          measures,
          {
            minWeightG: row.minWeightG,
            maxWeightG: row.maxWeightG,
            includedWeightG,
            stepWeightG: row.stepWeightG,
            basePriceVnd: row.basePrice,
            stepPriceVnd: row.stepPrice,
          },
          policy,
          'OUTBOUND',
          input.declaredValueVnd,
        );
        quotes.push({
          sellVnd: quote.totalVnd,
          tariffVersionId: row.tariffId,
          lineId: row.id,
        });
      } catch (error) {
        if (!(error instanceof ApplicationError)) throw error;
      }
    }
    return quotes.length === 1 ? (quotes[0] ?? null) : null;
  }
}
