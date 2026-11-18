import 'reflect-metadata';

import type { OrcaPlatformRlsContext, PrismaService } from '@orca/db';

import { TariffRepository } from './tariff.repository';

describe('TariffRepository.close', () => {
  it('refuses to close the system API pricing reference without writing evidence or a new end date', async () => {
    const tx = {
      $executeRaw: jest.fn(async () => 1),
      sellerFreightTariffVersion: {
        findFirst: jest.fn(async () => ({
          code: 'CARRIER_API',
          status: 'PUBLISHED',
          revision: 1,
        })),
        update: jest.fn(),
      },
      outboxEvent: { createMany: jest.fn() },
    };
    const db = {
      withOrcaContext: async (
        _context: unknown,
        work: (transaction: typeof tx) => Promise<unknown>,
      ) => work(tx),
    };
    const repository = new TariffRepository(db as unknown as PrismaService);
    const context: OrcaPlatformRlsContext = {
      actorScope: 'PLATFORM',
      platformUserId: '00000000-0000-4000-8000-000000000001',
      action: 'tariff.update',
    };

    await expect(
      repository.close(
        context,
        'sell',
        '00000000-0000-4000-8000-000000000002',
        1,
        null,
        '2099-01-01T00:00:00Z',
      ),
    ).rejects.toMatchObject({ code: 'RATING.SYSTEM_TARIFF_MANAGED' });

    expect(tx.sellerFreightTariffVersion.update).not.toHaveBeenCalled();
    expect(tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });
});
