import type {
  OrcaPlatformRlsContext,
  OrcaSystemRlsContext,
  PrismaService,
} from '@orca/db';

import type { CarrierEndpointResolver } from '../adapters/carrier-endpoint.resolver';
import type { CredentialCrypto } from '../adapters/credential-crypto';
import type {
  CarrierPingHttpClient,
  CarrierPingHttpRequest,
  CarrierPingHttpResponse,
} from '../ports/carrier-ping-http.client';

import {
  CarrierRateQuoteService,
  ghtkEtaByTransport,
} from './carrier-rate-quote.service';

const slot = (date: string, shift: number, to: string) => ({
  date,
  work_shift: shift,
  time_to: to,
});

describe('ghtkEtaByTransport', () => {
  it('takes the earliest delivery slot end per transport, read as Vietnam time', () => {
    const eta = ghtkEtaByTransport({
      success: true,
      data: {
        road: {
          deliver: [
            slot('2026-11-16', 2, '2026-11-16 18:00:00'),
            slot('2026-11-14', 1, '2026-11-14 12:00:00'),
          ],
        },
        fly: { deliver: [slot('2026-11-13', 1, '2026-11-13 12:00:00')] },
      },
    });
    expect(eta.get('road')).toBe(Date.parse('2026-11-14T12:00:00+07:00'));
    expect(eta.get('fly')).toBe(Date.parse('2026-11-13T12:00:00+07:00'));
  });

  it('falls back to the end of the slot date and ignores unreadable slots', () => {
    const eta = ghtkEtaByTransport({
      success: true,
      data: {
        road: {
          deliver: [{ date: '2026-11-14', work_shift: 1 }, { date: 'soon' }],
        },
      },
    });
    expect(eta.get('road')).toBe(Date.parse('2026-11-14T23:59:59+07:00'));
  });

  it('returns nothing for a failed response or a transport GHTK does not run', () => {
    expect(ghtkEtaByTransport({ success: false, data: null }).size).toBe(0);
    expect(
      ghtkEtaByTransport({
        success: true,
        data: { road: { deliver: [] } },
      }).has('fly'),
    ).toBe(false);
  });
});

describe('CarrierRateQuoteService GHTK delivery estimate', () => {
  type EtaLookup = (
    accountId: string,
    baseUrl: string,
    headers: Readonly<Record<string, string>>,
    route: Readonly<Record<string, string>>,
  ) => Promise<ReadonlyMap<string, number>>;

  const route = {
    pick_province: 'Thành phố Hà Nội',
    pick_ward: 'Phường Ba Đình',
    customer_province: 'Thành phố Hồ Chí Minh',
    customer_ward: 'Phường Thủ Dầu Một',
  };

  function setup(
    respond: (input: CarrierPingHttpRequest) => CarrierPingHttpResponse,
  ) {
    const calls: CarrierPingHttpRequest[] = [];
    const http: CarrierPingHttpClient = {
      request: async (input) => {
        calls.push(input);
        return respond(input);
      },
    };
    const service = new CarrierRateQuoteService(
      {} as PrismaService,
      {} as CredentialCrypto,
      {} as CarrierEndpointResolver,
      http,
    );
    const lookup = (service as unknown as { ghtkEta: EtaLookup }).ghtkEta.bind(
      service,
    );
    return { calls, lookup };
  }

  const ok = (input: CarrierPingHttpRequest): CarrierPingHttpResponse =>
    input.url.endsWith('/pick-time')
      ? {
          status: 200,
          data: {
            success: true,
            data: {
              express: {
                pick_up: [slot('2026-11-12', 1, '2026-11-12 12:00:00')],
              },
            },
          },
        }
      : {
          status: 200,
          data: {
            success: true,
            data: {
              road: { deliver: [slot('2026-11-14', 1, '2026-11-14 12:00:00')] },
            },
          },
        };

  it('uses the earliest pickup shift for the delivery lookup and sends no district', async () => {
    const { calls, lookup } = setup(ok);
    const eta = await lookup('acc', 'https://ghtk.test', { Token: 't' }, route);
    expect(eta.get('road')).toBe(Date.parse('2026-11-14T12:00:00+07:00'));
    expect(calls.map((call) => call.url)).toEqual([
      'https://ghtk.test/services/shipment/pick-time',
      'https://ghtk.test/services/shipment/deliver-time',
    ]);
    expect(calls[1]?.params).toEqual({
      ...route,
      pick_date: '2026-11-12',
      pick_work_shift: 1,
    });
    expect(
      Object.keys(calls[1]?.params ?? {}).some((name) =>
        name.includes('district'),
      ),
    ).toBe(false);
  });

  it('reuses one lookup for every weight on the same route', async () => {
    const { calls, lookup } = setup(ok);
    await Promise.all(
      [1, 2, 3].map(() =>
        lookup('acc', 'https://ghtk.test', { Token: 't' }, route),
      ),
    );
    expect(calls).toHaveLength(2);
  });

  it('leaves the estimate empty and retries later when GHTK rejects the lookup', async () => {
    const { calls, lookup } = setup(() => ({
      status: 422,
      data: { success: false },
    }));
    expect(
      (await lookup('acc', 'https://ghtk.test', { Token: 't' }, route)).size,
    ).toBe(0);
    await lookup('acc', 'https://ghtk.test', { Token: 't' }, route);
    expect(calls).toHaveLength(2);
  });
});

describe('CarrierRateQuoteService GHN preview', () => {
  type GhnQuote = (
    baseUrl: string,
    credentials: Readonly<Record<string, unknown>>,
    serviceCode: string,
    scenario: Readonly<Record<string, unknown>>,
    origin: unknown,
    destination: unknown,
  ) => Promise<{ quotedPriceVnd: number }>;

  const province = (name: string) => ({
    code: 'P',
    type: 'PROVINCE' as const,
    name,
    parent: null,
    locationMappings: [],
  });
  const ward = (name: string, provinceName: string) => ({
    code: 'W',
    type: 'WARD' as const,
    name,
    parent: province(provinceName),
    locationMappings: [],
  });
  const scenario = {
    serviceId: 's',
    originDivisionCode: 'a',
    destinationDivisionCode: 'b',
    weightG: 1000,
    lengthCm: 10,
    widthCm: 10,
    heightCm: 10,
    declaredValueVnd: 0,
    codValueVnd: 0,
  };

  function setup(response: CarrierPingHttpResponse) {
    const calls: CarrierPingHttpRequest[] = [];
    const service = new CarrierRateQuoteService(
      {} as PrismaService,
      {} as CredentialCrypto,
      {} as CarrierEndpointResolver,
      {
        request: async (input) => {
          calls.push(input);
          return response;
        },
      },
    );
    const quote = (service as unknown as { quoteGhn: GhnQuote }).quoteGhn.bind(
      service,
    );
    return {
      calls,
      run: () =>
        quote(
          'https://ghn.test',
          { apiToken: 't', shopId: '1' },
          '2',
          scenario,
          ward('Phường Ba Đình', 'Thành phố Hà Nội'),
          ward('Phường Phủ Lý', 'Tỉnh Ninh Bình'),
        ),
    };
  }

  it('sends province names without the administrative prefix', async () => {
    const { calls, run } = setup({
      status: 200,
      data: { code: 200, data: { total_fee: 38500 } },
    });
    await expect(run()).resolves.toMatchObject({ quotedPriceVnd: 38500 });
    expect(calls[0]?.data).toMatchObject({
      payment_type_id: 1,
      from_province_name: 'Hà Nội',
      to_province_name: 'Ninh Bình',
    });
  });

  it('reports a receiver ward GHN does not know apart from other rejections', async () => {
    const { run } = setup({
      status: 400,
      data: {
        code: 400,
        message: 'phường/xã người nhận không tồn tại trong hệ thống',
      },
    });
    await expect(run()).rejects.toThrow('RATE_QUOTE.GHN_WARD_NOT_FOUND');
  });
});

describe('CarrierRateQuoteService account access', () => {
  const scenario = {
    serviceId: '00000000-0000-4000-8000-000000000003',
    originDivisionCode: 'a',
    destinationDivisionCode: 'b',
    weightG: 1000,
    lengthCm: 10,
    widthCm: 10,
    heightCm: 10,
    declaredValueVnd: 0,
    codValueVnd: 0,
  };
  const dispatchContext: OrcaSystemRlsContext = {
    actorScope: 'SYSTEM',
    systemJob: 'dispatch_booking',
    jobId: '00000000-0000-4000-8000-000000000001',
    tenantId: '00000000-0000-4000-8000-000000000002',
    action: 'shipment.read',
  };
  const platformContext: OrcaPlatformRlsContext = {
    actorScope: 'PLATFORM',
    platformUserId: '00000000-0000-4000-8000-000000000004',
    action: 'carrier.read',
  };

  function setup(environment: 'SANDBOX' | 'PRODUCTION') {
    const actions: string[] = [];
    let call = 0;
    const db = {
      withOrcaContext: async (context: { action: string }) => {
        actions.push(context.action);
        // First read is the account; the second (references) returns nothing to stop early.
        return call++ === 0
          ? {
              id: 'account',
              carrierId: 'carrier',
              environment,
              encryptedCredentials: 'sealed',
              pickupMapping: null,
              orcaCarrier: { code: 'GHN' },
            }
          : [null, null, null];
      },
    };
    const service = new CarrierRateQuoteService(
      db as unknown as PrismaService,
      { decrypt: () => ({}) } as unknown as CredentialCrypto,
      {} as CarrierEndpointResolver,
      { request: async () => ({ status: 500, data: null }) },
    );
    return { service, actions };
  }

  it('reads accounts through the shipment scope when called by the packed dispatch job', async () => {
    const { service, actions } = setup('PRODUCTION');

    await expect(
      service.quote(dispatchContext, 'account', scenario),
    ).rejects.toThrow('RATE_QUOTE.SCENARIO_REFERENCE_INVALID');

    expect(actions).toEqual(['shipment.read', 'shipment.read']);
  });

  it('rejects with SANDBOX_ACCOUNT_REQUIRED when a platform preview targets a production account', async () => {
    const { service, actions } = setup('PRODUCTION');

    await expect(
      service.quote(platformContext, 'account', scenario),
    ).rejects.toThrow('RATE_QUOTE.SANDBOX_ACCOUNT_REQUIRED');

    expect(actions).toEqual(['carrier.read']);
  });
});
