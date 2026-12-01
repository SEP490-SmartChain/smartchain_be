import { ConfigService } from '@nestjs/config';
import type {
  OrcaPlatformRlsContext,
  OrcaSystemRlsContext,
  PrismaService,
} from '@orca/db';

import type { CarrierEndpointResolver } from '../adapters/carrier-endpoint.resolver';
import type { CredentialCrypto } from '../adapters/credential-crypto';
import type {
  CarrierPingHttpRequest,
  CarrierPingHttpResponse,
} from '../ports/carrier-ping-http.client';

import { CarrierRateQuoteService } from './carrier-rate-quote.service';

/** Explicit config only: a real ConfigService would also read the developer's process.env. */
function isolatedConfig(env: Record<string, string>): ConfigService {
  return { get: (key: string) => env[key] } as unknown as ConfigService;
}

describe('CarrierRateQuoteService return pickup', () => {
  it.each([false, true])(
    'uses the requested pickup when useAccountPickup is %s',
    async (useAccountPickup) => {
      const calls: CarrierPingHttpRequest[] = [];
      const origin = {
        type: 'WARD',
        name: 'Phường Khách',
        parent: { type: 'PROVINCE', code: '01', name: 'Tỉnh Khách' },
      };
      const destination = {
        type: 'WARD',
        name: 'Phường Kho',
        parent: { type: 'PROVINCE', code: '48', name: 'Tỉnh Kho' },
      };
      const tx = {
        carrierAccount: {
          findFirst: async () => ({
            id: 'account',
            carrierId: 'ghtk',
            environment: 'SANDBOX',
            encryptedCredentials: 'sealed',
            pickupMapping: {
              pick_address_id: '123',
              pick_province: 'Tỉnh Đăng Ký',
              pick_ward: 'Phường Đăng Ký',
            },
            orcaCarrier: { code: 'GHTK' },
          }),
        },
        adminDivision: {
          findUnique: async ({ where }: { where: { code: string } }) =>
            where.code === 'customer' ? origin : destination,
        },
        carrierService: { findFirst: async () => ({ code: 'ROAD' }) },
        carrierZone: {
          findUnique: async () => ({ etaDays: 4 }),
        },
      };
      const db = {
        withOrcaContext: async (
          _context: unknown,
          work: (transaction: typeof tx) => Promise<unknown>,
        ) => work(tx),
      };
      const service = new CarrierRateQuoteService(
        isolatedConfig({ DISPATCH_CARRIER_TRANSPORT: 'CARRIER' }),
        db as unknown as PrismaService,
        {
          decrypt: () => ({ apiToken: 'test-only' }),
        } as unknown as CredentialCrypto,
        {
          resolveBaseUrl: async () => 'https://services-staging.ghtklab.com',
        } as unknown as CarrierEndpointResolver,
        {
          request: async (input) => {
            calls.push(input);
            return {
              status: 200,
              data: input.url.endsWith('/fee')
                ? {
                    success: true,
                    fee: {
                      fee: 32000,
                      insurance_fee: 15000,
                      extFees: [{ amount: 1000 }],
                    },
                  }
                : { success: false },
            };
          },
        },
      );

      const quoted = await service.quote(
        {
          actorScope: 'SYSTEM',
          systemJob: 'dispatch_booking',
          jobId: 'return',
          tenantId: 'seller',
          action: 'shipment.read',
        },
        'account',
        {
          serviceId: 'road',
          originDivisionCode: 'customer',
          destinationDivisionCode: 'warehouse',
          weightG: 1000,
          lengthCm: 10,
          widthCm: 10,
          heightCm: 10,
          declaredValueVnd: 0,
          codValueVnd: 0,
          useAccountPickup,
        },
      );

      expect(quoted.quotedPriceVnd).toBe(32000);
      expect(quoted.feeBreakdown['insurance']).toBe(15000);
      expect(quoted.deliveryDays).toBe(4);
      expect(calls.map((call) => call.url)).toEqual([
        'https://services-staging.ghtklab.com/services/shipment/fee',
      ]);
      expect(calls[0]?.url).toBe(
        'https://services-staging.ghtklab.com/services/shipment/fee',
      );
      expect(calls[0]?.params).toMatchObject(
        useAccountPickup
          ? {
              pick_province: 'Tỉnh Đăng Ký',
              pick_ward: 'Phường Đăng Ký',
              pick_address_id: '123',
            }
          : { pick_province: 'Tỉnh Khách', pick_ward: 'Phường Khách' },
      );
      if (!useAccountPickup)
        expect(calls[0]?.params).not.toHaveProperty('pick_address_id');
    },
  );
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
      isolatedConfig({ DISPATCH_CARRIER_TRANSPORT: 'CARRIER' }),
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

  it.each([500, 503, 429])(
    'rejects with retryable CARRIER.TEMPORARILY_UNAVAILABLE when GHN answers HTTP %i',
    async (status) => {
      const { run } = setup({ status, data: null });

      await expect(run()).rejects.toMatchObject({
        code: 'CARRIER.TEMPORARILY_UNAVAILABLE',
        retryable: true,
      });
    },
  );

  it('keeps a GHN 4xx refusal non-retryable', async () => {
    const { run } = setup({ status: 400, data: { code: 400 } });

    await expect(run()).rejects.toThrow('RATE_QUOTE.GHN_QUOTE_REJECTED');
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
      isolatedConfig({ DISPATCH_CARRIER_TRANSPORT: 'CARRIER' }),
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

describe('CarrierRateQuoteService simulator transport', () => {
  const scenario = {
    serviceId: 's',
    originDivisionCode: 'a',
    destinationDivisionCode: 'b',
    weightG: 1000,
    lengthCm: 10,
    widthCm: 10,
    heightCm: 10,
    declaredValueVnd: 0,
    codValueVnd: 100000,
  };
  const context: OrcaSystemRlsContext = {
    actorScope: 'SYSTEM',
    systemJob: 'dispatch_booking',
    jobId: 'packed',
    tenantId: 'seller',
    action: 'shipment.read',
  };
  function setup(
    environment = 'SANDBOX',
    values: Readonly<Record<string, string | undefined>> = {},
    response: CarrierPingHttpResponse = {
      status: 200,
      data: { chargedFeeVnd: '35000', deliveryDays: 3 },
    },
  ) {
    const http = {
      request: jest.fn(async (input: CarrierPingHttpRequest) => {
        void input;
        return response;
      }),
    };
    const crypto = { decrypt: jest.fn() };
    const endpoints = { resolveBaseUrl: jest.fn() };
    const tx = {
      carrierAccount: {
        findFirst: async () => ({
          id: 'account',
          carrierId: 'v',
          environment,
          encryptedCredentials: 'sealed',
          orcaCarrier: { code: 'VIETTEL_POST' },
        }),
      },
      adminDivision: {
        findUnique: async ({ where }: { where: { code: string } }) => ({
          type: 'WARD',
          name: 'ward',
          parent: {
            type: 'PROVINCE',
            name: where.code === 'a' ? 'Hà Nội' : 'Hồ Chí Minh',
            code: where.code,
          },
        }),
      },
      carrierService: { findFirst: async () => ({ code: 'VCN' }) },
    };
    const db = {
      withOrcaContext: async (
        _context: unknown,
        work: (transaction: typeof tx) => Promise<unknown>,
      ) => work(tx),
    };
    const config = new ConfigService({
      DISPATCH_CARRIER_TRANSPORT: 'MOCK3PL',
      DISPATCH_MOCK3PL_URL: 'http://simulator.test/mock3pl',
      DISPATCH_MOCK3PL_TOKEN: 'test-control',
      DISPATCH_MOCK3PL_SCENARIO: 'demo',
      ...values,
    });
    const service = new CarrierRateQuoteService(
      config,
      db as unknown as PrismaService,
      crypto as unknown as CredentialCrypto,
      endpoints as unknown as CarrierEndpointResolver,
      http,
    );
    return {
      run: () => service.quote(context, 'account', scenario),
      http,
      crypto,
      endpoints,
    };
  }
  it('quotes a sandbox account without carrier credentials or a live carrier call', async () => {
    const h = setup();
    expect(await h.run()).toMatchObject({
      quotedPriceVnd: 35000,
      deliveryDays: 3,
    });
    expect(h.http.request.mock.calls[0]?.[0]).toMatchObject({
      url: 'http://simulator.test/mock3pl/v1/carriers/VIETTEL_POST/quote',
      data: {
        scenarioId: 'demo',
        originProvince: 'Hà Nội',
        destinationProvince: 'Hồ Chí Minh',
        codVnd: '100000',
        lengthCm: '10.00',
      },
    });
    expect(h.crypto.decrypt).not.toHaveBeenCalled();
    expect(h.endpoints.resolveBaseUrl).not.toHaveBeenCalled();
  });
  it('refuses production accounts before any HTTP call', async () => {
    const h = setup('PRODUCTION');
    await expect(h.run()).rejects.toThrow(
      'RATE_QUOTE.SIMULATOR_FORBIDDEN_IN_PRODUCTION',
    );
    expect(h.http.request).not.toHaveBeenCalled();
  });
  it.each([
    { DISPATCH_MOCK3PL_URL: 'file:///secret' },
    { DISPATCH_MOCK3PL_TOKEN: '' },
    { DISPATCH_MOCK3PL_URL: 'http://user:password@simulator.test' },
    { DISPATCH_MOCK3PL_SCENARIO: '../bad' },
  ])('refuses invalid simulator configuration %j', async (values) => {
    const h = setup('SANDBOX', values);
    await expect(h.run()).rejects.toThrow(
      'RATE_QUOTE.SIMULATOR_NOT_CONFIGURED',
    );
    expect(h.http.request).not.toHaveBeenCalled();
  });
  it.each([
    null,
    { chargedFeeVnd: 'NaN', deliveryDays: 1 },
    { chargedFeeVnd: '-1', deliveryDays: 1 },
    { chargedFeeVnd: '20000', deliveryDays: -1 },
  ])('rejects malformed quote %j', async (data) => {
    await expect(
      setup('SANDBOX', {}, { status: 200, data }).run(),
    ).rejects.toThrow('RATE_QUOTE.SIMULATOR_QUOTE_INVALID_RESPONSE');
  });
  it('keeps carrier outages retryable', async () => {
    await expect(
      setup('SANDBOX', {}, { status: 503, data: {} }).run(),
    ).rejects.toMatchObject({
      code: 'CARRIER.TEMPORARILY_UNAVAILABLE',
      retryable: true,
    });
  });
});

describe('CarrierRateQuoteService.quoteAuthorizedSellerMaterial (0 DB calls)', () => {
  it('prices GHN, GHTK, MOCK3PL and maps ward/temporary failures without touching PrismaService', async () => {
    const dbNeverCalled = {
      withOrcaContext: jest.fn(() => {
        throw new Error(
          'DB must not be called inside quoteAuthorizedSellerMaterial',
        );
      }),
    } as unknown as PrismaService;

    const httpMock = {
      request: jest.fn(
        async (
          req: CarrierPingHttpRequest,
        ): Promise<CarrierPingHttpResponse> => {
          if (req.url.includes('/v2/shipping-order/preview')) {
            return {
              status: 200,
              data: {
                code: 200,
                data: {
                  total_fee: 35000,
                  expected_delivery_time: new Date(
                    Date.now() + 86_400_000,
                  ).toISOString(),
                },
              },
            };
          }
          return {
            status: 200,
            data: {
              success: true,
              fee: { fee: 32000 },
            },
          };
        },
      ),
    };

    const ghnOriginGeo = {
      code: '79001',
      type: 'WARD' as const,
      name: 'Linh Xuân',
      parent: {
        code: '79',
        type: 'PROVINCE' as const,
        name: 'Thành phố Hồ Chí Minh',
        parent: null,
        locationMappings: [],
      },
      locationMappings: [],
    };
    const destGeo = {
      code: '01001',
      type: 'WARD' as const,
      name: 'Phúc Xá',
      parent: {
        code: '01',
        type: 'PROVINCE' as const,
        name: 'Thành phố Hà Nội',
        parent: null,
        locationMappings: [],
      },
      locationMappings: [],
    };

    const carrierSvc = new CarrierRateQuoteService(
      new ConfigService({
        DISPATCH_CARRIER_TRANSPORT: 'CARRIER',
        CREDENTIAL_ENCRYPTION_KEY_VERSION: 'v1',
      }),
      dbNeverCalled,
      {
        decrypt: () => ({
          apiToken: 'token-synthetic',
          shopId: '123456',
          partnerCode: 'ORCA',
        }),
      } as unknown as CredentialCrypto,
      { resolveBaseUrl: jest.fn() } as unknown as CarrierEndpointResolver,
      httpMock,
    );

    const ghnOut = await carrierSvc.quoteAuthorizedSellerMaterial({
      carrierAccount: {
        id: 'acc-ghn',
        carrierId: 'car-ghn',
        carrierCode: 'GHN',
        environment: 'SANDBOX',
        keyVersion: 'v1',
        encryptedCredentials: {},
        pickupMapping: { shop_id: '123456' },
      },
      serviceCode: '2',
      serviceId: 'svc-2',
      originGeo: ghnOriginGeo,
      destinationGeo: destGeo,
      zoneEtaDays: 2,
      resolvedBaseUrl: 'http://ghn.test.invalid',
      weightG: 500,
      lengthCm: 20,
      widthCm: 15,
      heightCm: 10,
      declaredValueVnd: 200000,
      codValueVnd: 200000,
    });
    expect(ghnOut.kind).toBe('PRICED');
    if (ghnOut.kind === 'PRICED') {
      expect(ghnOut.amountVnd).toBe('35000');
    }

    const ghtkOut = await carrierSvc.quoteAuthorizedSellerMaterial({
      carrierAccount: {
        id: 'acc-ghtk',
        carrierId: 'car-ghtk',
        carrierCode: 'GHTK',
        environment: 'SANDBOX',
        keyVersion: 'v1',
        encryptedCredentials: {},
        pickupMapping: { pick_province: 'Hồ Chí Minh', pick_ward: 'Linh Xuân' },
      },
      serviceCode: 'road',
      serviceId: 'svc-road',
      originGeo: ghnOriginGeo,
      destinationGeo: destGeo,
      zoneEtaDays: 3,
      resolvedBaseUrl: 'http://ghtk.test.invalid',
      weightG: 500,
      lengthCm: 20,
      widthCm: 15,
      heightCm: 10,
      declaredValueVnd: 200000,
      codValueVnd: 200000,
    });
    expect(ghtkOut).toEqual({
      kind: 'PRICED',
      amountVnd: '32000',
      deliveryDays: 3,
    });

    httpMock.request.mockResolvedValueOnce({
      status: 400,
      data: { code: 400, message: 'Phường/xã người nhận không tồn tại' },
    });
    const unmapped = await carrierSvc.quoteAuthorizedSellerMaterial({
      carrierAccount: {
        id: 'acc-ghn',
        carrierId: 'car-ghn',
        carrierCode: 'GHN',
        environment: 'SANDBOX',
        keyVersion: 'v1',
        encryptedCredentials: {},
        pickupMapping: { shop_id: '123456' },
      },
      serviceCode: '2',
      serviceId: 'svc-2',
      originGeo: ghnOriginGeo,
      destinationGeo: destGeo,
      zoneEtaDays: 2,
      resolvedBaseUrl: 'http://ghn.test.invalid',
      weightG: 500,
      lengthCm: 20,
      widthCm: 15,
      heightCm: 10,
      declaredValueVnd: 200000,
      codValueVnd: 200000,
    });
    expect(unmapped).toEqual({ kind: 'FAILED', reason: 'ADDRESS_UNMAPPED' });

    httpMock.request.mockResolvedValueOnce({ status: 503, data: {} });
    const tempErr = await carrierSvc.quoteAuthorizedSellerMaterial({
      carrierAccount: {
        id: 'acc-ghn',
        carrierId: 'car-ghn',
        carrierCode: 'GHN',
        environment: 'SANDBOX',
        keyVersion: 'v1',
        encryptedCredentials: {},
        pickupMapping: { shop_id: '123456' },
      },
      serviceCode: '2',
      serviceId: 'svc-2',
      originGeo: ghnOriginGeo,
      destinationGeo: destGeo,
      zoneEtaDays: 2,
      resolvedBaseUrl: 'http://ghn.test.invalid',
      weightG: 500,
      lengthCm: 20,
      widthCm: 15,
      heightCm: 10,
      declaredValueVnd: 200000,
      codValueVnd: 200000,
    });
    expect(tempErr).toEqual({ kind: 'FAILED', reason: 'TEMPORARY' });
    expect(dbNeverCalled.withOrcaContext).not.toHaveBeenCalled();
  });

  it('handles parent SQL JSONB nodes omitting locationMappings over MOCK3PL', async () => {
    const dbNeverCalled = {
      withOrcaContext: jest.fn(() => {
        throw new Error('DB must not be called');
      }),
    } as unknown as PrismaService;
    const mockHttp = {
      request: jest.fn(
        async (): Promise<CarrierPingHttpResponse> => ({
          status: 200,
          data: { chargedFeeVnd: '28000', deliveryDays: 3 },
        }),
      ),
    };
    const simSvc = new CarrierRateQuoteService(
      new ConfigService({
        DISPATCH_CARRIER_TRANSPORT: 'MOCK3PL',
        DISPATCH_MOCK3PL_URL: 'http://127.0.0.1:18089',
        DISPATCH_MOCK3PL_TOKEN: 'e2e-mock-token',
        DISPATCH_MOCK3PL_SCENARIO: 'quote',
      }),
      dbNeverCalled,
      { decrypt: jest.fn() } as unknown as CredentialCrypto,
      { resolveBaseUrl: jest.fn() } as unknown as CarrierEndpointResolver,
      mockHttp,
    );

    const out = await simSvc.quoteAuthorizedSellerMaterial({
      carrierAccount: {
        id: 'acc-ghtk',
        carrierId: 'car-ghtk',
        carrierCode: 'GHTK',
        environment: 'SANDBOX',
        keyVersion: 'E2E',
        encryptedCredentials: {},
        pickupMapping: {},
      },
      serviceCode: 'road',
      serviceId: 'svc-road',
      originGeo: {
        code: '79001',
        type: 'WARD',
        name: 'Phường Linh Xuân',
        parent: {
          code: '79',
          type: 'PROVINCE',
          name: 'Thành phố Hồ Chí Minh',
          parent: null,
        },
        locationMappings: [],
      },
      destinationGeo: {
        code: '01001',
        type: 'WARD',
        name: 'Phường Phúc Xá',
        parent: {
          code: '01',
          type: 'PROVINCE',
          name: 'Thành phố Hà Nội',
          parent: null,
        },
        locationMappings: [],
      },
      zoneEtaDays: null,
      weightG: 500,
      lengthCm: 20,
      widthCm: 15,
      heightCm: 10,
      declaredValueVnd: 200000,
      codValueVnd: 200000,
    });

    expect(out).toEqual({
      kind: 'PRICED',
      amountVnd: '28000',
      deliveryDays: 3,
    });
  });
});

describe('CarrierRateQuoteService GHTK production quote override', () => {
  const production = 'https://services.giaohangtietkiem.vn';
  const sandbox = 'https://services-staging.ghtklab.com';
  const override = {
    GHTK_QUOTE_BASE_URL: production,
    GHTK_QUOTE_TOKEN: 'test-only-quote',
  };
  const ward = {
    code: 'ward',
    type: 'WARD',
    name: 'Phường Thử',
    parent: {
      code: '01',
      type: 'PROVINCE',
      name: 'Tỉnh Thử',
      parent: null,
      locationMappings: [],
    },
    locationMappings: [],
  };

  function setup(env: Record<string, string>) {
    const calls: CarrierPingHttpRequest[] = [];
    const service = new CarrierRateQuoteService(
      isolatedConfig({ DISPATCH_CARRIER_TRANSPORT: 'CARRIER', ...env }),
      {} as unknown as PrismaService,
      {
        decrypt: () => ({
          apiToken: 'test-only-account',
          partnerCode: 'account-partner',
        }),
      } as unknown as CredentialCrypto,
      {} as unknown as CarrierEndpointResolver,
      {
        request: async (input) => {
          calls.push(input);
          return {
            status: 200,
            data: { success: true, fee: { fee: 32000 } },
          };
        },
      },
    );
    const run = (environment: 'SANDBOX' | 'PRODUCTION') =>
      service.quoteAuthorizedSellerMaterial({
        serviceId: 'road',
        serviceCode: 'ROAD',
        originGeo: ward,
        destinationGeo: ward,
        weightG: 1000,
        lengthCm: 10,
        widthCm: 10,
        heightCm: 10,
        declaredValueVnd: 0,
        codValueVnd: 0,
        zoneEtaDays: null,
        resolvedBaseUrl: environment === 'SANDBOX' ? sandbox : production,
        carrierAccount: {
          carrierCode: 'GHTK',
          environment,
          encryptedCredentials: 'sealed',
          keyVersion: process.env['CREDENTIAL_ENCRYPTION_KEY_VERSION'],
          pickupMapping: { pick_address_id: '123' },
        },
      } as unknown as Parameters<
        CarrierRateQuoteService['quoteAuthorizedSellerMaterial']
      >[0]);
    return { calls, run };
  }

  it('prices a sandbox account with the production fee token and no sandbox identifiers', async () => {
    const { calls, run } = setup(override);

    await expect(run('SANDBOX')).resolves.toMatchObject({ kind: 'PRICED' });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: 'GET',
      url: `${production}/services/shipment/fee`,
      headers: { Token: 'test-only-quote' },
    });
    expect(calls[0]?.headers).not.toHaveProperty('X-Client-Source');
    expect(calls[0]?.params).not.toHaveProperty('pick_address_id');
  });

  it.each([
    {
      name: 'no override is set',
      env: {},
      mode: 'SANDBOX' as const,
      url: sandbox,
    },
    {
      name: 'the account is PRODUCTION',
      env: override,
      mode: 'PRODUCTION' as const,
      url: production,
    },
  ])('keeps the account credentials when $name', async ({ env, mode, url }) => {
    const { calls, run } = setup(env as Record<string, string>);

    await run(mode);

    expect(calls[0]).toMatchObject({
      url: `${url}/services/shipment/fee`,
      headers: {
        Token: 'test-only-account',
        'X-Client-Source': 'account-partner',
      },
      params: { pick_address_id: '123' },
    });
  });

  it.each([
    { GHTK_QUOTE_BASE_URL: production },
    { GHTK_QUOTE_TOKEN: 'test-only-quote' },
    { ...override, GHTK_QUOTE_BASE_URL: 'https://untrusted.example' },
  ])('makes no call when the override is invalid: %o', async (env) => {
    const { calls, run } = setup(env as Record<string, string>);

    await expect(run('SANDBOX')).resolves.toEqual({
      kind: 'FAILED',
      reason: 'NO_QUOTE',
    });
    expect(calls).toHaveLength(0);
  });
});

describe('CarrierRateQuoteService GHN production quote override', () => {
  const production = 'https://online-gateway.ghn.vn/shiip/public-api';
  const sandbox = 'https://dev-online-gateway.ghn.vn/shiip/public-api';
  const override = {
    GHN_QUOTE_BASE_URL: production,
    GHN_QUOTE_TOKEN: 'test-only-quote',
    GHN_QUOTE_SHOP_ID: '999',
  };
  const ward = {
    code: 'ward',
    type: 'WARD',
    name: 'Phường Thử',
    parent: {
      code: '01',
      type: 'PROVINCE',
      name: 'Tỉnh Thử',
      parent: null,
      locationMappings: [],
    },
    locationMappings: [],
  };

  function setup(env: Record<string, string>) {
    const calls: CarrierPingHttpRequest[] = [];
    const service = new CarrierRateQuoteService(
      isolatedConfig({ DISPATCH_CARRIER_TRANSPORT: 'CARRIER', ...env }),
      {} as unknown as PrismaService,
      {
        decrypt: () => ({ apiToken: 'test-only-account', shopId: '123' }),
      } as unknown as CredentialCrypto,
      {} as unknown as CarrierEndpointResolver,
      {
        request: async (input) => {
          calls.push(input);
          return {
            status: 200,
            data: { code: 200, data: { total_fee: 29001 } },
          };
        },
      },
    );
    const run = () =>
      service.quoteAuthorizedSellerMaterial({
        serviceId: 'light',
        serviceCode: '2',
        originGeo: ward,
        destinationGeo: ward,
        weightG: 500,
        lengthCm: 10,
        widthCm: 10,
        heightCm: 10,
        declaredValueVnd: 0,
        codValueVnd: 0,
        zoneEtaDays: null,
        resolvedBaseUrl: sandbox,
        carrierAccount: {
          carrierCode: 'GHN',
          environment: 'SANDBOX',
          encryptedCredentials: 'sealed',
          pickupMapping: null,
        },
      } as unknown as Parameters<
        CarrierRateQuoteService['quoteAuthorizedSellerMaterial']
      >[0]);
    return { calls, run };
  }

  it.each([
    {
      name: 'production quote credentials when configured',
      env: override,
      url: production,
      headers: { Token: 'test-only-quote', ShopId: '999' },
    },
    {
      name: 'the account credentials without an override',
      env: {},
      url: sandbox,
      headers: { Token: 'test-only-account', ShopId: '123' },
    },
  ])('previews with $name', async ({ env, url, headers }) => {
    const { calls, run } = setup(env as Record<string, string>);

    await expect(run()).resolves.toMatchObject({ kind: 'PRICED' });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: `${url}/v2/shipping-order/preview`,
      headers,
    });
  });

  it.each([
    { ...override, GHN_QUOTE_SHOP_ID: '' },
    { ...override, GHN_QUOTE_TOKEN: '' },
    { ...override, GHN_QUOTE_BASE_URL: 'https://untrusted.example' },
  ])('makes no call when the override is invalid: %o', async (env) => {
    const { calls, run } = setup(env);

    await expect(run()).resolves.toEqual({
      kind: 'FAILED',
      reason: 'NO_QUOTE',
    });
    expect(calls).toHaveLength(0);
  });
});
