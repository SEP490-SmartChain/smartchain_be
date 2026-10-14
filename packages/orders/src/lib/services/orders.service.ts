import { Injectable } from '@nestjs/common';

import { orderIntakeError } from '../domain/order-intake.errors';
import { validateOrderMoney } from '../domain/order-money';
import type {
  OrderAccepted,
  OrderIntakePrincipal,
  OrderIntakeInput,
  OrderSellerPrincipal,
} from '../domain/order-intake.types';
import { BillingFacade } from '../ports/billing-facade';
import { OrderIntakeRepository } from '../repositories/order-intake.repository';

@Injectable()
export class OrdersService {
  constructor(
    private readonly orders: OrderIntakeRepository,
    private readonly billing: BillingFacade,
  ) {}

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
    validateOrderMoney(input);
    if (!(await this.billing.canAcceptOrder(client.tenantId))) {
      throw orderIntakeError(
        'ORDERS.PAYMENT_REQUIRED',
        'BUSINESS_RULE',
        'Settle overdue charges on the payment page before submitting new orders.',
        { paymentPath: '/billing' },
      );
    }
    return this.orders.accept(client, key, input);
  }
}
