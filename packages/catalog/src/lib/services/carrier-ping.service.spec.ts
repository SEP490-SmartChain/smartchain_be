import type { ConfigService } from '@nestjs/config';
import { CarrierCredentialStatus, DeploymentEnvironment } from '@prisma/client';

import { CarrierEndpointResolver } from '../adapters/carrier-endpoint.resolver';
import { CatalogClock } from '../adapters/catalog-clock';
import { CarrierPingHttpClient } from '../ports/carrier-ping-http.client';
import { CarrierPingService } from './carrier-ping.service';

// Reads only the given values; ConfigService itself would fall back to the local .env.
function fakeConfig(values: Record<string, string>): ConfigService {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

describe('CarrierPingService', () => {
  let httpClient: jest.Mocked<CarrierPingHttpClient>;
  let endpointResolver: jest.Mocked<CarrierEndpointResolver>;
  let clock: CatalogClock;
  let service: CarrierPingService;

  it('verifies the pickup ID belongs to the GHTK staging account', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      data: { success: true, data: [{ pick_address_id: '19004492' }] },
    });
    await service.verifyGhtkPickup(
      { apiToken: 'test-only' },
      DeploymentEnvironment.SANDBOX,
      '19004492',
    );
    expect(httpClient.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://services-staging.ghtklab.com/services/shipment/list_pick_add',
      }),
    );
    await expect(
      service.verifyGhtkPickup(
        { apiToken: 'test-only' },
        DeploymentEnvironment.SANDBOX,
        '19004494',
      ),
    ).rejects.toThrow();
  });

  it('sends the GHTK shop code as X-Client-Source on ping and pickup verification', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      data: { success: true, data: [{ pick_address_id: '19004492' }] },
    });
    const credentials = { apiToken: 'test-only', partnerCode: ' S22439161 ' };
    await service.verifyGhtkPickup(
      credentials,
      DeploymentEnvironment.SANDBOX,
      '19004492',
    );
    await service.ping('GHTK', credentials, DeploymentEnvironment.SANDBOX);
    for (const call of httpClient.request.mock.calls)
      expect(call[0].headers).toEqual({
        Token: 'test-only',
        'X-Client-Source': 'S22439161',
      });
  });

  it('omits X-Client-Source when no shop code is configured', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      data: { success: true },
    });
    await service.ping(
      'GHTK',
      { apiToken: 'test-only' },
      DeploymentEnvironment.SANDBOX,
    );
    expect(httpClient.request.mock.calls[0]?.[0].headers).toEqual({
      Token: 'test-only',
    });
  });

  beforeEach(() => {
    httpClient = {
      request: jest.fn(),
    } as unknown as jest.Mocked<CarrierPingHttpClient>;

    endpointResolver = {
      resolveBaseUrl: jest
        .fn()
        .mockImplementation(
          async (carrierCode: string, env: DeploymentEnvironment) => {
            if (carrierCode === 'GHN') {
              return env === DeploymentEnvironment.SANDBOX
                ? 'https://dev-online-gateway.ghn.vn/shiip/public-api'
                : 'https://online-gateway.ghn.vn/shiip/public-api';
            }
            if (carrierCode === 'GHTK') {
              return env === DeploymentEnvironment.SANDBOX
                ? 'https://services-staging.ghtklab.com'
                : 'https://services.giaohangtietkiem.vn';
            }
            if (carrierCode === 'VIETTEL_POST') {
              return 'https://partner.viettelpost.vn';
            }
            if (carrierCode === 'JT_EXPRESS') {
              return 'https://jtsandbox.jtexpress.vn';
            }
            throw new Error('The carrier does not exist or is inactive.');
          },
        ),
    } as unknown as jest.Mocked<CarrierEndpointResolver>;

    clock = new CatalogClock();
    service = new CarrierPingService(
      httpClient,
      endpointResolver,
      clock,
      fakeConfig({}),
    );
  });

  it('handles GHN ping success when API returns code 200', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      data: { code: 200, message: 'Success' },
    });

    const result = await service.ping(
      'GHN',
      { apiToken: 'ghn-valid-token', shopId: '12345' },
      DeploymentEnvironment.SANDBOX,
    );

    expect(result.status).toBe(CarrierCredentialStatus.CONNECTED);
    expect(httpClient.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://dev-online-gateway.ghn.vn/shiip/public-api/v2/shop/all',
        headers: expect.objectContaining({
          Token: 'ghn-valid-token',
          ShopId: '12345',
        }),
      }),
    );
  });

  it('fails the GHN ping when the ShopId is not among the shops of the token', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      data: { code: 200, data: { shops: [{ _id: 220141 }] } },
    });

    const wrong = await service.ping(
      'GHN',
      { apiToken: 'ghn-valid-token', shopId: '2530707' },
      DeploymentEnvironment.SANDBOX,
    );
    const right = await service.ping(
      'GHN',
      { apiToken: 'ghn-valid-token', shopId: '220141' },
      DeploymentEnvironment.SANDBOX,
    );

    expect(wrong.status).toBe(CarrierCredentialStatus.FAILED);
    expect(right.status).toBe(CarrierCredentialStatus.CONNECTED);
  });

  it('handles GHN ping failure when API returns code 401 or error message', async () => {
    httpClient.request.mockResolvedValue({
      status: 401,
      data: { code: 401, message: 'Token is invalid' },
    });

    const result = await service.ping(
      'GHN',
      { apiToken: 'invalid-token' },
      DeploymentEnvironment.SANDBOX,
    );

    expect(result.status).toBe(CarrierCredentialStatus.FAILED);
    expect(result.message).toContain('HTTP 401');
    expect(result.message).not.toContain('Token is invalid');
  });

  it('uses staging URL for GHTK when environment is SANDBOX', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      data: { success: true, fee: { fee: 25000 } },
    });

    const result = await service.ping(
      'GHTK',
      { apiToken: 'ghtk-valid-token' },
      DeploymentEnvironment.SANDBOX,
    );

    expect(result.status).toBe(CarrierCredentialStatus.CONNECTED);
    expect(httpClient.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://services-staging.ghtklab.com/services/shipment/fee',
        headers: expect.objectContaining({
          Token: 'ghtk-valid-token',
        }),
      }),
    );
  });

  it('pings GHTK with two-level province/ward addresses and no district', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      data: { success: true, fee: { fee: 25000 } },
    });

    await service.ping(
      'GHTK',
      { apiToken: 'ghtk-valid-token' },
      DeploymentEnvironment.SANDBOX,
    );

    const params = httpClient.request.mock.calls[0]?.[0].params;
    expect(params).toMatchObject({
      pick_province: expect.any(String),
      pick_ward: expect.any(String),
      province: expect.any(String),
      ward: expect.any(String),
    });
    expect(params).not.toHaveProperty('district');
    expect(params).not.toHaveProperty('pick_district');
  });

  it('uses production URL for GHTK when environment is PRODUCTION', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      data: { success: true, fee: { fee: 25000 } },
    });

    const result = await service.ping(
      'GHTK',
      { apiToken: 'ghtk-valid-token' },
      DeploymentEnvironment.PRODUCTION,
    );

    expect(result.status).toBe(CarrierCredentialStatus.CONNECTED);
    expect(httpClient.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://services.giaohangtietkiem.vn/services/shipment/fee',
        headers: expect.objectContaining({
          Token: 'ghtk-valid-token',
        }),
      }),
    );
  });

  it('handles Viettel Post ping success', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      data: { status: 200, message: 'Success' },
    });

    const result = await service.ping(
      'VIETTEL_POST',
      { apiToken: 'vtp-token' },
      DeploymentEnvironment.SANDBOX,
    );

    expect(result.status).toBe(CarrierCredentialStatus.CONNECTED);
    expect(httpClient.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://partner.viettelpost.vn/v2/categories/listProvince',
        headers: expect.objectContaining({
          Token: 'vtp-token',
        }),
      }),
    );
  });

  it('handles J&T Express ping success', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      data: { code: 1, msg: 'success' },
    });

    const result = await service.ping(
      'JT_EXPRESS',
      { apiToken: 'jt-token', clientSecret: 'jt-secret' },
      DeploymentEnvironment.SANDBOX,
    );

    expect(result.status).toBe(CarrierCredentialStatus.CONNECTED);
    expect(httpClient.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://jtsandbox.jtexpress.vn/ping',
        headers: expect.objectContaining({
          Authorization: 'Bearer jt-token',
        }),
      }),
    );
  });

  it('handles network error and timeout gracefully without throwing', async () => {
    httpClient.request.mockRejectedValue(new Error('Connection timed out'));

    const result = await service.ping(
      'VIETTEL_POST',
      { apiToken: 'vtp-token' },
      DeploymentEnvironment.SANDBOX,
    );

    expect(result.status).toBe(CarrierCredentialStatus.FAILED);
    expect(result.message).toBe('Carrier connection failed.');
  });

  it('returns FAILED when carrier is not supported', async () => {
    const result = await service.ping(
      'UNKNOWN_CARRIER',
      { apiToken: 'token' },
      DeploymentEnvironment.SANDBOX,
    );

    expect(result.status).toBe(CarrierCredentialStatus.FAILED);
    expect(result.message).toBe('Carrier connection failed.');
  });

  // ── Regression: strict body schema validation ────────────────────────────

  it('[regression] GHN HTTP 200 with missing code field → FAILED (no false-positive)', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      data: { message: 'OK' }, // code field absent — proxy/CDN spoofing scenario
    });

    const result = await service.ping(
      'GHN',
      { apiToken: 'ghn-token' },
      DeploymentEnvironment.SANDBOX,
    );

    expect(result.status).toBe(CarrierCredentialStatus.FAILED);
  });

  it('[regression] Viettel Post HTTP 200 with missing status field → FAILED', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      data: { message: 'OK' }, // status field absent
    });

    const result = await service.ping(
      'VIETTEL_POST',
      { apiToken: 'vtp-token' },
      DeploymentEnvironment.SANDBOX,
    );

    expect(result.status).toBe(CarrierCredentialStatus.FAILED);
  });

  it('[regression] J&T Express HTTP 200 with null body → FAILED', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      data: null, // empty/null response body
    });

    const result = await service.ping(
      'JT_EXPRESS',
      { apiToken: 'jt-token' },
      DeploymentEnvironment.SANDBOX,
    );

    expect(result.status).toBe(CarrierCredentialStatus.FAILED);
  });

  it('[regression] J&T Express HTTP 200 with error payload (code: S01) → FAILED (no false-positive)', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      data: { code: 'S01', msg: 'The signature is incorrect' }, // J&T error under HTTP 200
    });

    const result = await service.ping(
      'JT_EXPRESS',
      { apiToken: 'jt-token' },
      DeploymentEnvironment.SANDBOX,
    );

    expect(result.status).toBe(CarrierCredentialStatus.FAILED);
    expect(result.message).not.toContain('The signature is incorrect');
    expect(result.message).toContain('HTTP 200');
  });

  describe('with DISPATCH_CARRIER_TRANSPORT=MOCK3PL', () => {
    const simulator = {
      DISPATCH_CARRIER_TRANSPORT: 'MOCK3PL',
      DISPATCH_MOCK3PL_URL: 'http://127.0.0.1:3100/mock3pl',
      DISPATCH_MOCK3PL_TOKEN: 'test-only-token',
      DISPATCH_MOCK3PL_SCENARIO: 'demo',
    };
    const build = (config: Record<string, string>) =>
      new CarrierPingService(
        httpClient,
        endpointResolver,
        clock,
        fakeConfig(config),
      );

    it('returns CONNECTED when the simulator answers for the carrier', async () => {
      httpClient.request.mockResolvedValue({ status: 200, data: {} });

      const result = await build(simulator).ping(
        'GHN',
        { apiToken: 'any' },
        DeploymentEnvironment.SANDBOX,
      );

      expect(result.status).toBe(CarrierCredentialStatus.CONNECTED);
      expect(httpClient.request).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'GET',
          url: 'http://127.0.0.1:3100/mock3pl/v1/carriers/GHN/profile?scenarioId=demo',
          headers: { 'x-mock-token': 'test-only-token' },
        }),
      );
      expect(endpointResolver.resolveBaseUrl).not.toHaveBeenCalled();
    });

    it('returns FAILED when the simulator is unreachable', async () => {
      httpClient.request.mockRejectedValue(new Error('ECONNREFUSED'));

      const result = await build(simulator).ping(
        'GHTK',
        { apiToken: 'any' },
        DeploymentEnvironment.SANDBOX,
      );

      expect(result.status).toBe(CarrierCredentialStatus.FAILED);
    });

    it('returns FAILED for PRODUCTION accounts without calling the simulator', async () => {
      const result = await build(simulator).ping(
        'GHN',
        { apiToken: 'any' },
        DeploymentEnvironment.PRODUCTION,
      );

      expect(result.status).toBe(CarrierCredentialStatus.FAILED);
      expect(httpClient.request).not.toHaveBeenCalled();
    });

    it('returns FAILED when the simulator is not configured', async () => {
      const result = await build({
        DISPATCH_CARRIER_TRANSPORT: 'MOCK3PL',
      }).ping('GHN', { apiToken: 'any' }, DeploymentEnvironment.SANDBOX);

      expect(result.status).toBe(CarrierCredentialStatus.FAILED);
      expect(httpClient.request).not.toHaveBeenCalled();
    });

    it('returns FAILED for a carrier the simulator does not emulate', async () => {
      const result = await build(simulator).ping(
        'JT_EXPRESS',
        { apiToken: 'any' },
        DeploymentEnvironment.SANDBOX,
      );

      expect(result.status).toBe(CarrierCredentialStatus.FAILED);
      expect(httpClient.request).not.toHaveBeenCalled();
    });

    it('verifies a GHTK pickup against the simulator instead of GHTK staging', async () => {
      httpClient.request.mockResolvedValue({ status: 200, data: {} });

      await build(simulator).verifyGhtkPickup(
        { apiToken: 'any' },
        DeploymentEnvironment.SANDBOX,
        '19004492',
      );

      expect(httpClient.request).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'http://127.0.0.1:3100/mock3pl/v1/carriers/GHTK/profile?scenarioId=demo',
        }),
      );
    });

    it('returns FAILED for an unknown transport value', async () => {
      const result = await build({ DISPATCH_CARRIER_TRANSPORT: 'BOTH' }).ping(
        'GHN',
        { apiToken: 'any' },
        DeploymentEnvironment.SANDBOX,
      );

      expect(result.status).toBe(CarrierCredentialStatus.FAILED);
      expect(httpClient.request).not.toHaveBeenCalled();
    });
  });
});
