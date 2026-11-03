import { Injectable } from '@nestjs/common';

import { PrismaService } from '@orca/db';
import { BillingClock } from './billing-clock';
import { planChangeEffectiveAt } from '../domain/commercial.rules';

@Injectable()
export class PlanChangeWorkerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: BillingClock,
  ) {}

  async applyDue(
    tenantId: string,
    contractId: string,
  ): Promise<'WAITING' | 'COMPLETED' | 'STOPPED'> {
    return this.prisma.withSystemJobContext(
      'commercial_plan_change',
      'contract.update',
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR UPDATE`;
        const change = await tx.sellerPlanChange.findFirst({
          where: { tenantId, contractId, status: 'SCHEDULED' },
          orderBy: { effectiveOn: 'asc' },
        });
        if (!change) return 'COMPLETED';
        const now = this.clock.now();
        if (planChangeEffectiveAt(change.effectiveOn) > now) return 'WAITING';
        const tenant = await tx.tenant.findUnique({
          where: { id: tenantId },
          select: { currentContractId: true },
        });
        const contract = await tx.sellerContract.findFirst({
          where: {
            id: contractId,
            tenantId,
            status: { in: ['ACCEPTED', 'CONFIRMED'] },
          },
        });
        const roleGrants = await tx.userRole.findMany({
          where: { tenantId, userId: change.requestedByUserId },
          select: { role: { select: { code: true, deletedAt: true } } },
        });
        const roles = roleGrants
          .filter((grant) => !grant.role.deletedAt)
          .map((grant) => grant.role.code);
        const owner = await tx.user.findFirst({
          where: {
            id: change.requestedByUserId,
            tenantId,
            status: 'ACTIVE',
            deletedAt: null,
            emailVerifiedAt: { not: null },
          },
          select: { id: true },
        });
        const plan = await tx.servicePlanVersion.findUnique({
          where: { id: change.planVersionId },
        });
        const occupancy = await tx.inventoryStock.groupBy({
          by: ['warehouseId'],
          where: { tenantId, onHandQty: { gt: 0 } },
        });
        if (
          !contract ||
          tenant?.currentContractId !== contractId ||
          !owner ||
          !roles.includes('SELLER_OWNER') ||
          roles.some(
            (role) => role !== 'SELLER_OWNER' && role !== 'SELLER_STAFF',
          ) ||
          !plan ||
          plan.effectiveFrom > now ||
          (plan.effectiveTo && plan.effectiveTo <= now) ||
          occupancy.length > plan.warehouseAllowance
        ) {
          await tx.sellerPlanChange.update({
            where: { id: change.id },
            data: { status: 'REJECTED' },
          });
          return 'STOPPED';
        }
        await tx.sellerPlanChange.update({
          where: { id: change.id },
          data: { status: 'APPLIED' },
        });
        // Frozen signed contract/old invoices remain unchanged. S14/S17 resolve the effective version through this record.
        return 'COMPLETED';
      },
      { tenantId, jobId: contractId },
    );
  }
}
