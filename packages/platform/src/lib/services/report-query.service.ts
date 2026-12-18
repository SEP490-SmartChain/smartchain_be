import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { ReportClock, reportError, reportRange } from '../domain/report-range';
import type {
  ReportGroupDto,
  ReportMetricDto,
  ReportQueryDto,
  ReportSectionDto,
  ReportViewDto,
} from '../dto/report-query.dto';

export type ReportKind =
  | 'seller'
  | 'warehouse'
  | 'inventory'
  | 'carriers'
  | 'finance';
const count = (
  key: string,
  value: string,
  basis: string,
  href?: string,
): ReportMetricDto => ({
  key,
  value,
  unit: 'count',
  basis,
  ...(href ? { href } : {}),
});
const money = (
  key: string,
  value: string | null,
  basis: string,
): ReportMetricDto => ({ key, value, unit: 'VND', basis });

interface CarrierGroup extends ReportGroupDto {
  environment: 'PRODUCTION' | 'SANDBOX';
  total: string;
  delivered: string | null;
  failed: string | null;
  in_progress: string | null;
  cancelled: string | null;
}

function carrierSection(rows: readonly CarrierGroup[]): ReportSectionDto {
  const totals = rows[0];
  const groups = rows.map(({ key, value }) => ({ key, value }));
  const terminal =
    BigInt(totals?.delivered ?? '0') + BigInt(totals?.failed ?? '0');
  const success =
    terminal > 0n
      ? (
          Number((BigInt(totals?.delivered ?? '0') * 10000n) / terminal) / 100
        ).toFixed(2)
      : null;
  return {
    id: 'carriers',
    status: groups.length === 200 ? 'PARTIAL' : 'AVAILABLE',
    metrics: [
      count(
        'parcels',
        totals?.total ?? '0',
        'active_confirmed_outbound_booking_cohort',
      ),
      count('delivered', totals?.delivered ?? '0', 'terminal_delivered'),
      count('failed', totals?.failed ?? '0', 'terminal_failed_or_returned'),
      count(
        'inProgress',
        totals?.in_progress ?? '0',
        'nonterminal_not_counted_as_failure',
      ),
      count(
        'cancelled',
        totals?.cancelled ?? '0',
        'cancelled_excluded_from_terminal_rate',
      ),
      {
        key: 'deliveryRate',
        value: success,
        unit: 'percent',
        basis: 'delivered_divided_by_delivered_failed_returned',
      },
    ],
    groups,
  };
}

@Injectable()
export class ReportQueryService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: ReportClock,
  ) {}

  /** Operational errors, never raw exception text, outbox payloads or buyer fields. */
  async integration(context: OrcaDatabaseContext): Promise<ReportSectionDto[]> {
    if (context.action !== 'report_health.read')
      throw reportError(
        'REPORT_SCOPE_DENIED',
        'Integration report authority required.',
        'AUTHORIZATION',
      );
    const since = new Date(this.clock.now().getTime() - 86400000);
    return this.db.withOrcaActor(context, async (tx) => {
      const [auth] = await tx.$queryRaw<
        { allowed: boolean }[]
      >`SELECT orca_report_authorized(${context.action}) AS allowed`;
      if (!auth?.allowed)
        throw reportError(
          'REPORT_SCOPE_DENIED',
          'Current integration authority required.',
          'AUTHORIZATION',
        );
      const groups = await tx.$queryRaw<
        ReportGroupDto[]
      >`SELECT outcome::text key,count(*)::text value FROM dispatch_attempts WHERE created_at>=${since} GROUP BY outcome ORDER BY outcome`;
      const dispatch = await tx.dispatchAttempt.findMany({
        where: { createdAt: { gte: since }, outcome: { not: 'SUCCESS' } },
        select: {
          id: true,
          fulfillmentOrderId: true,
          outcome: true,
          attemptNo: true,
          createdAt: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 51,
      });
      const [outbox] = await tx.$queryRaw<
        { retrying: string; failed: string }[]
      >`SELECT count(*) FILTER(WHERE status='PENDING' AND attempts>0)::text retrying,count(*) FILTER(WHERE status='FAILED')::text failed FROM outbox_events`;
      const events = await tx.outboxEvent.findMany({
        where: {
          OR: [
            { status: 'FAILED' },
            { status: 'PENDING', attempts: { gt: 0 } },
          ],
        },
        select: {
          id: true,
          aggregateId: true,
          status: true,
          attempts: true,
          createdAt: true,
          availableAt: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 51,
      });
      const deliveries = await tx.webhookDelivery.findMany({
        where: {
          OR: [
            { status: { in: ['FAILED', 'EXHAUSTED'] } },
            { status: 'PENDING', attempts: { gt: 0 } },
          ],
        },
        select: {
          id: true,
          status: true,
          attempts: true,
          nextAttemptAt: true,
          createdAt: true,
          event: { select: { aggregateId: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 51,
      });
      const jobs = await tx.$queryRaw<
        ReportGroupDto[]
      >`SELECT status::text key,count(*)::text value FROM job_executions WHERE started_at>=${since} GROUP BY status ORDER BY status`;
      return [
        {
          id: 'recordedJobs',
          status: jobs.length ? 'AVAILABLE' : 'UNAVAILABLE',
          metrics: [
            {
              key: 'recordedDlq',
              value: jobs.length
                ? (jobs.find((row) => row.key === 'DLQ')?.value ?? '0')
                : null,
              unit: 'count',
              basis: 'recorded_job_execution_dlq_in_24h_not_live_queue',
            },
          ],
          groups: jobs,
        },
        {
          id: 'webhookErrors',
          status: deliveries.length > 50 ? 'PARTIAL' : 'AVAILABLE',
          metrics: [],
          evidence: deliveries.slice(0, 50).map((row) => ({
            id: row.id,
            source: 'WEBHOOK',
            businessId: row.event.aggregateId,
            state: row.status,
            attempts: row.attempts,
            at: row.createdAt.toISOString(),
            nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
          })),
        },
        {
          id: 'dispatchErrors',
          status: dispatch.length > 50 ? 'PARTIAL' : 'AVAILABLE',
          metrics: [],
          groups,
          evidence: dispatch.slice(0, 50).map((row) => ({
            id: row.id,
            source: 'DISPATCH',
            businessId: row.fulfillmentOrderId,
            state: row.outcome,
            attempts: row.attemptNo,
            at: row.createdAt.toISOString(),
            nextAttemptAt: null,
          })),
        },
        {
          id: 'outboxErrors',
          status: events.length > 50 ? 'PARTIAL' : 'AVAILABLE',
          metrics: [
            count(
              'outboxRetrying',
              outbox?.retrying ?? '0',
              'pending_outbox_with_recorded_attempts',
            ),
            count(
              'outboxFailed',
              outbox?.failed ?? '0',
              'failed_outbox_events_not_cleared_by_reporting',
            ),
          ],
          evidence: events.slice(0, 50).map((row) => ({
            id: row.id,
            source: 'OUTBOX',
            businessId: row.aggregateId,
            state: row.status,
            attempts: row.attempts,
            at: row.createdAt.toISOString(),
            nextAttemptAt:
              row.status === 'PENDING' ? row.availableAt.toISOString() : null,
          })),
        },
      ];
    });
  }

  async authorize(context: OrcaDatabaseContext): Promise<void> {
    await this.db.withOrcaActor(context, async (tx) => {
      const [row] = await tx.$queryRaw<
        { allowed: boolean }[]
      >`SELECT orca_report_authorized(${context.action}) AS allowed`;
      if (!row?.allowed)
        throw reportError(
          'REPORT_SCOPE_DENIED',
          'Current report permission and resource scope required.',
          'AUTHORIZATION',
        );
    });
  }

  async options(context: OrcaDatabaseContext): Promise<{
    views: string[];
    warehouses: { id: string; code: string; name: string }[];
    warehouseRequired: boolean;
    warehouseRequiredViews: string[];
  }> {
    if (context.action !== 'report_options.read')
      throw reportError(
        'REPORT_SCOPE_DENIED',
        'Report options authority required.',
        'AUTHORIZATION',
      );
    return this.db.withOrcaActor(context, async (tx) => {
      const [roles] = await tx.$queryRaw<
        {
          allowed: boolean;
          owner: boolean;
          admin: boolean;
          accountant: boolean;
          manager: boolean;
          ops: boolean;
        }[]
      >`
        SELECT orca_report_authorized(${context.action}) allowed,orca_has_seller_role(ARRAY['SELLER_OWNER']) owner,
        orca_has_platform_role(ARRAY['ORCA_ADMIN']) admin,orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT']) accountant,
        orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) manager,orca_has_platform_role(ARRAY['OPS_DISPATCHER']) ops`;
      if (!roles?.allowed)
        throw reportError(
          'REPORT_SCOPE_DENIED',
          'Current reporting authority required.',
          'AUTHORIZATION',
        );
      const views: string[] = [];
      if (context.actorScope === 'TENANT') {
        views.push('seller');
        if (roles.owner) views.push('inventory');
      } else {
        if (roles.manager || roles.ops) views.push('warehouse');
        if (roles.manager) views.push('inventory', 'logs');
        if (roles.admin || roles.ops) views.push('carriers', 'health');
        if (roles.admin || roles.accountant) views.push('finance');
        if (roles.admin) views.push('audit', 'logs');
      }
      const warehouses = await tx.warehouse.findMany({
        where: { deletedAt: null },
        select: { id: true, code: true, name: true },
        orderBy: [{ code: 'asc' }, { id: 'asc' }],
        take: 500,
      });
      return {
        views: [...new Set(views)],
        warehouses,
        warehouseRequired:
          context.actorScope === 'PLATFORM' &&
          !roles.admin &&
          !roles.accountant,
        warehouseRequiredViews:
          context.actorScope === 'TENANT'
            ? []
            : [
                ...(roles.manager || roles.ops ? ['warehouse'] : []),
                ...(roles.manager ? ['inventory'] : []),
                ...(roles.manager && !roles.admin ? ['logs'] : []),
                ...(roles.ops && !roles.admin ? ['carriers'] : []),
              ],
      };
    });
  }

  async view(
    kind: ReportKind,
    context: OrcaDatabaseContext,
    query: ReportQueryDto,
  ): Promise<ReportViewDto> {
    if (context.action !== `report_${kind}.read`)
      throw reportError(
        'REPORT_SCOPE_DENIED',
        'Matching report authority required.',
        'AUTHORIZATION',
      );
    if (context.warehouseId !== query.warehouseId)
      throw reportError(
        'REPORT_SCOPE_DENIED',
        'Report filter must match the authorized warehouse.',
        'AUTHORIZATION',
      );
    const now = this.clock.now();
    const range = reportRange(query, now);
    return this.db.withOrcaActor(context, async (tx) => {
      const [auth] = await tx.$queryRaw<
        { allowed: boolean; owner: boolean }[]
      >`SELECT orca_report_authorized(${context.action}) AS allowed,orca_has_seller_role(ARRAY['SELLER_OWNER']) AS owner`;
      if (!auth?.allowed)
        throw reportError(
          'REPORT_SCOPE_DENIED',
          'Report authority or warehouse assignment changed.',
          'AUTHORIZATION',
        );
      const warehouse = query.warehouseId
        ? Prisma.sql`AND warehouse_id=${query.warehouseId}::uuid`
        : Prisma.empty;
      const period = Prisma.sql`created_at>=${range.start} AND created_at<${range.end}`;
      const sections: ReportSectionDto[] = [];
      let sandboxPreview: ReportSectionDto | undefined;
      if (kind === 'seller') {
        const inWarehouse = query.warehouseId
          ? Prisma.sql`AND EXISTS(SELECT 1 FROM fulfillment_orders f WHERE f.parent_order_id=o.id AND f.tenant_id=o.tenant_id AND f.warehouse_id=${query.warehouseId}::uuid)`
          : Prisma.empty;
        const groups = await tx.$queryRaw<
          ReportGroupDto[]
        >`SELECT status::text AS key,count(*)::text AS value FROM orders o WHERE ${period} ${inWarehouse} GROUP BY status ORDER BY status`;
        const series = await tx.$queryRaw<
          ReportGroupDto[]
        >`SELECT to_char(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD') AS key,count(*)::text AS value FROM orders o WHERE ${period} ${inWarehouse} GROUP BY key ORDER BY key`;
        const total = groups
          .reduce((sum, row) => sum + BigInt(row.value), 0n)
          .toString();
        sections.push({
          id: 'orders',
          status: 'AVAILABLE',
          metrics: [
            count(
              'orders',
              total,
              'parent_orders_created_in_period',
              '/orders',
            ),
          ],
          groups,
          series: Array.from(
            {
              length: (range.end.getTime() - range.start.getTime()) / 86400000,
            },
            (_, index) => {
              const key = new Date(Date.parse(range.from) + index * 86400000)
                .toISOString()
                .slice(0, 10);
              return {
                key,
                value: series.find((row) => row.key === key)?.value ?? '0',
              };
            },
          ),
        });
      }
      if (kind === 'seller' || kind === 'inventory' || kind === 'warehouse') {
        const [stock] = await tx.$queryRaw<
          {
            on_hand: string;
            reserved: string;
            physical_free: string;
            quarantined: string;
            near_expiry: string;
            expired: string;
            unmapped: string;
          }[]
        >`
          SELECT coalesce(sum(s.on_hand_qty),0)::text on_hand,coalesce(sum(s.reserved_qty),0)::text reserved,
          coalesce(sum(greatest(s.on_hand_qty-s.reserved_qty,0)) FILTER(WHERE s.stock_state='SELLABLE' AND s.position_kind='LOT_BIN' AND l.status IN ('SELLABLE','NEAR_EXPIRY') AND (l.expires_on IS NULL OR l.expires_on>=(${now} AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)),0)::text physical_free,
          coalesce(sum(s.on_hand_qty) FILTER(WHERE s.stock_state::text IN ('QUARANTINE','QUARANTINED')),0)::text quarantined,
          coalesce(sum(s.on_hand_qty) FILTER(WHERE l.expires_on>=(${now} AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AND l.expires_on<=(${now} AT TIME ZONE 'Asia/Ho_Chi_Minh')::date+30),0)::text near_expiry,
          coalesce(sum(s.on_hand_qty) FILTER(WHERE l.expires_on<(${now} AT TIME ZONE 'Asia/Ho_Chi_Minh')::date),0)::text expired,
          coalesce(sum(s.on_hand_qty) FILTER(WHERE s.position_kind<>'LOT_BIN' OR s.lot_id IS NULL),0)::text unmapped
          FROM inventory_stocks s LEFT JOIN product_lots l ON l.id=s.lot_id AND l.tenant_id=s.tenant_id WHERE TRUE ${query.warehouseId ? Prisma.sql`AND s.warehouse_id=${query.warehouseId}::uuid` : Prisma.empty}`;
        if (!stock)
          throw reportError(
            'REPORT_UNAVAILABLE',
            'Inventory aggregation unavailable.',
            'DEPENDENCY_UNAVAILABLE',
          );
        sections.push({
          id: 'stock',
          status: 'AVAILABLE',
          metrics: [
            count(
              'onHand',
              stock.on_hand,
              'current_physical_snapshot',
              '/inventory',
            ),
            count('reserved', stock.reserved, 'current_reservations'),
            count(
              'physicalFree',
              stock.physical_free,
              'sellable_unreserved_not_allocation_promise',
            ),
            count('quarantined', stock.quarantined, 'current_quarantine'),
            count(
              'nearExpiry',
              stock.near_expiry,
              'current_units_expiring_within_30_business_dates',
              '/inventory',
            ),
            count('expired', stock.expired, 'current_expired_units'),
            count('unmapped', stock.unmapped, 'legacy_or_missing_provenance'),
          ],
        });
        if (kind === 'inventory') {
          const groups = await tx.$queryRaw<
            ReportGroupDto[]
          >`SELECT CASE WHEN l.first_received_at IS NULL THEN 'unknown' WHEN ${now}-l.first_received_at<=interval '30 days' THEN '0_30' WHEN ${now}-l.first_received_at<=interval '60 days' THEN '31_60' WHEN ${now}-l.first_received_at<=interval '90 days' THEN '61_90' ELSE 'over_90' END AS key,coalesce(sum(s.on_hand_qty),0)::text value FROM inventory_stocks s LEFT JOIN product_lots l ON l.id=s.lot_id AND l.tenant_id=s.tenant_id WHERE s.on_hand_qty>0 ${query.warehouseId ? Prisma.sql`AND s.warehouse_id=${query.warehouseId}::uuid` : Prisma.empty} GROUP BY key ORDER BY key`;
          const [loss] = await tx.$queryRaw<
            { quantity: string }[]
          >`SELECT coalesce(sum(-on_hand_delta),0)::text AS quantity FROM inventory_transactions WHERE ${period} ${warehouse} AND on_hand_delta<0 AND type::text IN ('DISPOSE','COUNT_ADJUST','ADJUST')`;
          sections.push({
            id: 'ageing',
            status: 'AVAILABLE',
            metrics: [
              count(
                'recordedLoss',
                loss?.quantity ?? '0',
                'negative_disposal_and_count_adjustments_in_period',
                '/inventory',
              ),
            ],
            groups,
          });
        }
      }
      if (kind === 'warehouse') {
        const groups = await tx.$queryRaw<
          ReportGroupDto[]
        >`SELECT status::text key,count(*)::text value FROM fulfillment_orders WHERE ${period} ${warehouse} GROUP BY status ORDER BY status`;
        const [work] = await tx.$queryRaw<
          {
            picked: string;
            handed: string;
            backlog: string;
            handover_hours: string | null;
          }[]
        >`SELECT count(*) FILTER(WHERE picked_at IS NOT NULL)::text picked,count(*) FILTER(WHERE handed_over_at IS NOT NULL)::text handed,count(*) FILTER(WHERE handed_over_at IS NULL AND status::text NOT IN ('CANCELLED','DELIVERED','RETURNED','FAILED'))::text backlog,round(avg(extract(epoch FROM handed_over_at-created_at)/3600) FILTER(WHERE handed_over_at>=created_at),2)::text handover_hours FROM fulfillment_orders WHERE ${period} ${warehouse}`;
        const [units] = await tx.$queryRaw<
          { received: string; picked: string }[]
        >`SELECT coalesce(sum(on_hand_delta) FILTER(WHERE type::text='RECEIVE' AND on_hand_delta>0),0)::text received,coalesce(sum(-on_hand_delta) FILTER(WHERE type::text='PICK' AND on_hand_delta<0),0)::text picked FROM inventory_transactions WHERE ${period} ${warehouse}`;
        sections.push({
          id: 'warehouse',
          status: 'AVAILABLE',
          metrics: [
            count(
              'receivedUnits',
              units?.received ?? '0',
              'confirmed_receive_movements_in_period',
            ),
            count(
              'pickedUnits',
              units?.picked ?? '0',
              'confirmed_pick_movements_in_period',
            ),
            count(
              'pickedParcels',
              work?.picked ?? '0',
              'created_parcel_cohort_with_pick_timestamp',
            ),
            count(
              'handedParcels',
              work?.handed ?? '0',
              'created_parcel_cohort_with_handover_timestamp',
            ),
            count(
              'backlog',
              work?.backlog ?? '0',
              'open_non_cancelled_parcels_created_in_period',
            ),
            {
              key: 'handoverHours',
              value: work?.handover_hours ?? null,
              unit: 'hours',
              basis: 'mean_completed_parcel_elapsed_hours_not_sla',
            },
          ],
          groups,
        });
        sections.push({
          id: 'sla',
          status: 'UNAVAILABLE',
          metrics: [
            {
              key: 'onTimeHandover',
              value: null,
              unit: 'percent',
              basis:
                'historical_business_calendar_deadline_evidence_not_recorded',
            },
          ],
        });
      }
      if (kind === 'carriers') {
        // Choose one environment inside the authorized period and warehouse scope.
        // Window totals include all matching groups, even beyond the chart limit.
        const rows = await tx.$queryRaw<CarrierGroup[]>`
          WITH grouped AS (
            SELECT s.carrier_id, s.status, a.environment, count(*) AS qty,
              bool_or(a.environment = 'PRODUCTION') OVER () AS has_production
            FROM (
              SELECT carrier_id, status, warehouse_id, carrier_account_id
              FROM shipments WHERE ${period} ${warehouse}
                AND active AND direction='OUTBOUND' AND booking_state IN ('CONFIRMED','COMPLETED')
            ) s
            JOIN carrier_accounts a ON a.id = s.carrier_account_id
              AND a.warehouse_id = s.warehouse_id AND a.carrier_id = s.carrier_id
            WHERE a.environment IN ('PRODUCTION','SANDBOX')
            GROUP BY s.carrier_id, s.status, a.environment
          )
          SELECT environment, carrier_id::text || ':' || status::text AS key, qty::text AS value,
            sum(qty) OVER ()::text AS total,
            sum(qty) FILTER (WHERE status='DELIVERED') OVER ()::text AS delivered,
            sum(qty) FILTER (WHERE status IN ('RETURNED','FAILED')) OVER ()::text AS failed,
            sum(qty) FILTER (WHERE status NOT IN ('DELIVERED','RETURNED','FAILED','CANCELLED')) OVER ()::text AS in_progress,
            sum(qty) FILTER (WHERE status='CANCELLED') OVER ()::text AS cancelled
          FROM grouped
          WHERE environment='PRODUCTION' OR NOT has_production
          ORDER BY carrier_id, status LIMIT 200`;
        if (rows[0]?.environment === 'SANDBOX') {
          sandboxPreview = carrierSection(rows);
          sections.push(carrierSection([]));
        } else {
          sections.push(carrierSection(rows));
        }
      }
      if (kind === 'finance' || (kind === 'seller' && auth.owner)) {
        // Events are the single accrual basis; invoice/ledger mirrors are never added again.
        const fees = query.warehouseId
          ? []
          : await tx.$queryRaw<
              ReportGroupDto[]
            >`SELECT fee_type key,sum(amount_vnd)::text value FROM billable_events WHERE event_at>=${range.start} AND event_at<${range.end} GROUP BY fee_type ORDER BY fee_type`;
        const feeTotal = fees
          .reduce((sum, row) => sum + BigInt(row.value), 0n)
          .toString();
        sections.push({
          id: 'fees',
          status: query.warehouseId ? 'UNAVAILABLE' : 'AVAILABLE',
          metrics: [
            money(
              'serviceFees',
              query.warehouseId ? null : feeTotal,
              query.warehouseId
                ? 'fee_warehouse_attribution_not_recorded'
                : 'immutable_billable_event_accrual_not_cash_revenue',
            ),
          ],
          groups: fees,
        });
        if (kind === 'finance') {
          const [freight] = await tx.$queryRaw<
            {
              sell: string | null;
              reconciled_sell: string | null;
              expected: string | null;
              actual: string | null;
              estimate_margin: string | null;
              actual_margin: string | null;
              expected_count: string;
              actual_count: string;
              total: string;
            }[]
          >`SELECT sum(coalesce(carrier_charged_fee_vnd + coalesce((dispatch_snapshot->>'freightMarkupVnd')::numeric, 0), seller_freight_snapshot_vnd))::text sell,sum(coalesce(carrier_charged_fee_vnd + coalesce((dispatch_snapshot->>'freightMarkupVnd')::numeric, 0), seller_freight_snapshot_vnd)) FILTER(WHERE reconciled_cost_vnd IS NOT NULL)::text reconciled_sell,sum(purchase_expected_fee_vnd) FILTER(WHERE seller_freight_snapshot_vnd IS NOT NULL)::text expected,sum(reconciled_cost_vnd) FILTER(WHERE seller_freight_snapshot_vnd IS NOT NULL)::text actual,sum(seller_freight_snapshot_vnd-purchase_expected_fee_vnd)::text estimate_margin,sum(coalesce(carrier_charged_fee_vnd + coalesce((dispatch_snapshot->>'freightMarkupVnd')::numeric, 0), seller_freight_snapshot_vnd)-reconciled_cost_vnd)::text actual_margin,count(*) FILTER(WHERE seller_freight_snapshot_vnd IS NOT NULL AND purchase_expected_fee_vnd IS NOT NULL)::text expected_count,count(*) FILTER(WHERE seller_freight_snapshot_vnd IS NOT NULL AND reconciled_cost_vnd IS NOT NULL)::text actual_count,count(*)::text total FROM shipments WHERE ${period} ${warehouse} AND active AND direction='OUTBOUND' AND booking_state IN ('CONFIRMED','COMPLETED')`;
          sections.push({
            id: 'freight',
            status:
              freight?.actual_count === freight?.total
                ? 'AVAILABLE'
                : 'PARTIAL',
            metrics: [
              money(
                'sellerFreight',
                freight?.sell ?? null,
                'seller_freight_snapshot_booked_cohort',
              ),
              money(
                'reconciledSellerFreight',
                freight?.reconciled_sell ?? null,
                'matched_seller_and_reconciled_cost_rows',
              ),
              money(
                'expectedCost',
                freight?.expected ?? null,
                'matched_seller_and_expected_cost_rows',
              ),
              money(
                'actualCost',
                freight?.actual ?? null,
                'matched_seller_and_reconciled_cost_rows',
              ),
              money(
                'expectedMargin',
                freight?.estimate_margin ?? null,
                'paired_sell_minus_expected_cost',
              ),
              money(
                'actualMargin',
                freight?.actual_margin ?? null,
                'paired_sell_minus_reconciled_cost',
              ),
              count(
                'estimatedCoverage',
                freight?.expected_count ?? '0',
                'parcels_with_both_prices',
              ),
              count(
                'reconciledCoverage',
                freight?.actual_count ?? '0',
                'parcels_with_sell_price_and_actual_cost',
              ),
              count(
                'freightCohort',
                freight?.total ?? '0',
                'active_confirmed_outbound_booking_cohort',
              ),
            ],
          });
        }
      }
      return {
        schemaVersion: 1,
        kind,
        generatedAt: now.toISOString(),
        from: range.from,
        to: range.to,
        timezone: 'Asia/Ho_Chi_Minh',
        sections,
        ...(sandboxPreview ? { sandboxPreview } : {}),
      };
    });
  }
}
