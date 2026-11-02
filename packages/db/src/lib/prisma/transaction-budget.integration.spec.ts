import { PrismaService } from './prisma.service';

const url = process.env['ORCA_TRANSACTION_TEST_URL'];
const integration = url ? describe : describe.skip;
integration('Prisma transaction budget (disposable PostgreSQL)', () => {
  let db: PrismaService;
  beforeAll(() => {
    if (
      !url ||
      new URL(url).pathname !== '/orca_transaction_test' ||
      new URL(url).hostname !== '127.0.0.1'
    )
      throw new Error('Disposable local database required');
    db = new PrismaService({ datasources: { db: { url } } });
  });
  afterAll(async () => {
    await db?.$disconnect();
  });
  it('finishes an atomic database-only operation that exceeds the old five-second default', async () => {
    const result = await db.withTenant(
      '00000000-0000-4000-8000-000000000001',
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM pg_sleep(6)`;
        return tx.$queryRaw`SELECT current_setting('app.current_tenant') AS tenant`;
      },
    );
    expect(result).toEqual([
      { tenant: '00000000-0000-4000-8000-000000000001' },
    ]);
  }, 20000);
  it('still enforces an explicitly shorter budget without retrying the callback', async () => {
    const limited = new PrismaService({
      datasources: { db: { url } },
      transactionOptions: { timeout: 1000 },
    });
    let attempts = 0;
    try {
      await expect(
        limited.withTenant(
          '00000000-0000-4000-8000-000000000001',
          async (tx) => {
            attempts++;
            await tx.$queryRaw`SELECT 1 FROM pg_sleep(2)`;
            return tx.$queryRaw`SELECT 1`;
          },
        ),
      ).rejects.toMatchObject({
        code: 'DATABASE.TRANSACTION_UNAVAILABLE',
        retryable: true,
      });
      expect(attempts).toBe(1);
    } finally {
      await limited.$disconnect();
    }
  }, 10000);
});
