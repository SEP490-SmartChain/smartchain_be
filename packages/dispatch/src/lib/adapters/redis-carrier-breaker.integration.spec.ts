import { ConfigService } from '@nestjs/config';
import { RedisCarrierBreaker } from './redis-carrier-breaker';
const run = process.env['DISPATCH_BREAKER_TEST_REDIS_URL']
  ? describe
  : describe.skip;
run('Real Redis atomic breaker', () => {
  let breaker: RedisCarrierBreaker;
  let now = Date.now();
  const id = '00005030-0000-4000-8000-000000000001';
  beforeAll(() => {
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    breaker = new RedisCarrierBreaker(
      new ConfigService({
        REDIS_URL: process.env['DISPATCH_BREAKER_TEST_REDIS_URL'],
        DISPATCH_BREAKER_THRESHOLD: 1,
        DISPATCH_BREAKER_OPEN_MS: 1000,
      }),
    );
  });
  afterAll(async () => {
    await breaker.onModuleDestroy();
    jest.restoreAllMocks();
  });
  it('opens on threshold, separates environments, and permits only one recovery probe across callers', async () => {
    const closed = await breaker.acquire(id, 'SANDBOX');
    await breaker.report(id, 'SANDBOX', closed, false);
    expect((await breaker.acquire(id, 'SANDBOX')).allowed).toBe(false);
    expect((await breaker.acquire(id, 'PRODUCTION')).state).toBe('CLOSED');
    now += 1001;
    const permits = await Promise.all(
      Array.from({ length: 30 }, () => breaker.acquire(id, 'SANDBOX')),
    );
    expect(permits.filter((p) => p.allowed)).toHaveLength(1);
    const probe = permits.find((p) => p.allowed);
    if (!probe) throw new Error('No recovery probe');
    await breaker.report(id, 'SANDBOX', closed, true);
    expect((await breaker.read(id, 'SANDBOX')).state).toBe('HALF_OPEN');
    await breaker.report(id, 'SANDBOX', probe, true);
    expect((await breaker.read(id, 'SANDBOX')).state).toBe('CLOSED');
  });
  it('never expires an open breaker to CLOSED without a successful probe', async () => {
    const permit = await breaker.acquire(id, 'SANDBOX');
    await breaker.report(id, 'SANDBOX', permit, false);
    now += 1000000;
    expect((await breaker.read(id, 'SANDBOX')).state).toBe('HALF_OPEN');
  });
  it('fails closed when Redis is disconnected', async () => {
    await breaker.onModuleDestroy();
    await expect(breaker.acquire(id, 'SANDBOX')).rejects.toMatchObject({
      code: 'DISPATCH.BREAKER_UNAVAILABLE',
    });
  });
});
