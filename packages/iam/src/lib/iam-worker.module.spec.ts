import 'reflect-metadata';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { PrismaService } from '@smartchain/db';

import { IamWorkerModule } from './iam-worker.module';
import { TenantOutboxConsumerService } from './services/tenant-outbox-consumer.service';

describe('IamWorkerModule', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [
            () => ({
              PASSWORD_RESET_SECRET:
                '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
              AUTH_WEB_ORIGIN: 'http://localhost:2324',
            }),
          ],
        }),
        IamWorkerModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue({
        $connect: jest.fn(),
        $disconnect: jest.fn(),
        outboxEvent: {
          findMany: jest.fn().mockResolvedValue([]),
          update: jest.fn(),
        },
      })
      .compile();
  });

  afterAll(async () => {
    if (moduleRef) {
      await moduleRef.close();
    }
  });

  it('compiles and wires TenantOutboxConsumerService', () => {
    const consumer = moduleRef.get<TenantOutboxConsumerService>(
      TenantOutboxConsumerService,
    );
    expect(consumer).toBeDefined();
    expect(typeof consumer.processPendingEvents).toBe('function');
  });
});
