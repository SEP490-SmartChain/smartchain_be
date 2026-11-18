import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  Prisma,
  RateCollectionSource,
  RateCollectionStatus,
  RateProposalStatus,
  RateChangeAlertStatus,
} from '@prisma/client';
import { PrismaService, type OrcaPlatformRlsContext } from '@orca/db';
import { ApplicationError, PurchaseCostPort } from '@orca/shared';

import {
  optimizeRateScenarios,
  type ProposedCarrierRule,
} from '../domain/rate-optimizer';
import { buildQuoteRows } from '../domain/rate-quote-view';
import { suggestPurchaseBands } from '../domain/purchase-card-suggestion';
import {
  buildOptimizationScenarios,
  deterministicRuleId,
  expectedSavingPct,
  isComparable,
  planEtaHandling,
  proposedRuleName,
} from '../domain/rate-proposal';
import {
  priceRoutes,
  type RoutePricingResult,
} from '../domain/rate-card-pricing';

const MAX_OBSERVATIONS = 5000;
const MAX_LIST = 100;
const OBJECTIVES = ['CHEAPEST', 'FASTEST', 'BALANCED'] as const;
export type RateProposalObjective = (typeof OBJECTIVES)[number];

function failure(
  category: 'VALIDATION' | 'CONFLICT' | 'NOT_FOUND',
  code: string,
  message: string,
) {
  return new ApplicationError({
    category,
    code: `RATE_PROPOSAL.${code}`,
    message,
  });
}

function isJsonObject(value: Prisma.JsonValue): value is Prisma.JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function proposalServiceIds(value: Prisma.JsonValue | null): string[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  for (const rule of value) {
    if (!isJsonObject(rule)) continue;
    const action = rule['action'];
    if (action === undefined || !isJsonObject(action)) continue;
    const selectedId = action['carrierServiceId'];
    if (typeof selectedId === 'string') ids.add(selectedId);
    const fallbackIds = action['fallbackServiceIds'];
    if (Array.isArray(fallbackIds))
      for (const id of fallbackIds) if (typeof id === 'string') ids.add(id);
  }
  return [...ids];
}

@Injectable()
export class RateProposalService {
  constructor(
    private readonly db: PrismaService,
    private readonly purchaseCost: PurchaseCostPort,
  ) {}

  alerts(context: OrcaPlatformRlsContext, limit = 50) {
    return this.db.withOrcaContext(
      { ...context, action: 'carrier_purchase.read' },
      async (tx) => {
        const rows = await tx.rateChangeAlert.findMany({
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          take: Math.min(Math.max(limit, 1), MAX_LIST),
        });
        const [carriers, services] = await Promise.all([
          tx.carrier.findMany({
            where: {
              id: { in: [...new Set(rows.map((row) => row.carrierId))] },
            },
            select: { id: true, code: true, name: true },
          }),
          tx.carrierService.findMany({
            where: {
              id: { in: [...new Set(rows.map((row) => row.serviceId))] },
            },
            select: { id: true, code: true, name: true },
          }),
        ]);
        const carrierById = new Map(carriers.map((row) => [row.id, row]));
        const serviceById = new Map(services.map((row) => [row.id, row]));
        return rows.map((row) => ({
          id: row.id,
          collectionJobId: row.collectionJobId,
          previousJobId: row.previousJobId,
          scenarioId: row.scenarioId,
          carrier: carrierById.get(row.carrierId) ?? null,
          service: serviceById.get(row.serviceId) ?? null,
          oldPriceVnd: Number(row.oldPriceVnd),
          newPriceVnd: Number(row.newPriceVnd),
          deltaPct: Number(row.deltaPct),
          thresholdPct: Number(row.thresholdPct),
          status: row.status,
          proposalId: row.proposalId,
          isSample: row.isSample,
          createdAt: row.createdAt,
        }));
      },
    );
  }

  list(context: OrcaPlatformRlsContext, limit = 30) {
    return this.db.withOrcaContext(
      { ...context, action: 'carrier_purchase.read' },
      async (tx) => {
        const rows = await tx.rateRuleProposal.findMany({
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          take: Math.min(Math.max(limit, 1), MAX_LIST),
          select: {
            id: true,
            objective: true,
            status: true,
            scenarioCount: true,
            expectedSavingPct: true,
            summary: true,
            isSample: true,
            createdAt: true,
            decidedAt: true,
            decisionNote: true,
            proposedRules: true,
          },
        });
        const current = rows.filter(
          (row) =>
            Array.isArray(row.proposedRules) &&
            (row.proposedRules as { coverage?: unknown }[]).every(
              (rule) => rule.coverage,
            ),
        );
        return current.map(({ proposedRules: _rules, ...row }) => ({
          ...row,
          expectedSavingPct:
            row.expectedSavingPct === null
              ? null
              : Number(row.expectedSavingPct),
        }));
      },
    );
  }

  async get(context: OrcaPlatformRlsContext, id: string) {
    const row = await this.db.withOrcaContext(
      { ...context, action: 'carrier_purchase.read' },
      (tx) => tx.rateRuleProposal.findUnique({ where: { id } }),
    );
    if (!row)
      throw failure('NOT_FOUND', 'NOT_FOUND', 'The proposal does not exist.');
    const serviceIds = proposalServiceIds(row.proposedRules);
    const services = serviceIds.length
      ? await this.db.withOrcaContext(
          { ...context, action: 'carrier.read' },
          (tx) =>
            tx.carrierService.findMany({
              where: { id: { in: serviceIds } },
              select: {
                id: true,
                name: true,
                carrier: { select: { name: true } },
              },
            }),
        )
      : [];
    return {
      ...row,
      serviceIdentities: Object.fromEntries(
        services.map((service) => [
          service.id,
          { carrierName: service.carrier.name, serviceName: service.name },
        ]),
      ),
      expectedSavingPct:
        row.expectedSavingPct === null ? null : Number(row.expectedSavingPct),
    };
  }

  /** The newest quote of every connected carrier per sample route, with the move since the update before. */
  latestQuotes(context: OrcaPlatformRlsContext) {
    return this.db.withOrcaContext(
      { ...context, action: 'carrier_purchase.read' },
      async (tx) => {
        const jobs = await tx.rateCollectionJob.findMany({
          where: {
            source: RateCollectionSource.SANDBOX_API,
            carrierAccountId: { not: null },
            status: {
              in: [
                RateCollectionStatus.SUCCEEDED,
                RateCollectionStatus.PARTIAL,
              ],
            },
            quoteObservations: { some: { quotedPriceVnd: { not: null } } },
          },
          orderBy: { startedAt: 'desc' },
          take: 200,
          select: {
            id: true,
            carrierAccountId: true,
            startedAt: true,
            isSample: true,
          },
        });
        const perAccount = new Map<string, typeof jobs>();
        for (const job of jobs) {
          const list = perAccount.get(job.carrierAccountId!) ?? [];
          if (list.length < 2)
            perAccount.set(job.carrierAccountId!, [...list, job]);
        }
        const latestJobs = [...perAccount.values()].map((list) => list[0]!);
        const previousJobIds = [...perAccount.values()].flatMap((list) =>
          list[1] ? [list[1].id] : [],
        );
        if (!latestJobs.length)
          return {
            columns: [],
            warehouses: [],
            rows: [],
            generatedAt: new Date().toISOString(),
          };

        const observations = await tx.rateQuoteObservation.findMany({
          where: {
            collectionJobId: {
              in: [...latestJobs.map((job) => job.id), ...previousJobIds],
            },
            errorCode: null,
          },
          take: MAX_OBSERVATIONS * 2,
          select: {
            collectionJobId: true,
            scenarioId: true,
            serviceId: true,
            quotedPriceVnd: true,
            deliveryDays: true,
            isDeliverable: true,
          },
        });
        const latestIds = new Set(latestJobs.map((job) => job.id));
        const price = (value: Prisma.Decimal | null) =>
          value === null ? null : Number(value);
        const latest = observations
          .filter((row) => latestIds.has(row.collectionJobId))
          .map((row) => ({
            scenarioId: row.scenarioId,
            serviceId: row.serviceId,
            priceVnd: price(row.quotedPriceVnd),
            deliveryDays:
              row.deliveryDays === null ? null : Number(row.deliveryDays),
            deliverable: row.isDeliverable,
          }));
        const previous = new Map<string, number>();
        for (const row of observations) {
          const value = price(row.quotedPriceVnd);
          if (!latestIds.has(row.collectionJobId) && value !== null)
            previous.set(row.scenarioId, value);
        }
        const scenarios = await tx.rateCollectionScenario.findMany({
          where: {
            id: { in: [...new Set(observations.map((row) => row.scenarioId))] },
            // Rules and the comparison work per province; commune (xã) samples price a surcharge.
            receiverArea: 'WARD',
          },
          select: {
            id: true,
            originWarehouseId: true,
            destinationDivisionCode: true,
            weightG: true,
            isCod: true,
          },
        });
        const wards = await tx.adminDivision.findMany({
          where: {
            code: {
              in: [
                ...new Set(scenarios.map((row) => row.destinationDivisionCode)),
              ],
            },
          },
          select: {
            code: true,
            parentCode: true,
            parent: { select: { name: true } },
          },
        });
        const cardPrice = await this.cardPriceByScenario(
          tx,
          context,
          scenarios,
          wards,
        );
        const provinceNameByWard = new Map(
          wards.flatMap((row) =>
            row.parent ? [[row.code, row.parent.name] as const] : [],
          ),
        );
        const newest = new Date(
          Math.max(...latestJobs.map((job) => job.startedAt.getTime())),
        );
        const services = await tx.carrierService.findMany({
          where: {
            id: { in: [...new Set(latest.map((row) => row.serviceId))] },
          },
          select: {
            id: true,
            name: true,
            carrierId: true,
            carrier: { select: { name: true } },
          },
        });
        const serviceById = new Map(services.map((row) => [row.id, row]));
        const origin = await this.originContext(tx, context, scenarios);
        const scenarioById = new Map(scenarios.map((row) => [row.id, row]));
        const destinationProvince = new Map(
          wards.flatMap((row) =>
            row.parentCode ? [[row.code, row.parentCode] as const] : [],
          ),
        );
        const zoneFor = (scenarioId: string, serviceId: string) => {
          const scenario = scenarioById.get(scenarioId);
          const carrierId = serviceById.get(serviceId)?.carrierId;
          const from = scenario?.originWarehouseId
            ? origin.warehouses.get(scenario.originWarehouseId)?.provinceCode
            : undefined;
          const to = scenario
            ? destinationProvince.get(scenario.destinationDivisionCode)
            : undefined;
          return origin.zones.get(`${carrierId}|${from}|${to}`) ?? null;
        };
        const columns = [...new Set(latest.map((row) => row.serviceId))]
          .map((serviceId) => {
            const service = serviceById.get(serviceId);
            const job = latestJobs.find((candidate) =>
              observations.some(
                (row) =>
                  row.collectionJobId === candidate.id &&
                  row.serviceId === serviceId,
              ),
            );
            return {
              serviceId,
              carrierName: service?.carrier.name ?? '',
              serviceName: service?.name ?? serviceId,
              updatedAt: job?.startedAt.toISOString() ?? null,
              isSample: job?.isSample ?? true,
              isComparable: job ? isComparable(job.startedAt, newest) : false,
            };
          })
          .sort(
            (a, b) =>
              a.carrierName.localeCompare(b.carrierName) ||
              a.serviceName.localeCompare(b.serviceName),
          );
        return {
          columns,
          warehouses: [...origin.warehouses.values()],
          rows: buildQuoteRows(
            latest.map((row) => ({
              ...row,
              cardPriceVnd:
                cardPrice.get(`${row.scenarioId}|${row.serviceId}`) ?? null,
              zone: zoneFor(row.scenarioId, row.serviceId),
            })),
            previous,
            scenarios,
            provinceNameByWard,
          ),
          generatedAt: new Date().toISOString(),
        };
      },
    );
  }

  /**
   * Purchase card bands for one service and zone, built from the newest API prices the carrier
   * returned for ORCA's account on sample routes of that zone. Only a suggestion: the caller saves
   * it as a draft card that an admin reviews and publishes.
   */
  purchaseCardSuggestion(
    context: OrcaPlatformRlsContext,
    serviceId: string,
    zone: string,
  ) {
    return this.db.withOrcaContext(
      { ...context, action: 'carrier_purchase.read' },
      async (tx) => {
        const job = await tx.rateCollectionJob.findFirst({
          where: {
            source: RateCollectionSource.SANDBOX_API,
            carrierAccountId: { not: null },
            status: {
              in: [
                RateCollectionStatus.SUCCEEDED,
                RateCollectionStatus.PARTIAL,
              ],
            },
            quoteObservations: {
              some: { serviceId, quotedPriceVnd: { not: null } },
            },
          },
          orderBy: { startedAt: 'desc' },
          select: { id: true, startedAt: true, isSample: true },
        });
        if (!job)
          throw failure(
            'NOT_FOUND',
            'NO_API_QUOTES',
            'Hãng chưa trả giá API cho dịch vụ này. Hãy cập nhật giá từ hãng trước.',
          );
        const observations = await tx.rateQuoteObservation.findMany({
          where: {
            collectionJobId: job.id,
            serviceId,
            errorCode: null,
            isDeliverable: true,
            quotedPriceVnd: { not: null },
          },
          take: MAX_OBSERVATIONS,
          select: { scenarioId: true, quotedPriceVnd: true },
        });
        const scenarios = await tx.rateCollectionScenario.findMany({
          where: {
            id: { in: [...new Set(observations.map((row) => row.scenarioId))] },
            // Rules and the comparison work per province; commune (xã) samples price a surcharge.
            receiverArea: 'WARD',
          },
          select: {
            id: true,
            originWarehouseId: true,
            destinationDivisionCode: true,
            weightG: true,
            isCod: true,
            receiverArea: true,
          },
        });
        const wards = await tx.adminDivision.findMany({
          where: {
            code: {
              in: [
                ...new Set(scenarios.map((row) => row.destinationDivisionCode)),
              ],
            },
          },
          select: { code: true, parentCode: true },
        });
        await PrismaService.applyOrcaContext(tx, {
          ...context,
          action: 'carrier.read',
        });
        const service = await tx.carrierService.findFirst({
          where: { id: serviceId, deletedAt: null },
          select: { carrierId: true },
        });
        if (!service)
          throw failure('NOT_FOUND', 'SERVICE_NOT_FOUND', 'Unknown service.');
        const zones = await tx.carrierZone.findMany({
          where: { carrierId: service.carrierId, zone },
          select: { fromProvince: true, toProvince: true },
          take: 10_000,
        });
        await PrismaService.applyOrcaContext(tx, {
          ...context,
          action: 'warehouse.read',
        });
        const warehouses = await tx.warehouse.findMany({
          where: {
            id: {
              in: [
                ...new Set(
                  scenarios.flatMap((row) =>
                    row.originWarehouseId ? [row.originWarehouseId] : [],
                  ),
                ),
              ],
            },
          },
          select: { id: true, provinceCode: true },
        });
        await PrismaService.applyOrcaContext(tx, {
          ...context,
          action: 'carrier_purchase.read',
        });
        const lanes = new Set(
          zones.map((row) => `${row.fromProvince}|${row.toProvince}`),
        );
        const originProvince = new Map(
          warehouses.map((row) => [row.id, row.provinceCode]),
        );
        const destinationProvince = new Map(
          wards.map((row) => [row.code, row.parentCode]),
        );
        // Communes (xã) carry a carrier surcharge; the zone card prices urban wards.
        const inZone = scenarios.filter(
          (row) =>
            row.receiverArea === 'WARD' &&
            lanes.has(
              `${row.originWarehouseId ? originProvince.get(row.originWarehouseId) : ''}|${destinationProvince.get(row.destinationDivisionCode)}`,
            ),
        );
        // COD quotes may include the collection fee; use them only when no plain quote exists.
        const plain = inZone.filter((row) => !row.isCod);
        const used = new Map(
          (plain.length ? plain : inZone).map((row) => [row.id, row]),
        );
        const points = observations.flatMap((row) => {
          const scenario = used.get(row.scenarioId);
          return scenario && row.quotedPriceVnd !== null
            ? [
                {
                  weightG: scenario.weightG,
                  priceVnd: Number(row.quotedPriceVnd),
                },
              ]
            : [];
        });
        const bands = suggestPurchaseBands(points);
        if (!bands.length)
          throw failure(
            'NOT_FOUND',
            'NO_API_QUOTES_FOR_ZONE',
            'Chưa có giá API của hãng cho tuyến mẫu nào thuộc vùng này.',
          );
        return {
          serviceId,
          zone,
          bands,
          routeCount: new Set(
            [...used.values()].map(
              (row) =>
                `${row.originWarehouseId}|${destinationProvince.get(row.destinationDivisionCode)}`,
            ),
          ).size,
          observedAt: job.startedAt.toISOString(),
          isSample: job.isSample,
        };
      },
    );
  }

  /** Optimises the newest sandbox quotes of every connected carrier account and stores a pending proposal. */
  async generate(
    context: OrcaPlatformRlsContext,
    objective: RateProposalObjective,
    maxDeliveryDays: number | null = null,
  ) {
    if (!OBJECTIVES.includes(objective))
      throw failure(
        'VALIDATION',
        'INVALID_OBJECTIVE',
        'Choose CHEAPEST, FASTEST or BALANCED.',
      );
    if (!context.platformUserId)
      throw failure(
        'VALIDATION',
        'PLATFORM_ACTOR_REQUIRED',
        'A platform actor is required.',
      );
    const actorId = context.platformUserId;

    const input = await this.db.withOrcaContext(
      { ...context, action: 'carrier_purchase.read' },
      async (tx) => {
        const jobs = await tx.rateCollectionJob.findMany({
          where: {
            source: RateCollectionSource.SANDBOX_API,
            carrierAccountId: { not: null },
            status: {
              in: [
                RateCollectionStatus.SUCCEEDED,
                RateCollectionStatus.PARTIAL,
              ],
            },
            quoteObservations: { some: { quotedPriceVnd: { not: null } } },
          },
          orderBy: { startedAt: 'desc' },
          take: 50,
          select: {
            id: true,
            carrierId: true,
            carrierAccountId: true,
            startedAt: true,
            isSample: true,
          },
        });
        const latest = new Map<string, (typeof jobs)[number]>();
        for (const job of jobs)
          if (job.carrierAccountId && !latest.has(job.carrierAccountId))
            latest.set(job.carrierAccountId, job);
        const newest = jobs[0]?.startedAt;
        const picked = [...latest.values()].filter(
          (job) => newest && isComparable(job.startedAt, newest),
        );
        if (new Set(picked.map((job) => job.carrierId)).size < 2) return null;
        const observations = await tx.rateQuoteObservation.findMany({
          where: {
            collectionJobId: { in: picked.map((job) => job.id) },
            errorCode: null,
          },
          take: MAX_OBSERVATIONS,
          select: {
            scenarioId: true,
            serviceId: true,
            quotedPriceVnd: true,
            deliveryDays: true,
            isDeliverable: true,
          },
        });
        const scenarios = await tx.rateCollectionScenario.findMany({
          where: {
            id: { in: [...new Set(observations.map((row) => row.scenarioId))] },
            // Rules and the comparison work per province; commune (xã) samples price a surcharge.
            receiverArea: 'WARD',
          },
          select: {
            id: true,
            originWarehouseId: true,
            destinationDivisionCode: true,
            weightG: true,
            isCod: true,
          },
        });
        const wards = await tx.adminDivision.findMany({
          where: {
            code: {
              in: [
                ...new Set(scenarios.map((row) => row.destinationDivisionCode)),
              ],
            },
          },
          select: {
            code: true,
            parentCode: true,
            parent: { select: { name: true } },
          },
        });
        const openAlerts = await tx.rateChangeAlert.findMany({
          where: { status: RateChangeAlertStatus.OPEN },
          select: { id: true },
          take: 1000,
        });
        const { pricing, services } = await this.priceSampleRoutes(
          tx,
          context,
          scenarios,
          observations,
          wards,
        );
        const origin = await this.originContext(tx, context, scenarios);
        return {
          picked,
          scenarios,
          services,
          warehouses: origin.warehouses,
          pricing,
          wards,
          openAlertIds: openAlerts.map((row) => row.id),
        };
      },
    );
    if (!input)
      throw failure(
        'VALIDATION',
        'NOT_ENOUGH_CARRIERS',
        'Cần giá mới từ ít nhất hai hãng để so sánh.',
      );

    const serviceName = new Map(
      input.services.map((row) => [row.id, row.name]),
    );
    const provinceByWard = new Map(
      input.wards.flatMap((row) =>
        row.parentCode ? [[row.code, row.parentCode] as const] : [],
      ),
    );
    const { pricing } = input;
    const rows = pricing.rows;
    if (new Set(rows.map((row) => row.serviceId)).size < 2)
      throw failure(
        'VALIDATION',
        'NOT_ENOUGH_CARRIERS',
        'Cần giá mới từ ít nhất hai hãng để so sánh.',
      );
    const scenarios = buildOptimizationScenarios(rows, provinceByWard);
    if (!scenarios.length)
      throw failure(
        'VALIDATION',
        'NO_COMPARABLE_ROUTES',
        'No sample route has usable quotes.',
      );
    if (scenarios.length > 500)
      throw failure(
        'VALIDATION',
        'TOO_MANY_ROUTES',
        'At most 500 sample routes can be optimised at once.',
      );

    // Carriers that do not publish an ETA (GHTK) cannot be checked against a day limit or ranked on time.
    const eta = planEtaHandling(objective, maxDeliveryDays, rows);
    if (eta.kind === 'REJECT')
      throw failure(
        'VALIDATION',
        'ETA_UNAVAILABLE',
        'No carrier returned an estimated delivery time, so a day limit cannot be applied.',
      );
    const notes = [
      'Chi phí lấy từ giá API hãng trả cho tài khoản ORCA (giá ORCA thực trả).',
      ...eta.notes,
    ];
    if (pricing.servicesFromCard.length)
      notes.push(
        `${pricing.servicesFromCard.join(', ')} không có giá API nên dùng bảng cước giá mua đang hiệu lực.`,
      );
    if (pricing.servicesWithZoneEta.length)
      notes.push(
        `${pricing.servicesWithZoneEta.join(', ')} không trả thời gian giao từ API nên dùng thời gian giao cấu hình theo vùng.`,
      );
    if (pricing.servicesWithoutPrice.length)
      notes.push(
        `${pricing.servicesWithoutPrice.join(', ')} không có giá API và chưa có bảng cước giá mua cho một số tuyến nên không được xét ở các tuyến đó.`,
      );
    const weights = eta.costOnly
      ? { cost: 1, time: 0, capacity: 0 }
      : undefined;
    const result = optimizeRateScenarios({
      objective,
      ...(weights ? { weights } : {}),
      ...(eta.applyMaxDeliveryDays ? { maxDeliveryDays } : {}),
      scenarios,
    });
    const provinceName = new Map(
      input.wards.flatMap((row) =>
        row.parentCode && row.parent
          ? [
              [
                row.parentCode,
                row.parent.name.replace(/^(Thành phố|Tỉnh)\s+/u, ''),
              ] as const,
            ]
          : [],
      ),
    );
    // With several origin warehouses the same destination gets one rule per warehouse.
    const warehousePrefix = (warehouseId: string | null) => {
      const name = warehouseId
        ? input.warehouses.get(warehouseId)?.name
        : undefined;
      return input.warehouses.size > 1 && name ? `${name}: ` : '';
    };
    const rules = result.rules.map((rule) => ({
      ...rule,
      name: (
        warehousePrefix(rule.warehouseId) +
        proposedRuleName(
          rule.coverage.provinceCodes.map(
            (code) => provinceName.get(code) ?? code,
          ),
          rule.coverage.weightMinExclusiveG,
          rule.coverage.weightMaxG,
          serviceName.get(rule.action.carrierServiceId) ?? '',
        )
      ).slice(0, 150),
    }));
    const saving = expectedSavingPct(scenarios, result.decisions);
    const carriersCompared = new Set(rows.map((row) => row.serviceId)).size;

    const proposalId = await this.db.withOrcaContext(
      { ...context, action: 'carrier_purchase.create' },
      async (tx) => {
        const created = await tx.rateRuleProposal.create({
          data: {
            objective,
            status: RateProposalStatus.PENDING,
            isSample: input.picked.every((job) => job.isSample),
            basis: {
              jobs: input.picked.map((job) => ({
                id: job.id,
                carrierAccountId: job.carrierAccountId,
                startedAt: job.startedAt.toISOString(),
              })),
              openAlertIds: input.openAlertIds,
              priceSource: 'CARRIER_API',
              purchaseCards: pricing.cardsUsed.map((card) => ({ ...card })),
              weights: weights ?? null,
            },
            proposedRules: rules as unknown as Prisma.InputJsonValue,
            decisions: result.decisions.map((decision) => ({
              scenarioId: decision.scenarioId,
              selectedServiceId: decision.selectedServiceId,
              rankedServiceIds: decision.rankedServiceIds,
              price: decision.rationale.selectedPriceVnd,
              deliveryDays: decision.rationale.selectedDeliveryDays,
            })) as unknown as Prisma.InputJsonValue,
            summary: {
              objective,
              groups: scenarios.length,
              covered: scenarios.length - result.uncoveredScenarioIds.length,
              uncovered: result.uncoveredScenarioIds.length,
              rules: rules.length,
              servicesCompared: carriersCompared,
              serviceNames: Object.fromEntries(serviceName),
              notes,
              maxDeliveryDays: eta.applyMaxDeliveryDays
                ? maxDeliveryDays
                : null,
            },
            scenarioCount: scenarios.length,
            expectedSavingPct:
              saving === null ? null : new Prisma.Decimal(saving),
            createdByPlatformUserId: actorId,
          },
          select: { id: true },
        });
        return created.id;
      },
    );
    if (input.openAlertIds.length) {
      await this.db.withOrcaContext(
        { ...context, action: 'carrier_purchase.update' },
        (tx) =>
          tx.rateChangeAlert.updateMany({
            where: {
              id: { in: input.openAlertIds },
              status: RateChangeAlertStatus.OPEN,
            },
            data: { status: RateChangeAlertStatus.PROPOSED, proposalId },
          }),
      );
    }
    return this.get(context, proposalId);
  }

  /**
   * Deletes a proposal that was never applied. Its price alerts go back to OPEN so the next proposal
   * covers them; an approved proposal stays because the next approval disables the rules it published.
   */
  remove(context: OrcaPlatformRlsContext, id: string) {
    if (!context.platformUserId)
      throw failure(
        'VALIDATION',
        'PLATFORM_ACTOR_REQUIRED',
        'A platform actor is required.',
      );
    return this.db.withOrcaContext(
      { ...context, action: 'carrier_purchase.update' },
      async (tx) => {
        const row = await tx.rateRuleProposal.findUnique({
          where: { id },
          select: { status: true },
        });
        if (!row)
          throw failure(
            'NOT_FOUND',
            'NOT_FOUND',
            'The proposal does not exist.',
          );
        if (row.status === RateProposalStatus.APPROVED)
          throw failure(
            'CONFLICT',
            'APPROVED_NOT_DELETABLE',
            'An approved proposal cannot be deleted.',
          );
        await tx.rateChangeAlert.updateMany({
          where: { proposalId: id, status: RateChangeAlertStatus.PROPOSED },
          data: { status: RateChangeAlertStatus.OPEN, proposalId: null },
        });
        const deleted = await tx.rateRuleProposal.deleteMany({
          where: { id, status: { not: RateProposalStatus.APPROVED } },
        });
        if (deleted.count !== 1)
          throw failure(
            'CONFLICT',
            'APPROVED_NOT_DELETABLE',
            'An approved proposal cannot be deleted.',
          );
        return { id };
      },
    );
  }

  /** One-way PENDING → APPROVED/REJECTED; a second decision on the same proposal conflicts. */
  async decide(
    context: OrcaPlatformRlsContext,
    id: string,
    status: 'APPROVED' | 'REJECTED',
    note: string,
    publishedRuleIds: readonly string[] = [],
  ) {
    if (!context.platformUserId)
      throw failure(
        'VALIDATION',
        'PLATFORM_ACTOR_REQUIRED',
        'A platform actor is required.',
      );
    const trimmed = note.trim();
    if (trimmed.length < 3 || trimmed.length > 500)
      throw failure(
        'VALIDATION',
        'NOTE_REQUIRED',
        'A decision note of 3–500 characters is required.',
      );
    const updated = await this.db.withOrcaContext(
      { ...context, action: 'carrier_purchase.update' },
      (tx) =>
        tx.rateRuleProposal.updateMany({
          where: { id, status: RateProposalStatus.PENDING },
          data: {
            status,
            decidedAt: new Date(),
            decidedByPlatformUserId: context.platformUserId,
            decisionNote: trimmed,
            publishedRuleIds: [
              ...publishedRuleIds,
            ] as unknown as Prisma.InputJsonValue,
          },
        }),
    );
    if (updated.count !== 1)
      throw failure(
        'CONFLICT',
        'ALREADY_DECIDED',
        'The proposal was already decided or does not exist.',
      );
    if (status === 'REJECTED') {
      await this.db.withOrcaContext(
        { ...context, action: 'carrier_purchase.update' },
        (tx) =>
          tx.rateChangeAlert.updateMany({
            where: { proposalId: id, status: RateChangeAlertStatus.PROPOSED },
            data: { status: RateChangeAlertStatus.DISMISSED },
          }),
      );
    }
    return this.get(context, id);
  }

  /** Replace approvals for the same seller delivery tier only. */
  async previouslyPublishedRuleIds(
    context: OrcaPlatformRlsContext,
    exceptId: string,
  ): Promise<string[]> {
    const current = await this.db.withOrcaContext(
      { ...context, action: 'carrier_purchase.read' },
      (tx) =>
        tx.rateRuleProposal.findUnique({
          where: { id: exceptId },
          select: { objective: true },
        }),
    );
    if (!current) return [];
    const objectives =
      current.objective === 'FASTEST'
        ? (['FASTEST'] as const)
        : (['CHEAPEST', 'BALANCED'] as const);
    const rows = await this.db.withOrcaContext(
      { ...context, action: 'carrier_purchase.read' },
      (tx) =>
        tx.rateRuleProposal.findMany({
          where: {
            status: RateProposalStatus.APPROVED,
            id: { not: exceptId },
            objective: { in: [...objectives] },
          },
          select: { publishedRuleIds: true },
          take: MAX_LIST,
        }),
    );
    return rows.flatMap((row) =>
      Array.isArray(row.publishedRuleIds)
        ? (row.publishedRuleIds as string[])
        : [],
    );
  }

  /** Rule definitions ready for `RulesService.create`, with IDs that are stable across retries. */
  ruleDefinitions(proposalId: string, rules: readonly ProposedCarrierRule[]) {
    return rules.map((rule, index) => {
      const {
        scenarioIds: _scenarioIds,
        coverage: _coverage,
        ...definition
      } = rule;
      void _scenarioIds;
      void _coverage;
      const hash = createHash('sha256')
        .update(`${proposalId}|${index}`)
        .digest('hex');
      return { operationKey: deterministicRuleId(hash), definition };
    });
  }
  /**
   * Origin warehouses of the given scenarios and every carrier zone keyed
   * `carrierId|fromProvince|toProvince`. Warehouses and zones are other resources, so RLS is
   * switched per read and restored to carrier_purchase.read before returning.
   */
  private async originContext(
    tx: Prisma.TransactionClient,
    context: OrcaPlatformRlsContext,
    scenarios: readonly { originWarehouseId: string | null }[],
  ) {
    await PrismaService.applyOrcaContext(tx, {
      ...context,
      action: 'warehouse.read',
    });
    const warehouses = await tx.warehouse.findMany({
      where: {
        id: {
          in: [
            ...new Set(
              scenarios.flatMap((row) =>
                row.originWarehouseId ? [row.originWarehouseId] : [],
              ),
            ),
          ],
        },
      },
      select: { id: true, name: true, code: true, provinceCode: true },
      orderBy: { name: 'asc' },
    });
    await PrismaService.applyOrcaContext(tx, {
      ...context,
      action: 'carrier.read',
    });
    const zones = await tx.carrierZone.findMany({
      where: {
        fromProvince: {
          in: [...new Set(warehouses.map((row) => row.provinceCode))],
        },
      },
      select: {
        carrierId: true,
        fromProvince: true,
        toProvince: true,
        zone: true,
      },
      take: 10_000,
    });
    await PrismaService.applyOrcaContext(tx, {
      ...context,
      action: 'carrier_purchase.read',
    });
    return {
      warehouses: new Map(warehouses.map((row) => [row.id, row])),
      zones: new Map(
        zones.map((row) => [
          `${row.carrierId}|${row.fromProvince}|${row.toProvince}`,
          row.zone,
        ]),
      ),
    };
  }

  /** Purchase card price per scenario and service, keyed `scenarioId|serviceId`. */
  private async cardPriceByScenario(
    tx: Prisma.TransactionClient,
    context: OrcaPlatformRlsContext,
    scenarios: Parameters<RateProposalService['priceSampleRoutes']>[2],
    wards: Parameters<RateProposalService['priceSampleRoutes']>[4],
  ): Promise<Map<string, number>> {
    const { pricing } = await this.priceSampleRoutes(
      tx,
      context,
      scenarios,
      [],
      wards,
    );
    const province = new Map(
      wards.flatMap((row) =>
        row.parentCode ? [[row.code, row.parentCode] as const] : [],
      ),
    );
    const routeKey = (row: {
      originWarehouseId: string | null;
      destinationDivisionCode: string;
      weightG: number;
      isCod: boolean;
    }) =>
      [
        row.originWarehouseId,
        province.get(row.destinationDivisionCode),
        row.weightG,
        row.isCod,
      ].join('|');
    const priceByRoute = new Map(
      pricing.rows.flatMap((row) =>
        row.priceVnd === null
          ? []
          : [[`${routeKey(row)}|${row.serviceId}`, row.priceVnd] as const],
      ),
    );
    const result = new Map<string, number>();
    for (const scenario of scenarios)
      for (const [key, value] of priceByRoute)
        if (key.startsWith(`${routeKey(scenario)}|`))
          result.set(
            `${scenario.id}|${key.slice(routeKey(scenario).length + 1)}`,
            value,
          );
    return result;
  }

  /**
   * Prices sample routes from the carrier API quotes, falling back to the effective purchase cards
   * for services without an API price, inside the caller's
   * read transaction. Services, zones and warehouses are carrier/warehouse resources, so RLS is
   * switched per read and restored to carrier_purchase.read before returning.
   */
  private async priceSampleRoutes(
    tx: Prisma.TransactionClient,
    context: OrcaPlatformRlsContext,
    scenarios: readonly {
      id: string;
      originWarehouseId: string | null;
      destinationDivisionCode: string;
      weightG: number;
      isCod: boolean;
    }[],
    observations: readonly {
      scenarioId: string;
      serviceId: string;
      isDeliverable: boolean;
      quotedPriceVnd: Prisma.Decimal | null;
      deliveryDays: Prisma.Decimal | null;
    }[],
    wards: readonly { code: string; parentCode: string | null }[],
  ): Promise<{
    pricing: RoutePricingResult;
    services: { id: string; name: string }[];
  }> {
    const now = new Date();
    const cards = await tx.carrierRateCard.findMany({
      where: {
        tenantId: null,
        status: 'PUBLISHED',
        deletedAt: null,
        effectiveAt: { lte: now },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
      },
      orderBy: { minWeightG: 'asc' },
      take: 5000,
    });
    await PrismaService.applyOrcaContext(tx, {
      ...context,
      action: 'carrier.read',
    });
    const services = await tx.carrierService.findMany({
      where: {
        isActive: true,
        deletedAt: null,
        carrier: { isActive: true, deletedAt: null },
      },
      select: {
        id: true,
        name: true,
        carrierId: true,
        carrier: { select: { monthlyPurchaseVolumeCount: true } },
      },
      orderBy: { id: 'asc' },
      take: 500,
    });
    const zones = await tx.carrierZone.findMany({
      select: {
        carrierId: true,
        fromProvince: true,
        toProvince: true,
        zone: true,
        etaDays: true,
      },
      take: 10_000,
    });
    await PrismaService.applyOrcaContext(tx, {
      ...context,
      action: 'warehouse.read',
    });
    const warehouses = await tx.warehouse.findMany({
      where: {
        id: {
          in: [
            ...new Set(
              scenarios.flatMap((row) =>
                row.originWarehouseId ? [row.originWarehouseId] : [],
              ),
            ),
          ],
        },
      },
      select: { id: true, provinceCode: true },
    });
    await PrismaService.applyOrcaContext(tx, {
      ...context,
      action: 'carrier_purchase.read',
    });
    const pricing = priceRoutes({
      routes: scenarios.map(({ id, ...route }) => ({
        ...route,
        scenarioId: id,
      })),
      apiQuotes: observations.map((row) => ({
        scenarioId: row.scenarioId,
        serviceId: row.serviceId,
        deliverable: row.isDeliverable,
        priceVnd:
          row.quotedPriceVnd === null ? null : Number(row.quotedPriceVnd),
        deliveryDays:
          row.deliveryDays === null ? null : Number(row.deliveryDays),
      })),
      services: services.map((row) => ({
        id: row.id,
        name: row.name,
        carrierId: row.carrierId,
        monthlyPurchaseVolumeCount: row.carrier.monthlyPurchaseVolumeCount,
      })),
      zones,
      cards: cards.map((row) => ({
        groupId: row.groupId,
        version: row.version,
        serviceId: row.serviceId,
        zone: row.zone,
        volumeTierMin: row.volumeTierMin,
        volumeTierMax: row.volumeTierMax,
        policy: row.roundingPolicy,
        minWeightG: row.minWeightG,
        maxWeightG: row.maxWeightG,
        includedWeightG: row.baseWeightG,
        stepWeightG: row.stepWeightG,
        basePriceVnd: row.basePrice.toFixed(0),
        stepPriceVnd: row.stepPrice.toFixed(0),
      })),
      warehouseProvince: new Map(
        warehouses.flatMap((row) =>
          row.provinceCode ? [[row.id, row.provinceCode] as const] : [],
        ),
      ),
      provinceByWard: new Map(
        wards.flatMap((row) =>
          row.parentCode ? [[row.code, row.parentCode] as const] : [],
        ),
      ),
      priceAt: (card, weightG) => this.purchaseCost.priceAt(card, weightG),
    });
    return {
      pricing,
      services: services.map((row) => ({ id: row.id, name: row.name })),
    };
  }
}
