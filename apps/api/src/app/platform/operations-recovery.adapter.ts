import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PickWaveRequestService } from '@orca/allocation';
import { DispatchRepository } from '@orca/dispatch';
import { OrderLifecycleService } from '@orca/orders';
import {
  ApplicationError,
  OperationsRecoveryPort,
  type OperationsCorrectionPort,
  type OperationsAddressCorrection,
  type OperationsActor,
  type OperationsRecoveryTarget,
} from '@orca/shared';

/** Composition only: each business owner validates and prepares its own state. */
@Injectable()
export class OperationsRecoveryAdapter
  extends OperationsRecoveryPort
  implements OperationsCorrectionPort
{
  validate(input: OperationsAddressCorrection) {
    return this.orders.validateExceptionCorrection(input);
  }
  locations() {
    return this.orders.correctionLocations();
  }
  read(
    tx: Prisma.TransactionClient,
    _actor: OperationsActor,
    target: OperationsRecoveryTarget,
  ) {
    return this.orders.readExceptionCorrection(tx, target.id);
  }
  apply(
    tx: Prisma.TransactionClient,
    _actor: OperationsActor,
    target: OperationsRecoveryTarget,
    input: OperationsAddressCorrection,
    operationId: string,
  ) {
    return this.orders.correctException(tx, target.id, operationId, input);
  }
  constructor(
    private readonly orders: OrderLifecycleService,
    private readonly dispatch: DispatchRepository,
    private readonly waves: PickWaveRequestService,
  ) {
    super();
  }
  override async recover(
    tx: Prisma.TransactionClient,
    actor: OperationsActor,
    target: OperationsRecoveryTarget,
  ) {
    if (actor.actorScope !== 'PLATFORM' || actor.action !== 'exception.update')
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'OPERATIONS.FORBIDDEN',
        message: 'Ops authority required.',
      });
    switch (target.aggregateType.toLowerCase()) {
      case 'order':
        return this.orders.recoverException(tx, target.id);
      case 'packing':
      case 'shipment':
      case 'package':
      case 'fulfillment_order':
      case 'dispatch':
        return this.dispatch.recoverException(tx, target.id);
      case 'pick_wave_request':
        return this.waves.recoverException(tx, target.id);
      default:
        throw new ApplicationError({
          category: 'CONFLICT',
          code: 'OPERATIONS.RETRY_UNSUPPORTED',
          message: 'This source needs investigation by its business owner.',
        });
    }
  }
}
