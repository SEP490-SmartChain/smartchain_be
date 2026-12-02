import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { ApplicationError } from '@orca/shared';
import { InventoryFacade } from '../domain/inventory-facade.types';
import {
  relocationCommand,
  relocationError,
  type BinRelocationInput,
} from '../domain/bin-relocation';
@Injectable()
export class BinRelocationService {
  constructor(
    private readonly db: PrismaService,
    private readonly inventory: InventoryFacade,
  ) {}
  async positions(context: OrcaRlsContext, cursor?: string) {
    this.scope(context, 'putaway.read');
    if (
      cursor &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        cursor,
      )
    )
      throw relocationError('INVALID', 'Invalid stock cursor.');
    return this.db.withOrcaContext(context, async (tx) => {
      await this.role(tx);
      const rows = await tx.$queryRaw<
        {
          id: string;
          version: number;
          sku: string;
          productName: string;
          lotCode: string;
          fromBinId: string;
          fromBinCode: string;
          stockState: 'SELLABLE' | 'QUARANTINE';
          availableQty: number;
        }[]
      >(
        Prisma.sql`SELECT s.id,s.version,p.sku,p.name AS "productName",l.lot_code AS "lotCode",b.id AS "fromBinId",b.code AS "fromBinCode",s.stock_state AS "stockState",s.available_qty AS "availableQty" FROM inventory_stocks s JOIN products p ON p.id=s.product_id AND p.tenant_id=s.tenant_id JOIN product_lots l ON l.id=s.lot_id AND l.tenant_id=s.tenant_id JOIN bin_locations b ON b.id=s.bin_id AND b.warehouse_id=s.warehouse_id JOIN warehouse_zones z ON z.id=b.zone_id JOIN warehouses w ON w.id=s.warehouse_id WHERE s.warehouse_id=${context.warehouseId}::uuid AND s.position_kind='LOT_BIN' AND s.available_qty>0 AND s.stock_state IN ('SELLABLE','QUARANTINE') AND b.is_active AND z.is_active AND w.status='ACTIVE' AND w.ownership_scope='PLATFORM' AND ((s.stock_state='SELLABLE' AND z.zone_type='STORAGE' AND l.status IN ('SELLABLE','NEAR_EXPIRY') AND (l.expires_on IS NULL OR l.expires_on>=(CURRENT_TIMESTAMP AT TIME ZONE w.time_zone)::date)) OR (s.stock_state='QUARANTINE' AND z.zone_type='QUARANTINE')) ${cursor ? Prisma.sql`AND s.id>${cursor}::uuid` : Prisma.empty} ORDER BY s.id LIMIT 101`,
      );
      return {
        items: rows.slice(0, 100),
        nextCursor: rows.length > 100 ? (rows[99]?.id ?? null) : null,
      };
    });
  }
  async destinations(stockId: string, context: OrcaRlsContext, search = '') {
    this.scope(context, 'putaway.read');
    if (typeof search !== 'string' || search.length > 64)
      throw relocationError(
        'INVALID',
        'Search by a bounded destination bin code.',
      );
    return this.db.withOrcaContext(context, async (tx) => {
      await this.role(tx);
      const source = await this.source(tx, stockId, context);
      const pattern = `%${search.trim().replace(/[\\%_]/g, '\\$&')}%`;
      const bins = await tx.$queryRaw<{ id: string; code: string }[]>`
        SELECT b.id,b.code
        FROM bin_locations b
        JOIN warehouse_zones z ON z.id=b.zone_id AND z.warehouse_id=b.warehouse_id
        CROSS JOIN LATERAL public.orca_operational_bin_space(b.warehouse_id,b.id) capacity
        WHERE b.warehouse_id=${context.warehouseId}::uuid
          AND b.id<>${source.binId}::uuid AND b.is_active AND z.is_active
          AND z.zone_type::text=${source.stockState === 'SELLABLE' ? 'STORAGE' : 'QUARANTINE'}
          AND capacity.free_weight>=${source.unitWeightG}::numeric
          AND capacity.free_volume>=${source.unitVolumeM3}::numeric
          AND (z.zone_type='STORAGE' OR NOT EXISTS (
            SELECT 1 FROM bin_occupancies o WHERE o.bin_id=b.id AND o.tenant_id<>${source.tenantId}::uuid
          ))
          AND (b.code ILIKE ${pattern} OR b.barcode=${search.trim()})
        ORDER BY b.code,b.id LIMIT 501`;
      return { bins: bins.slice(0, 500), moreBins: bins.length > 500 };
    });
  }
  async relocate(
    stockId: string,
    input: BinRelocationInput,
    context: OrcaRlsContext,
  ) {
    this.scope(context, 'putaway.create');
    const { key, hash } = relocationCommand(
      stockId,
      context.actorScope === 'PLATFORM' ? context.platformUserId : '',
      input,
    );
    // This consumer authorizes UC-44; it never grants Manager generic inventory-update transport access.
    const inventoryContext: OrcaRlsContext = {
      ...context,
      action: 'inventory.update',
    };
    try {
      return await this.inventory.transaction(inventoryContext, async (tx) => {
        await this.role(tx);
        const initial = await this.source(tx, stockId, inventoryContext);
        await tx.$queryRaw`SELECT id FROM bin_locations WHERE warehouse_id=${context.warehouseId}::uuid AND id IN (${initial.binId}::uuid,${input.toBinId}::uuid) ORDER BY id FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM inventory_stocks WHERE id=${stockId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
        const source = await this.source(tx, stockId, inventoryContext),
          prior = await tx.relocationProof.findUnique({
            where: {
              tenantId_operationKey: {
                tenantId: source.tenantId,
                operationKey: key,
              },
            },
          });
        if (prior) {
          if (
            prior.requestHash !== hash ||
            prior.actorId !== context.platformUserId ||
            prior.sourceStockId !== source.id
          )
            throw relocationError(
              'CONFLICT',
              'Operation already used with a different physical intent.',
            );
          return this.result(prior);
        }
        if (
          source.version !== input.expectedVersion ||
          source.availableQty < input.qty
        )
          throw relocationError(
            'CONFLICT',
            'Source version or unreserved quantity changed. Reload before a new movement.',
          );
        const proof = await tx.relocationProof.create({
          data: {
            tenantId: source.tenantId,
            warehouseId: source.warehouseId,
            sourceStockId: source.id,
            toBinId: input.toBinId.toLowerCase(),
            actorId: context.platformUserId ?? '',
            expectedVersion: input.expectedVersion,
            operationKey: key,
            requestHash: hash,
            fromBinScan: input.fromBinScan,
            toBinScan: input.toBinScan,
            skuScan: input.skuScan,
            lotScan: input.lotScan,
            qty: input.qty,
            reason: input.reason,
            stockState: source.stockState,
          },
        });
        await this.inventory.move(
          {
            tenantId: source.tenantId,
            warehouseId: source.warehouseId,
            stockId: source.id,
            toBinId: input.toBinId.toLowerCase(),
            qty: input.qty,
            operationKey: key,
          },
          inventoryContext,
          tx,
        );
        return this.result(proof);
      });
    } catch (e) {
      if (e instanceof ApplicationError && e.code.startsWith('INVENTORY.'))
        throw relocationError(
          e.category === 'AUTHORIZATION' ? 'FORBIDDEN' : 'CONFLICT',
          e.message,
        );
      if (
        (e instanceof Prisma.PrismaClientKnownRequestError &&
          ['P2002', 'P2004', 'P2010', 'P2028', 'P2034'].includes(e.code)) ||
        (e instanceof Prisma.PrismaClientUnknownRequestError &&
          /PostgresError \{ code: "(?:23514|42501|55P03|40P01|40001)"/.test(
            e.message,
          ))
      )
        throw relocationError(
          'CONFLICT',
          'Stock, scans, destination ownership or reserved bin capacity changed. Preserve an uncertain operation and reload evidence.',
        );
      throw e;
    }
  }
  private result(proof: {
    id: string;
    sourceStockId: string;
    toBinId: string;
    qty: number;
    stockState: string;
    expectedVersion: number;
  }) {
    return {
      id: proof.id,
      sourceStockId: proof.sourceStockId,
      toBinId: proof.toBinId,
      qty: proof.qty,
      stockState: proof.stockState,
      sourceVersion: proof.expectedVersion + 1,
    };
  }
  private async source(
    tx: Prisma.TransactionClient,
    id: string,
    context: OrcaRlsContext,
  ) {
    const s = await tx.inventoryStock.findFirst({
      where: {
        id,
        warehouseId: context.warehouseId,
        positionKind: 'LOT_BIN',
        stockState: { in: ['SELLABLE', 'QUARANTINE'] },
      },
    });
    if (!s || !s.binId || !s.lotId)
      throw relocationError(
        'NOT_FOUND',
        'Mapped source stock is outside this assigned warehouse.',
      );
    return { ...s, binId: s.binId, lotId: s.lotId };
  }
  private async role(tx: Prisma.TransactionClient) {
    const [r] = await tx.$queryRaw<
      { allowed: boolean }[]
    >`SELECT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF']) AND public.orca_warehouse_allowed(nullif(current_setting('app.warehouse',true),'')::uuid) AS allowed`;
    if (!r?.allowed)
      throw relocationError(
        'FORBIDDEN',
        'Current assigned Manager or Staff is required.',
      );
  }
  private scope(
    context: OrcaRlsContext,
    action: 'putaway.read' | 'putaway.create',
  ) {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.tenantId !== undefined ||
      !context.warehouseId ||
      context.action !== action
    )
      throw relocationError(
        'FORBIDDEN',
        'Authenticated assigned warehouse relocation access is required.',
      );
  }
}
