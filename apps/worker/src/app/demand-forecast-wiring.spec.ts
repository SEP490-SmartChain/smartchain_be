import 'reflect-metadata';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { PrismaService } from '@orca/db';
import {
  DEMAND_FORECAST_QUEUE,
  DemandForecastWorkerModule,
} from '@orca/inventory';
import { DemandForecastProviderModule } from '@orca/platform';
import { DemandForecastModel } from '@orca/shared';

describe('demand forecast worker wiring', () => {
  it('resolves the production provider and queue without opening external connections', async () => {
    const queue = {};
    const queueToken = getQueueToken(DEMAND_FORECAST_QUEUE);
    const queueFromImporter = Symbol('forecast queue from importing module');
    const moduleRef = await Test.createTestingModule({
      imports: [
        BullModule.forRoot({ connection: { host: '127.0.0.1', port: 1 } }),
        DemandForecastWorkerModule.register(DemandForecastProviderModule),
      ],
      providers: [
        {
          provide: queueFromImporter,
          inject: [queueToken],
          useFactory: (registeredQueue: object) => registeredQueue,
        },
      ],
    })
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(queueToken)
      .useValue(queue)
      .compile();
    try {
      expect(moduleRef.get(DemandForecastModel)).toBeInstanceOf(
        DemandForecastModel,
      );
      expect(moduleRef.get(queueFromImporter)).toBe(queue);
    } finally {
      await moduleRef.close();
    }
  });
});
