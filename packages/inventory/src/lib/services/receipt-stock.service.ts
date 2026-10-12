import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@smartchain/db';
import { ApplicationError } from '@smartchain/shared';
import { InventoryFacade } from '../domain/inventory-facade.types';
import {
  receiptStockError,
  receiptStockKey,
  type ReceiptStockInput,
} from '../domain/receipt-stock';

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
      const pattern = `%${binSearch.trim().replace(/[\\%_]/g, '\\$&')}%`;
      const bins = await tx.$queryRaw<
        { id: string; code: string; zoneType: string }[]
      >`SELECT b.id,b.code,z.zone_type::text AS "zoneType" FROM bin_locations b JOIN warehouse_zones z ON z.id=b.zone_id AND z.warehouse_id=b.warehouse_id WHERE b.warehouse_id=${context.warehouseId}::uuid AND b.is_active AND z.is_active AND z.zone_type IN ('RECEIVING','QUARANTINE') AND (b.code ILIKE ${pattern} OR b.barcode=${binSearch.trim()}) ORDER BY b.code,b.id LIMIT 501`;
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
        bins: bins.slice(0, 500).map((b) => ({
          id: b.id,
          code: b.code,
          zoneType: b.zoneType,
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
            'Manager approval and the current complete receipt revision are required.',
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
      },
    });
    if (!record?.orcaReceipt)
      throw receiptStockError(
        'NOT_FOUND',
        'Counted receipt is outside this assigned warehouse/ASN.',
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
