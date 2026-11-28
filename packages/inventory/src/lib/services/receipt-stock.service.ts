import { readAsnReceiptPolicy } from '../domain/asn-receipt-policy';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { ApplicationError } from '@orca/shared';
import { InventoryFacade } from '../domain/inventory-facade.types';
import {
  receiptStockError,
  receiptStockKey,
  type ReceiptStockInput,
} from '../domain/receipt-stock';
import { meetsInboundShelfLife } from '../domain/fefo-plan';
import {
  readReceivingBins,
  receivingBinBlocker,
} from './receiving-bin-capacity';

/** SS-1072 owns receiving authorization; P3 owns every physical stock effect. */
@Injectable()
export class ReceiptStockService {
  constructor(
    private readonly db: PrismaService,
    private readonly inventory: InventoryFacade,
  ) {}
  async get(
    asnId: string,
    recordId: string,
    context: OrcaRlsContext,
    binSearch = '',
  ) {
    this.scope(context, 'asn.read');
    if (typeof binSearch !== 'string' || binSearch.length > 64)
      throw receiptStockError(
        'INVALID',
        'Search by a bounded receiving bin code or barcode.',
      );
    return this.db.withOrcaContext(context, async (tx) => {
      await this.role(tx, false);
      const record = await this.record(tx, asnId, recordId, context);
      const items = await this.effects(tx, record.tenantId, recordId);
      const load = await this.load(tx, record);
      const pattern = `%${binSearch.trim().replace(/[\\%_]/g, '\\$&')}%`;
      const zones = await tx.$queryRaw<
        { id: string; code: string; zoneType: string }[]
      >`SELECT z.id,z.code,z.zone_type::text AS "zoneType" FROM warehouse_zones z WHERE z.warehouse_id=${context.warehouseId}::uuid AND z.is_active AND z.zone_type IN ('RECEIVING','QUARANTINE') AND EXISTS (SELECT 1 FROM bin_locations b WHERE b.warehouse_id=z.warehouse_id AND b.zone_id=z.id AND b.is_active) ORDER BY z.code,z.id`;
      const bins = await readReceivingBins(
        tx,
        record.warehouseId,
        record.tenantId,
        Prisma.sql`AND (b.code ILIKE ${pattern} OR b.barcode=${binSearch.trim()})`,
      );
      return {
        receivingRecordId: record.id,
        receiptId: record.orcaReceipt.id,
        receiptVersion: record.orcaReceipt.version,
        receivedQty: record.receivedQty,
        qcState: record.qcState,
        acceptedQty: record.acceptedQty,
        quarantinedQty: record.quarantinedQty,
        rejectedQty: record.rejectedQty,
        canPost: this.ready(record) && items.length === 0,
        recognizedQty: items.reduce((sum, i) => sum + i.quantity, 0),
        items,
        load,
        zones: zones.map((zone) => ({
          id: zone.id,
          code: zone.code,
          zoneType: zone.zoneType,
        })),
        bins: bins.slice(0, 500).map((b) => ({
          id: b.id,
          code: b.code,
          zoneId: b.zoneId,
          zoneType: b.zoneType,
          maxWeightG: b.maxWeightG,
          maxVolumeM3: b.maxVolumeM3,
          availableWeightG: b.availableWeightG,
          availableVolumeM3: b.availableVolumeM3,
          primaryBlocker: receivingBinBlocker(
            b,
            load.unitWeightG,
            new Prisma.Decimal(load.unitVolumeM3),
            load.primaryQty,
            load.primaryRequiresQuarantine,
          ),
          quarantineBlocker: receivingBinBlocker(
            b,
            load.unitWeightG,
            new Prisma.Decimal(load.unitVolumeM3),
            load.quarantineQty,
            true,
          ),
        })),
        moreBins: bins.length > 500,
      };
    });
  }
  async post(
    asnId: string,
    recordId: string,
    input: ReceiptStockInput,
    context: OrcaRlsContext,
  ) {
    this.scope(context, 'inventory.update');
    const key = receiptStockKey(
      recordId,
      context.actorScope === 'PLATFORM' ? context.platformUserId : '',
      input,
    );
    try {
      return await this.inventory.transaction(context, async (tx) => {
        await this.role(tx, true);
        // Only the physical record changes stock; P3 permits this lock under inventory.update.
        await tx.$queryRaw`SELECT id FROM receiving_records WHERE id=${recordId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
        const record = await this.record(tx, asnId, recordId, context);
        const prior = await tx.inventoryOperationRecord.findUnique({
          where: {
            tenantId_operationKey: {
              tenantId: record.tenantId,
              operationKey: key,
            },
          },
        });
        if (
          !prior &&
          (!this.ready(record) ||
            record.orcaReceipt.version !== input.expectedVersion)
        )
          throw receiptStockError(
            'CONFLICT',
            'The current finalized receipt revision is required.',
          );
        await this.inventory.receive(
          {
            tenantId: record.tenantId,
            warehouseId: record.warehouseId,
            receivingRecordId: record.id,
            operationKey: key,
            binId: input.binId.toLowerCase(),
            ...(input.quarantineBinId
              ? { quarantineBinId: input.quarantineBinId.toLowerCase() }
              : {}),
          },
          context,
          tx,
        );
        const items = await this.effects(tx, record.tenantId, recordId);
        return {
          receivingRecordId: record.id,
          receiptId: record.orcaReceipt.id,
          recognizedQty: items.reduce((sum, i) => sum + i.quantity, 0),
          items,
        };
      });
    } catch (error) {
      if (
        error instanceof ApplicationError &&
        error.code === 'INVENTORY.BIN_CAPACITY_EXCEEDED'
      )
        throw receiptStockError(
          'CAPACITY_EXCEEDED',
          error.message,
          error.details,
        );
      if (
        error instanceof ApplicationError &&
        error.code.startsWith('INVENTORY.')
      )
        throw receiptStockError(
          error.code === 'INVENTORY.FORBIDDEN' ? 'FORBIDDEN' : 'CONFLICT',
          error.message,
        );
      if (
        error instanceof Prisma.PrismaClientUnknownRequestError &&
        /PostgresError \{ code: "(?:23514|42501|55P03|40P01|40001)"/.test(
          error.message,
        )
      )
        throw receiptStockError(
          'CONFLICT',
          'The receiving location no longer satisfies capacity, ownership or physical-evidence constraints.',
        );
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ['P2002', 'P2004', 'P2010', 'P2028', 'P2034'].includes(error.code)
      )
        throw receiptStockError(
          'CONFLICT',
          'Receiving capacity, ownership or physical evidence changed. Reload; preserve the operation if the result was uncertain.',
        );
      throw error;
    }
  }
  private async load(
    tx: Prisma.TransactionClient,
    record: Awaited<ReturnType<ReceiptStockService['record']>>,
  ) {
    const lot = await tx.productLot.findFirst({
      where: { id: record.lotId, tenantId: record.tenantId },
      select: {
        manufacturedOn: true,
        expiresOn: true,
        productId: true,
        orcaProduct: {
          select: {
            weightG: true,
            lengthCm: true,
            widthCm: true,
            heightCm: true,
            trackExpiry: true,
            shelfLifeDays: true,
            minInboundShelfLifePct: true,
          },
        },
      },
    });
    if (!lot)
      throw receiptStockError(
        'NOT_FOUND',
        'Physical SKU metadata is unavailable.',
      );
    const product = lot.orcaProduct;
    const policy = await readAsnReceiptPolicy(
      tx,
      record.orcaReceipt.inboundShipmentId,
      lot.productId,
    );
    let accepted = record.acceptedQty;
    let quarantine = record.quarantinedQty;
    if (policy.trackExpiry && accepted > 0) {
      const [day] = await tx.$queryRaw<{ localDate: string }[]>`
        SELECT (${record.receivedAt}::timestamptz AT TIME ZONE time_zone)::date::text AS "localDate"
        FROM warehouses WHERE id=${record.warehouseId}::uuid
      `;
      if (!day)
        throw receiptStockError(
          'NOT_FOUND',
          'The receipt warehouse is unavailable.',
        );
      if (
        !meetsInboundShelfLife({
          expiresOn: lot.expiresOn,
          manufacturedOn: lot.manufacturedOn,
          shelfLifeDays: policy.shelfLifeDays,
          localDate: day.localDate,
          minimumPct: policy.minInboundShelfLifePct,
        })
      ) {
        quarantine += accepted;
        accepted = 0;
      }
    }
    return {
      unitWeightG: product.weightG,
      lengthCm: product.lengthCm.toString(),
      widthCm: product.widthCm.toString(),
      heightCm: product.heightCm.toString(),
      unitVolumeM3: product.lengthCm
        .mul(product.widthCm)
        .mul(product.heightCm)
        .div(1_000_000)
        .toFixed(6),
      primaryQty: accepted || quarantine,
      quarantineQty: accepted > 0 ? quarantine : 0,
      primaryRequiresQuarantine: accepted === 0 && quarantine > 0,
    };
  }
  private ready(record: Awaited<ReturnType<ReceiptStockService['record']>>) {
    return (
      record.countId !== null &&
      record.qcState === 'APPROVED' &&
      !!record.approvedByPlatformUserId &&
      !!record.evidenceKey?.startsWith('receipt-review:') &&
      record.orcaReceipt.status === 'APPROVED' &&
      record.orcaReceipt.asn.status === 'READY_FOR_PUTAWAY' &&
      record.acceptedQty + record.quarantinedQty > 0
    );
  }
  private async record(
    tx: Prisma.TransactionClient,
    asnId: string,
    recordId: string,
    context: OrcaRlsContext,
  ) {
    const record = await tx.receivingRecord.findFirst({
      where: {
        id: recordId,
        warehouseId: context.warehouseId,
        orcaReceipt: { inboundShipmentId: asnId },
      },
      include: {
        orcaReceipt: { include: { asn: { select: { status: true } } } },
        orcaCount: { select: { receivingRound: true } },
      },
    });
    if (!record?.orcaReceipt)
      throw receiptStockError(
        'NOT_FOUND',
        'Counted receipt is outside this assigned warehouse/ASN.',
      );
    if (
      record.countId &&
      (!record.orcaCount ||
        record.orcaCount.receivingRound !== record.orcaReceipt.receivingRound)
    )
      throw receiptStockError(
        'CONFLICT',
        'This count belongs to a previous receiving round.',
      );
    return { ...record, orcaReceipt: record.orcaReceipt };
  }
  private async effects(
    tx: Prisma.TransactionClient,
    tenantId: string,
    recordId: string,
  ) {
    const rows = await tx.inventoryTransaction.findMany({
      where: {
        tenantId,
        refType: 'receiving_record',
        refId: recordId,
        type: 'RECEIVE',
      },
      select: { stockId: true, binId: true, onHandDelta: true },
      orderBy: { operationKey: 'asc' },
    });
    return rows.map((r) => {
      if (!r.stockId || !r.binId || r.onHandDelta <= 0)
        throw receiptStockError(
          'CONFLICT',
          'Physical receive evidence is incomplete.',
        );
      return { stockId: r.stockId, binId: r.binId, quantity: r.onHandDelta };
    });
  }
  private async role(tx: Prisma.TransactionClient, write: boolean) {
    const [role] = await tx.$queryRaw<
      { allowed: boolean }[]
    >`SELECT public.orca_has_platform_role(${write ? ['WAREHOUSE_STAFF'] : ['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER']}::text[]) AS allowed`;
    if (!role?.allowed)
      throw receiptStockError(
        'FORBIDDEN',
        'Live assigned receiving role is required.',
      );
  }
  private scope(
    context: OrcaRlsContext,
    action: 'asn.read' | 'inventory.update',
  ) {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.tenantId !== undefined ||
      !context.warehouseId ||
      context.action !== action
    )
      throw receiptStockError(
        'FORBIDDEN',
        'Current assigned warehouse receiving access is required.',
      );
  }
}
