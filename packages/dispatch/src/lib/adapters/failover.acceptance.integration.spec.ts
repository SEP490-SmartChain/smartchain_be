import { ConfigService } from '@nestjs/config';
import { DeploymentEnvironment } from '@prisma/client';
import axios from 'axios';
import { AxiosCarrierBookingHttpClient } from './axios-carrier-booking.client';
import { Mock3plCarrierBookingClient } from './mock3pl-carrier-booking.client';
import { RedisCarrierBreaker } from './redis-carrier-breaker';
import { retryDelayMs } from '../domain/dispatch-state';
import type {
  CarrierBookingAccount,
  PackedCarrierParcel,
} from '../ports/carrier-booking.client';

/**
 * SS-1253 acceptance at component level: real `apps/mock3pl` simulator + real Redis
 * breaker + production adapter. Mirrors DispatchService's create → report → CIRCUIT_OPEN
 * → next candidate path without PostgreSQL. Run only against disposable services:
 * DISPATCH_ACCEPTANCE_MOCK3PL_URL, DISPATCH_ACCEPTANCE_MOCK3PL_TOKEN,
 * DISPATCH_BREAKER_TEST_REDIS_URL.
 */
const url = process.env['DISPATCH_ACCEPTANCE_MOCK3PL_URL'];
const token = process.env['DISPATCH_ACCEPTANCE_MOCK3PL_TOKEN'];
const redis = process.env['DISPATCH_BREAKER_TEST_REDIS_URL'];
const run = url && token && redis ? describe : describe.skip;

run('Failover acceptance: GHTK 100% error → breaker OPEN → VTP', () => {
  const scenario = `s5-acceptance-${Date.now()}`;
  const threshold = 3;
  let breaker: RedisCarrierBreaker;
  let client: Mock3plCarrierBookingClient;
  const ghtk: CarrierBookingAccount = {
    carrier: 'GHTK',
    environment: DeploymentEnvironment.SANDBOX,
    baseUrl: 'https://services-staging.ghtklab.com',
    apiToken: 'acceptance-ghtk',
  };
  const vtp: CarrierBookingAccount = {
    carrier: 'VIETTEL_POST',
    environment: DeploymentEnvironment.SANDBOX,
    baseUrl: 'https://vtp.invalid',
    apiToken: 'acceptance-vtp',
  };
  const ids = {
    GHTK: '00005040-0000-4000-8000-000000000001',
    VIETTEL_POST: '00005040-0000-4000-8000-000000000002',
  };
  const control = { headers: { 'x-mock-token': token } };
  const parcel = (ref: string): PackedCarrierParcel => ({
    reference: ref,
    status: 'PACKED',
    contentsVerified: true,
    weightG: 800,
    lengthCm: 20,
    widthCm: 15,
    heightCm: 10,
    codVnd: '230000',
    declaredValueVnd: '0',
    content: 'ORCA parcel',
    serviceCode: 'road',
    sender: {
      name: 'S',
      phone: '0900000000',
      address: 'A',
      province: 'P',
      ward: 'W',
      newAddress: true,
    },
    recipient: {
      name: 'R',
      phone: '0900000001',
      address: 'B',
      province: 'P',
      ward: 'W',
      newAddress: true,
    },
  });

  beforeAll(async () => {
    breaker = new RedisCarrierBreaker(
      new ConfigService({
        REDIS_URL: redis,
        DISPATCH_BREAKER_THRESHOLD: threshold,
        DISPATCH_BREAKER_WINDOW_MS: 60000,
        DISPATCH_BREAKER_OPEN_MS: 60000,
      }),
    );
    client = new Mock3plCarrierBookingClient(
      new AxiosCarrierBookingHttpClient(),
      new ConfigService({
        DISPATCH_MOCK3PL_URL: url,
        DISPATCH_MOCK3PL_TOKEN: token,
        DISPATCH_MOCK3PL_SCENARIO: scenario,
      }),
    );
    // Demo control: GHTK rejects every create; VTP healthy.
    await axios.put(
      `${url}/v1/carriers/GHTK/profile`,
      { errorRate: 1 },
      { ...control, params: { scenarioId: scenario } },
    );
  });
  afterAll(async () => {
    await axios.post(`${url}/v1/reset`, { scenarioId: scenario }, control);
    await breaker.onModuleDestroy();
  });

  it('opens the GHTK breaker, books on VTP, and never creates a GHTK label', async () => {
    const outcomes: string[] = [];
    const booked: Record<
      string,
      { trackingNumber: string; chargedFeeVnd?: string }
    > = {};
    for (let i = 0; i < threshold + 2; i++) {
      const ref = `s5-pkg-${i}`;
      // Candidate chain: GHTK first (rule/default), VTP fallback — same as DispatchService.
      for (const [account, id] of [
        [ghtk, ids.GHTK],
        [vtp, ids.VIETTEL_POST],
      ] as const) {
        const permit = await breaker.acquire(id, 'SANDBOX');
        if (!permit.allowed) {
          outcomes.push(`${ref}:${account.carrier}:CIRCUIT_OPEN`);
          continue;
        }
        try {
          const waybill = await client.create(account, parcel(ref));
          await breaker.report(id, 'SANDBOX', permit, true);
          booked[ref] = waybill;
          outcomes.push(`${ref}:${account.carrier}:BOOKED`);
          break;
        } catch (error) {
          await breaker.report(id, 'SANDBOX', permit, false);
          outcomes.push(
            `${ref}:${account.carrier}:${(error as { code?: string }).code}`,
          );
        }
      }
    }
    // Breaker opened after `threshold` real rejections; later parcels skip GHTK HTTP.
    expect(
      outcomes.filter((o) => o.endsWith('GHTK:DISPATCH.CARRIER_UNAVAILABLE')),
    ).toHaveLength(threshold);
    expect(
      outcomes.filter((o) => o.endsWith('GHTK:CIRCUIT_OPEN')),
    ).toHaveLength(2);
    expect((await breaker.read(ids.GHTK, 'SANDBOX')).state).toBe('OPEN');
    // Every parcel was booked exactly once, on VTP.
    expect(Object.keys(booked)).toHaveLength(threshold + 2);
    expect(
      Object.values(booked).every((w) =>
        w.trackingNumber.startsWith('VIETTEL_POST-'),
      ),
    ).toBe(true);
    // BR-58 evidence: GHTK has no label for any reference; VTP lookup returns the same waybill.
    for (const [ref, waybill] of Object.entries(booked)) {
      await expect(client.resolve(ghtk, ref)).resolves.toMatchObject({
        kind: 'ABSENT',
      });
      await expect(client.resolve(vtp, ref)).resolves.toEqual({
        kind: 'FOUND',
        trackingNumber: waybill.trackingNumber,
        chargedFeeVnd: waybill.chargedFeeVnd,
      });
      const pdf = await client.label(vtp, waybill.trackingNumber);
      expect(Buffer.from(pdf).subarray(0, 5).toString()).toBe('%PDF-');
    }
    // Retry schedule used by the worker before a breaker trip: 2s/4s/8s + bounded jitter.
    expect([0, 1, 2].map((n) => retryDelayMs(n, 0))).toEqual([
      2000, 4000, 8000,
    ]);
  });
  it('Sprint6 cancels the exact simulator booking over HTTP and safely replays cancellation', async () => {
    const reference = 's6-cancel-' + Date.now();
    const booked = await client.create(vtp, parcel(reference));
    await expect(client.resolve(vtp, reference)).resolves.toEqual({
      kind: 'FOUND',
      trackingNumber: booked.trackingNumber,
      chargedFeeVnd: booked.chargedFeeVnd,
    });
    await expect(
      client.cancel(vtp, booked.trackingNumber, reference + '-wrong'),
    ).rejects.toThrow();
    await expect(client.resolve(vtp, reference)).resolves.toEqual({
      kind: 'FOUND',
      trackingNumber: booked.trackingNumber,
      chargedFeeVnd: booked.chargedFeeVnd,
    });
    await expect(
      client.cancel(vtp, booked.trackingNumber, reference),
    ).resolves.toBeUndefined();
    await expect(
      client.cancel(vtp, booked.trackingNumber, reference),
    ).resolves.toBeUndefined();
  });
});
