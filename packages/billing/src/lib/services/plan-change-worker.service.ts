import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { BillingClock } from './billing-clock';
import {
  isValidSelectionForPlan,
  readStoredAsnWarehouseSelection,
} from '../domain/asn-warehouse-selection';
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
          include: { orcaPlan: { select: { code: true } } },
        });
        const occupancy = await tx.inventoryStock.groupBy({
          by: ['warehouseId'],
          where: { tenantId, onHandQty: { gt: 0 } },
        });
        const priorSelectionChange =
          readStoredAsnWarehouseSelection(contract?.asnWarehouseSelection) !==
          null
            ? null
            : await tx.sellerPlanChange.findFirst({
                where: {
                  tenantId,
                  contractId,
                  status: 'APPLIED',
                  effectiveOn: { lte: change.effectiveOn },
                  asnWarehouseSelection: { not: Prisma.AnyNull },
                },
                select: { id: true, asnWarehouseSelection: true },
              });
        const hasExistingSelection =
          readStoredAsnWarehouseSelection(contract?.asnWarehouseSelection) !==
            null ||
          readStoredAsnWarehouseSelection(
            priorSelectionChange?.asnWarehouseSelection,
          ) !== null;
        const selection = readStoredAsnWarehouseSelection(
          change.asnWarehouseSelection,
        );
        const [warehouseCheck] = await tx.$queryRaw<
          { allSelectedActive: boolean; requiredWarehouseIds: string[] }[]
        >`SELECT "allSelectedActive", "requiredWarehouseIds" FROM public.orca_plan_change_worker_warehouse_check(${selection ? [...selection.warehouseIds] : []}::uuid[])`;
        const warehouseSelectionValid = Boolean(
          warehouseCheck &&
            warehouseCheck.requiredWarehouseIds.length <=
              (plan?.warehouseAllowance ?? 0) &&
            (change.asnWarehouseSelection != null
              ? selection !== null &&
                contract !== null &&
                contract.contractKind !== 'CUSTOM' &&
                plan !== null &&
                isValidSelectionForPlan(
                  selection,
                  plan.orcaPlan.code,
                  plan.warehouseAllowance,
                ) &&
                warehouseCheck.allSelectedActive &&
                warehouseCheck.requiredWarehouseIds.every((id) =>
                  selection.warehouseIds.includes(id),
                )
              : !hasExistingSelection),
        );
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
          occupancy.length > plan.warehouseAllowance ||
          !warehouseSelectionValid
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
