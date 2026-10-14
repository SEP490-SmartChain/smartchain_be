import type {
  OrderAccepted,
  OrderIntakePrincipal,
  OrderIntakeInput,
  OrderSellerPrincipal,
} from '../domain/order-intake.types';

export abstract class OrderIntakeRepository {
  abstract findReplay(
    client: OrderSellerPrincipal,
    key: string,
    input: OrderIntakeInput,
  ): Promise<OrderAccepted | null>;
  abstract accept(
    client: OrderIntakePrincipal,
    key: string,
    input: OrderIntakeInput,
  ): Promise<OrderAccepted>;
}
