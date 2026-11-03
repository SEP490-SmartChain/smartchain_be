import 'reflect-metadata';

import { ConfigService } from '@nestjs/config';

import { PrismaService } from '@orca/db';

import { ChannelStockPublisher } from './channel-stock-publisher';

describe('ChannelStockPublisher', () => {
  const queryRaw = jest.fn();
  const withSystemJobContext = jest.fn();
  let settings: Record<string, string | undefined>;
  let publisher: ChannelStockPublisher;

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useRealTimers();
    settings = {};
    withSystemJobContext.mockImplementation(
      async (
        _job: string,
        _action: string,
        work: (tx: { $queryRaw: typeof queryRaw }) => Promise<unknown>,
      ) => work({ $queryRaw: queryRaw }),
    );
    publisher = new ChannelStockPublisher(
      { withSystemJobContext } as unknown as PrismaService,
      { get: (key: string) => settings[key] } as unknown as ConfigService,
    );
  });

  afterEach(() => publisher.onModuleDestroy());

  it('publishes in bounded batches until a batch is not full', async () => {
    queryRaw
      .mockResolvedValueOnce([{ published: 500 }])
      .mockResolvedValueOnce([{ published: 12 }]);
    const now = new Date('2026-10-22T03:00:00.000Z');

    await expect(publisher.publish(now)).resolves.toBe(512);

    expect(withSystemJobContext).toHaveBeenCalledTimes(2);
    expect(withSystemJobContext.mock.calls[0]?.slice(0, 2)).toEqual([
      'channel_stock_sync',
      'outbox.update',
    ]);
    expect(queryRaw.mock.calls[0]?.slice(1)).toEqual([now, 500]);
  });

  it('stops after one empty batch', async () => {
    queryRaw.mockResolvedValueOnce([{ published: 0 }]);

    await expect(publisher.publish(new Date())).resolves.toBe(0);

    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('keeps running after a database failure without throwing from the timer', async () => {
    queryRaw.mockRejectedValueOnce(new Error('connection lost'));

    await expect(publisher.tick(new Date())).resolves.toBeUndefined();

    queryRaw.mockResolvedValueOnce([{ published: 1 }]);
    await expect(publisher.publish(new Date())).resolves.toBe(1);
  });

  it('does not schedule anything unless explicitly enabled', () => {
    const setIntervalSpy = jest.spyOn(global, 'setInterval');

    publisher.onModuleInit();

    expect(setIntervalSpy).not.toHaveBeenCalled();
    setIntervalSpy.mockRestore();
  });
});
