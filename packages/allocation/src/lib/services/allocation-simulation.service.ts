import { Injectable } from '@nestjs/common';
import { isAllocatable, planFefo } from '@orca/inventory';
import {
  AllocationSimulationPort,
  invalidSimulationInput,
  simulationArray,
  simulationBoolean,
  simulationDate,
  simulationInteger,
  simulationMoney,
  simulationObject,
  simulationText,
  simulationUnique,
  type AllocationSimulationProjection,
  type SimulationStrategy,
} from '@orca/shared';

import {
  allocationOptions,
  planWarehouses,
  splitCod,
} from '../domain/allocation-plan';

function parseInput(input: unknown) {
  const value = simulationObject(input, [
    'asOf',
    'destinationProvince',
    'destinationRegion',
    'items',
    'warehouses',
    'stock',
    'codVnd',
    'buyerFreightVnd',
    'splitPenaltyVnd',
    'expiryRiskVndPerUnitDay',
  ]);
  const asOf = simulationDate(value['asOf']);
  const items = simulationArray(value['items'], 50).map((entry) => {
    const row = simulationObject(entry, [
      'productId',
      'qty',
      'unitValueVnd',
      'trackExpiry',
      'minOutboundDays',
      'active',
    ]);
    return {
      id: simulationText(row['productId']),
      productId: simulationText(row['productId']),
      qty: simulationInteger(row['qty'], 1),
      unitValueVnd: simulationMoney(row['unitValueVnd']),
      trackExpiry: simulationBoolean(row['trackExpiry']),
      minOutboundDays: simulationInteger(row['minOutboundDays'], 0, 3650),
      active: simulationBoolean(row['active']),
    };
  });
  if (!items.length) invalidSimulationInput();
  simulationUnique(items.map((row) => row.productId));
  const warehouses = simulationArray(value['warehouses'], 20).map((entry) => {
    const row = simulationObject(entry, [
      'id',
      'province',
      'region',
      'eligible',
      'estimatedFreightVnd',
    ]);
    return {
      id: simulationText(row['id']),
      province: simulationText(row['province']),
      region: simulationText(row['region']),
      eligible: simulationBoolean(row['eligible']),
      estimatedFreightVnd:
        row['estimatedFreightVnd'] === null
          ? null
          : simulationMoney(row['estimatedFreightVnd']),
    };
  });
  simulationUnique(warehouses.map((row) => row.id));
  const stock = simulationArray(value['stock'], 200).map((entry) => {
    const row = simulationObject(entry, [
      'id',
      'warehouseId',
      'productId',
      'lotId',
      'binId',
      'availableQty',
      'expiresOn',
      'receivedOn',
      'lotStatus',
      'stockState',
      'activePosition',
      'storageZone',
    ]);
    const item = items.find((item) => item.productId === row['productId']);
    const warehouse = warehouses.find(
      (warehouse) => warehouse.id === row['warehouseId'],
    );
    if (!item || !warehouse) return invalidSimulationInput();
    const lotStatus = simulationText(row['lotStatus']);
    const stockState = simulationText(row['stockState']);
    if (
      ![
        'SELLABLE',
        'NEAR_EXPIRY',
        'NEAR_EXPIRY_LOCKED',
        'EXPIRED',
        'RECALLED',
        'QUARANTINE',
      ].includes(lotStatus) ||
      !['SELLABLE', 'QUARANTINE', 'RECEIVING'].includes(stockState)
    )
      return invalidSimulationInput();
    const receivedOn = simulationDate(row['receivedOn']);
    if (receivedOn > asOf) return invalidSimulationInput();
    return {
      id: simulationText(row['id']),
      warehouseId: warehouse.id,
      productId: item.productId,
      lotId: simulationText(row['lotId']),
      binId: simulationText(row['binId']),
      availableQty: simulationInteger(row['availableQty']),
      expiresOn:
        row['expiresOn'] === null ? null : simulationDate(row['expiresOn']),
      firstReceivedAt: new Date(receivedOn),
      lotStatus,
      stockState,
      activePosition:
        simulationBoolean(row['activePosition']) &&
        item.active &&
        warehouse.eligible,
      storageZone: simulationBoolean(row['storageZone']),
      trackExpiry: item.trackExpiry,
      minOutboundDays: item.minOutboundDays,
      localDate: asOf,
    };
  });
  simulationUnique(stock.map((row) => row.id));
  simulationUnique(
    stock.map((row) =>
      JSON.stringify([row.warehouseId, row.productId, row.lotId, row.binId]),
    ),
  );
  for (const row of stock) {
    if (
      stock.some(
        (other) =>
          other.lotId === row.lotId &&
          (other.productId !== row.productId ||
            other.expiresOn !== row.expiresOn ||
            other.lotStatus !== row.lotStatus),
      )
    )
      invalidSimulationInput();
  }
  const codVnd = simulationMoney(value['codVnd']);
  const buyerFreightVnd = simulationMoney(value['buyerFreightVnd']);
  const merchandise = items.reduce(
    (sum, row) => sum + BigInt(row.unitValueVnd) * BigInt(row.qty),
    0n,
  );
  if (
    BigInt(buyerFreightVnd) > BigInt(codVnd) ||
    (merchandise === 0n && BigInt(codVnd) > BigInt(buyerFreightVnd))
  )
    invalidSimulationInput();
  return {
    asOf,
    items,
    warehouses,
    stock,
    codVnd,
    buyerFreightVnd,
    destinationProvince: simulationText(value['destinationProvince']),
    destinationRegion: simulationText(value['destinationRegion']),
    splitPenaltyVnd: simulationMoney(value['splitPenaltyVnd']),
    expiryRiskVndPerUnitDay: simulationMoney(value['expiryRiskVndPerUnitDay']),
  };
}

/** Reuses the operational subset/COD/FEFO algorithms against explicit mock snapshots only. */
@Injectable()
export class AllocationSimulationService extends AllocationSimulationPort {
  override preview(
    input: unknown,
    strategy: SimulationStrategy,
  ): AllocationSimulationProjection {
    const value = parseInput(input);
    const eligibleStock = value.stock.filter(isAllocatable);
    const candidates = value.warehouses
      .map((warehouse) => {
        const rows = eligibleStock.filter(
          (row) => row.warehouseId === warehouse.id,
        );
        const dates = rows.flatMap((row) =>
          row.expiresOn ? [Date.parse(row.expiresOn)] : [],
        );
        return {
          id: warehouse.id,
          eligible: warehouse.eligible,
          proximity:
            warehouse.province === value.destinationProvince
              ? 0
              : warehouse.region === value.destinationRegion
                ? 1
                : 2,
          expiry: dates.length ? Math.min(...dates) : Infinity,
          stock: Object.fromEntries(
            value.items.map((item) => [
              item.productId,
              rows
                .filter((row) => row.productId === item.productId)
                .reduce((sum, row) => sum + row.availableQty, 0),
            ]),
          ),
          estimatedFreightVnd: warehouse.estimatedFreightVnd,
        };
      })
      .sort(
        (a, b) =>
          (strategy === 'EXPIRY_FIRST' ? a.expiry - b.expiry : 0) ||
          a.proximity - b.proximity ||
          a.id.localeCompare(b.id),
      );
    const supplies = candidates
      .filter((row) => row.eligible)
      .map((row, rank) => ({ ...row, rank }));
    let plan = planWarehouses(value.items, supplies);
    let estimatedTotalVnd: string | null = null;
    let reason =
      plan.status === 'ALLOCATED'
        ? strategy
        : plan.status === 'BACKORDER'
          ? 'INSUFFICIENT_ELIGIBLE_STOCK'
          : 'PARCEL_LIMIT';
    if (plan.status === 'ALLOCATED' && strategy === 'TOTAL_COST') {
      let winner: { parcels: typeof plan.parcels; total: bigint } | undefined;
      for (const parcels of allocationOptions(value.items, supplies)) {
        let total = BigInt(value.splitPenaltyVnd) * BigInt(parcels.length - 1);
        let complete = true;
        for (const parcel of parcels) {
          const candidate = candidates.find(
            (row) => row.id === parcel.warehouseId,
          );
          if (!candidate || candidate.estimatedFreightVnd === null) {
            complete = false;
            break;
          }
          const days = Number.isFinite(candidate.expiry)
            ? Math.max(
                0,
                Math.ceil(
                  (candidate.expiry - Date.parse(value.asOf)) / 86_400_000,
                ),
              )
            : 30;
          const qty = parcel.lines.reduce((sum, row) => sum + row.qty, 0);
          total +=
            BigInt(candidate.estimatedFreightVnd) +
            BigInt(Math.max(0, 30 - days)) *
              BigInt(qty) *
              BigInt(value.expiryRiskVndPerUnitDay);
        }
        if (complete && (!winner || total < winner.total))
          winner = { parcels, total };
      }
      if (winner) {
        plan = { status: 'ALLOCATED', parcels: winner.parcels };
        estimatedTotalVnd = winner.total.toString();
      } else {
        plan = { status: 'MANUAL_REVIEW', parcels: [] };
        reason = 'ALLOCATION_COST_INPUT_REQUIRED';
      }
    }
    const values = plan.parcels.map((parcel) =>
      parcel.lines
        .reduce(
          (sum, line) =>
            sum +
            BigInt(
              value.items.find((item) => item.productId === line.productId)
                ?.unitValueVnd ?? '0',
            ) *
              BigInt(line.qty),
          0n,
        )
        .toString(),
    );
    const cod = values.length
      ? splitCod(value.codVnd, value.buyerFreightVnd, values)
      : [];
    return {
      basis: 'SIMULATED_INPUT',
      strategy,
      status: plan.status === 'ALLOCATED' ? 'PLANNED' : plan.status,
      reason,
      candidates: candidates.map((row) => ({
        warehouseId: row.id,
        proximity: row.proximity,
        eligible: row.eligible,
        stock: row.stock,
      })),
      lots: value.stock.map((row) => ({
        stockId: row.id,
        warehouseId: row.warehouseId,
        lotId: row.lotId,
        eligible: isAllocatable(row),
      })),
      parcels: plan.parcels.map((parcel, index) => ({
        warehouseId: parcel.warehouseId,
        codVnd: cod[index] ?? '0',
        lines: parcel.lines.map((line) => ({
          productId: line.productId,
          qty: line.qty,
          lots: planFefo(
            eligibleStock.filter(
              (row) =>
                row.warehouseId === parcel.warehouseId &&
                row.productId === line.productId,
            ),
            line.qty,
            value.items.find((item) => item.productId === line.productId)
              ?.trackExpiry ?? false,
          ).map((row) => ({
            stockId: row.id,
            lotId: row.lotId,
            binId: row.binId,
            qty: row.qty,
          })),
        })),
      })),
      estimatedTotalVnd,
      globalOptimum: false,
    };
  }
}
