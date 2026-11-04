import { PrismaService } from '@orca/db';

import { SellerActivationWorkerService } from './seller-activation-worker.service';

describe('SellerActivationWorkerService.processOne', () => {
  const queryRaw = jest.fn();
  const withSystemJobContext = jest.fn();
  let service: SellerActivationWorkerService;

  beforeEach(() => {
    jest.resetAllMocks();
    withSystemJobContext.mockImplementation(
      async (
        _job: string,
        _action: string,
        work: (tx: { $queryRaw: typeof queryRaw }) => Promise<unknown>,
      ) => work({ $queryRaw: queryRaw }),
    );
    service = new SellerActivationWorkerService({
      withSystemJobContext,
    } as unknown as PrismaService);
  });

  it.each(['IDLE', 'ACTIVATED', 'ALREADY_ACTIVE', 'WAITING'])(
    'returns %s from the SQL activation function under the activation job',
    async (status) => {
      queryRaw.mockResolvedValue([{ result: { status } }]);

      await expect(service.processOne()).resolves.toBe(status);

      expect(withSystemJobContext).toHaveBeenCalledWith(
        'commercial_activation',
        'outbox.update',
        expect.any(Function),
        { jobId: 'seller-activation' },
      );
    },
  );

  it('rejects with COMMERCIAL.ACTIVATION_RESULT_INVALID on an unknown result', async () => {
    queryRaw.mockResolvedValue([{ result: { status: 'ACTIVE_NOW' } }]);

    await expect(service.processOne()).rejects.toMatchObject({
      code: 'COMMERCIAL.ACTIVATION_RESULT_INVALID',
    });
  });

  it('rejects when the function returns no row', async () => {
    queryRaw.mockResolvedValue([]);

    await expect(service.processOne()).rejects.toMatchObject({
      code: 'COMMERCIAL.ACTIVATION_RESULT_INVALID',
    });
  });
});
