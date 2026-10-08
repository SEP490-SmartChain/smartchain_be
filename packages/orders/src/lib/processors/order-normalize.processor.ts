import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';

import {
  ORDER_NORMALIZE_QUEUE,
  type NormalizeOrderJob,
} from '../domain/order-intake.types';
import { OrderNormalizerService } from '../services/order-normalizer.service';

@Processor(ORDER_NORMALIZE_QUEUE)
export class OrderNormalizeProcessor extends WorkerHost {
  constructor(private readonly normalizer: OrderNormalizerService) {
    super();
  }

  override async process(job: Job<NormalizeOrderJob>): Promise<void> {
    const data = job.data;
    const uuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (
      !data ||
      ![data.orderId, data.tenantId, data.eventId].every(
        (value) => typeof value === 'string' && uuid.test(value),
      )
    ) {
      throw new UnrecoverableError('Invalid order normalization job');
    }
    await this.normalizer.normalize(data);
  }
}
