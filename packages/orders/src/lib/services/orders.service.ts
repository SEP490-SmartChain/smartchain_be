import { Injectable } from '@nestjs/common';

import { orderIntakeError } from '../domain/order-intake.errors';
import { validateOrderMoney } from '../domain/order-money';
import type {
  OrderAccepted,
  OrderIntakePrincipal,
  OrderIntakeInput,
  OrderSellerPrincipal,
} from '../domain/order-intake.types';
import { OrderIntakeRepository } from '../repositories/order-intake.repository';

@Injectable()
export class OrdersService {
  constructor(private readonly orders: OrderIntakeRepository) {}

  findReplay(
    client: OrderSellerPrincipal,
    key: string,
    input: OrderIntakeInput,
  ): Promise<OrderAccepted | null> {
    return this.orders.findReplay(client, key, input);
  }

  async ingest(
    client: OrderIntakePrincipal,
    key: string | undefined,
    input: OrderIntakeInput,
  ): Promise<OrderAccepted> {
    if (typeof key !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(key)) {
      throw orderIntakeError(
        'ORDERS.INVALID_IDEMPOTENCY_KEY',
        'VALIDATION',
        'Supply X-Idempotency-Key (1–128 ASCII letters, digits, dot, underscore or hyphen).',
      );
    }
    if (
      input.excelShipPolicy &&
      (!('actorScope' in client) || !/^excel\.[a-f0-9]{64}$/.test(key))
    )
      throw orderIntakeError(
        'ORDERS.INVALID_PAYMENT_BREAKDOWN',
        'VALIDATION',
        'The shipping policy requires the detailed Excel intake.',
      );
    validateOrderMoney(input);
    return this.orders.accept(client, key, input);
  }
}
