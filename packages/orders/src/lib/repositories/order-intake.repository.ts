import type {
  OrderAccepted,
  OrderChannelPrincipal,
  OrderIntakeInput,
} from '../domain/order-intake.types';

export abstract class OrderIntakeRepository {
  abstract accept(
    client: OrderChannelPrincipal,
    key: string,
    input: OrderIntakeInput,
  ): Promise<OrderAccepted>;
}
