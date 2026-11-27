import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import {
  decideOrcaDatabaseAction,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';

import {
  readStoredAsnWarehouseSelection,
  type SelectedWarehouseView,
} from '../domain/asn-warehouse-selection';
import { commercialError } from '../domain/commercial.errors';
import { billingDate, billingPeriod } from '../domain/billing-calendar';
import {
  readPlanServiceLabels,
  type PlanServiceLabels,
} from '../domain/plan-included-services';
import { BillingClock } from './billing-clock';

interface Occupancy {
  readonly warehouses: bigint;
  readonly known_volume_m3: Prisma.Decimal;
  readonly unknown_volume_positions: bigint;
}

interface CommercialUsageView {
  readonly tenantId: string;
  readonly serviceStatus: string;
  readonly plan: {
    id: string;
    name: string;
    code: string;
    versionNo: number;
    monthlyFeeVnd: string;
    warehouseAllowance: number;
    salesOrderAllowance: number;
    storageAllowanceM3: string;
    includedServiceLabels: PlanServiceLabels[];
  } | null;
  readonly usage: {
    periodFrom: string;
    periodToExclusive: string;
    salesOrdersCreated: number;
    occupiedWarehouses: number;
    knownStockVolumeM3: string;
    storageUsageComplete: boolean;
  } | null;
  readonly changes: {
    id: string;
    planVersionId: string;
    status: string;
    effectiveOn: string;
    selectedWarehouseIds?: readonly string[] | null;
  }[];
  readonly selectedWarehouses?: SelectedWarehouseView[] | null;
}

@Injectable()
export class CommercialUsageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: BillingClock,
  ) {}

  async get(
    actor: AuthPrincipal,
    targetTenantId?: string,
  ): Promise<CommercialUsageView> {
    const tenantId = actor.tenantId ?? targetTenantId;
    if (!tenantId)
      throw commercialError(
        'SELLER_TARGET_REQUIRED',
        'Select an authorized seller resource.',
        'VALIDATION',
      );
    const canReadWarehouses = decideOrcaDatabaseAction(
      actor,
      'warehouse.read',
    ).allowed;
    return this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'contract.read', { tenantId }),
      async (tx) => {
        const tenant = await tx.tenant.findUnique({
          where: { id: tenantId },
          select: { currentContractId: true, serviceStatus: true },
        });
        if (!tenant)
          throw commercialError(
            'SELLER_NOT_FOUND',
            'Seller not found in this scope.',
            'NOT_FOUND',
          );
        const contract = tenant?.currentContractId
          ? await tx.sellerContract.findUnique({
              where: { id: tenant.currentContractId },
            })
          : null;
        if (!contract)
          return {
            tenantId,
            serviceStatus: tenant?.serviceStatus ?? 'PENDING_ACTIVATION',
            plan: null,
            usage: null,
            changes: [],
            ...(canReadWarehouses ? { selectedWarehouses: null } : {}),
          };
        const now = this.clock.now();
        const businessDate = new Date(`${billingDate(now)}T00:00:00Z`);
        const changes = await tx.sellerPlanChange.findMany({
          where: { tenantId, contractId: contract.id },
          orderBy: { createdAt: 'desc' },
          take: 20,
        });
        // History is bounded for display; the effective plan must not depend on that page.
        const applied = await tx.sellerPlanChange.findFirst({
          where: {
            tenantId,
            contractId: contract.id,
            status: 'APPLIED',
            effectiveOn: { lte: businessDate },
          },
          orderBy: [{ effectiveOn: 'desc' }, { createdAt: 'desc' }],
          select: { planVersionId: true, asnWarehouseSelection: true },
        });
        // Plan versions use tariff RLS; the quota rows below retain the seller-scoped contract read model.
        await PrismaService.applyOrcaContext(
          tx,
          orcaDatabaseContext(actor, 'tariff.read', { tenantId }),
        );
        const plan = await tx.servicePlanVersion.findUnique({
          where: { id: applied?.planVersionId ?? contract.planVersionId },
          include: { orcaPlan: { select: { name: true, code: true } } },
        });
        if (!plan)
          throw commercialError(
            'PLAN_NOT_FOUND',
            'The effective plan version is unavailable.',
            'NOT_FOUND',
          );
        const effectiveSelection = applied
          ? readStoredAsnWarehouseSelection(applied.asnWarehouseSelection)
          : readStoredAsnWarehouseSelection(contract.asnWarehouseSelection);
        let selectedWarehouses: SelectedWarehouseView[] | null | undefined =
          undefined;
        if (canReadWarehouses) {
          if (effectiveSelection === null) {
            selectedWarehouses = null;
          } else {
            await PrismaService.applyOrcaContext(
              tx,
              orcaDatabaseContext(actor, 'warehouse.read'),
            );
            const warehouses = await tx.warehouse.findMany({
              where: {
                id: { in: [...effectiveSelection.warehouseIds] },
                ownershipScope: 'PLATFORM',
              },
              select: {
                id: true,
                code: true,
                name: true,
                status: true,
                deletedAt: true,
              },
            });
            const warehouseMap = new Map(warehouses.map((w) => [w.id, w]));
            selectedWarehouses = effectiveSelection.warehouseIds.map((id) => {
              const found = warehouseMap.get(id);
              return {
                id,
                code: found?.code ?? id,
                name: found?.name ?? id,
                isActive: Boolean(
                  found &&
                    found.status === 'ACTIVE' &&
                    found.deletedAt === null,
                ),
              };
            });
          }
        }
        await PrismaService.applyOrcaContext(
          tx,
          orcaDatabaseContext(actor, 'contract.read', { tenantId }),
        );
        const { start: monthFrom, end: monthTo } = billingPeriod(
          billingDate(now).slice(0, 7),
        );
        const salesOrdersCreated = await tx.order.count({
          where: {
            tenantId,
            kind: 'SALES',
            createdAt: { gte: monthFrom, lt: monthTo },
          },
        });
        const rows = await tx.$queryRaw<
          Occupancy[]
        >`SELECT count(DISTINCT warehouse_id) AS warehouses,
        coalesce(sum(on_hand_qty*unit_volume_m3),0)::numeric AS known_volume_m3,
        count(*) FILTER (WHERE unit_volume_m3 IS NULL) AS unknown_volume_positions
        FROM inventory_stocks WHERE tenant_id=${tenantId}::uuid AND on_hand_qty>0`;
        const stock = rows[0];
        return {
          tenantId,
          serviceStatus: tenant?.serviceStatus,
          plan: {
            id: plan.id,
            name: plan.orcaPlan.name,
            code: plan.orcaPlan.code,
            versionNo: plan.versionNo,
            monthlyFeeVnd: plan.monthlyFeeVnd.toFixed(0),
            warehouseAllowance: plan.warehouseAllowance,
            salesOrderAllowance: plan.salesOrderAllowance,
            storageAllowanceM3: plan.storageAllowanceM3.toString(),
            includedServiceLabels: readPlanServiceLabels(plan.includedServices),
          },
          usage: {
            periodFrom: billingDate(monthFrom),
            periodToExclusive: billingDate(monthTo),
            salesOrdersCreated,
            occupiedWarehouses: Number(stock?.warehouses ?? 0),
            knownStockVolumeM3: stock?.known_volume_m3.toString() ?? '0',
            storageUsageComplete: stock?.unknown_volume_positions === 0n,
          },
          changes: changes.map((change) => ({
            id: change.id,
            planVersionId: change.planVersionId,
            status: change.status,
            effectiveOn: change.effectiveOn.toISOString().slice(0, 10),
            ...(canReadWarehouses
              ? {
                  selectedWarehouseIds:
                    readStoredAsnWarehouseSelection(
                      change.asnWarehouseSelection,
                    )?.warehouseIds ?? null,
                }
              : {}),
          })),
          ...(selectedWarehouses !== undefined ? { selectedWarehouses } : {}),
        };
      },
    );
  }
}
