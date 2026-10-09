import { Injectable } from '@nestjs/common';

import { ApplicationError } from '@smartchain/shared';

import {
  InventoryFacade,
  type ReservedLot,
  type StockEffect,
} from '../domain/inventory-facade.types';

/** SS-1119 contract stub: never returns invented stock or successful mutations. */
@Injectable()
export class UnavailableInventoryFacade extends InventoryFacade {
  override async transaction<T>(): Promise<T> {
    return this.unavailable();
  }
  override async receive(): Promise<readonly StockEffect[]> {
    return this.unavailable();
  }
  override async move(): Promise<readonly StockEffect[]> {
    return this.unavailable();
  }
  override async adjust(): Promise<readonly StockEffect[]> {
    return this.unavailable();
  }
  override async reserveFefo(): Promise<readonly ReservedLot[]> {
    return this.unavailable();
  }
  override async consume(): Promise<readonly StockEffect[]> {
    return this.unavailable();
  }
  override async release(): Promise<readonly StockEffect[]> {
    return this.unavailable();
  }

  private unavailable(): never {
    throw new ApplicationError({
      category: 'DEPENDENCY_UNAVAILABLE',
      code: 'INVENTORY.NOT_READY',
      message: 'Inventory execution is not available yet.',
      retryable: false,
    });
  }
}
