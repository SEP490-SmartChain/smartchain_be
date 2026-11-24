import { ConfigService } from '@nestjs/config';
import { DeploymentEnvironment } from '@prisma/client';
import {
  Mock3plCarrierBookingClient,
  RoutingCarrierBookingClient,
} from './mock3pl-carrier-booking.client';
import { RealCarrierBookingClient } from './real-carrier-booking.client';
import type {
  CarrierBookingAccount,
  CarrierBookingHttpClient,
  PackedCarrierParcel,
} from '../ports/carrier-booking.client';

const env: Record<string, string> = {
  DISPATCH_MOCK3PL_URL: 'http://127.0.0.1:3100/mock3pl',
  DISPATCH_MOCK3PL_TOKEN: 'test-only',
  DISPATCH_MOCK3PL_SCENARIO: 's5-demo',
};
function config(extra: Record<string, string> = {}): ConfigService {
  const values = { ...env, ...extra };
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}
function account(
  carrier: 'GHTK' | 'VIETTEL_POST' = 'VIETTEL_POST',
  environment: DeploymentEnvironment = DeploymentEnvironment.SANDBOX,
): CarrierBookingAccount {
  return {
    carrier,
    environment,
    baseUrl: 'https://x.test',
    apiToken: 'secret-token',
  };
}
const parcel = {
  reference: 'pkg-1',
  status: 'PACKED',
  contentsVerified: true,
  weightG: 500,
  lengthCm: 10.5,
  widthCm: 10,
  heightCm: 10,
  codVnd: '230000',
  declaredValueVnd: '0',
  content: 'ORCA parcel',
  serviceCode: 'VCN',
  sender: { province: 'Hà Nội' },
  recipient: { province: 'Hồ Chí Minh' },
} as unknown as PackedCarrierParcel;
const WAYBILL = 'VIETTEL_POST-0123456789abcdef0123';
function harness(extra?: Record<string, string>) {
  const http = {
    request: jest.fn(),
  } as unknown as jest.Mocked<CarrierBookingHttpClient>;
  return { http, client: new Mock3plCarrierBookingClient(http, config(extra)) };
}

describe('Mock3PL booking adapter', () => {
  it('preserves the charged fee on create and lookup after an uncertain outcome', async () => {
    const { http, client } = harness();
    http.request.mockResolvedValueOnce({
      status: 201,
      data: { packageRef: 'pkg-1', waybill: WAYBILL, chargedFeeVnd: '35500' },
    });
    expect(await client.create(account(), parcel)).toMatchObject({
      chargedFeeVnd: '35500',
      trackingNumber: WAYBILL,
    });
    expect(http.request.mock.calls[0]?.[0].data).toMatchObject({
      originProvince: 'Hà Nội',
      destinationProvince: 'Hồ Chí Minh',
    });
    http.request.mockResolvedValue({
      status: 200,
      data: {
        found: true,
        shipment: {
          packageRef: 'pkg-1',
          waybill: WAYBILL,
          chargedFeeVnd: '35500',
        },
      },
    });
    expect(await client.resolve(account(), 'pkg-1')).toEqual({
      kind: 'FOUND',
      trackingNumber: WAYBILL,
      chargedFeeVnd: '35500',
    });
    expect(await client.lookup(account(), 'pkg-1')).toMatchObject({
      chargedFeeVnd: '35500',
    });
  });
  it.each(['0', '-1', '1.5', 'secret', 20000])(
    'rejects an invalid charged fee %s',
    async (chargedFeeVnd) => {
      const { http, client } = harness();
      http.request.mockResolvedValue({
        status: 201,
        data: { packageRef: 'pkg-1', waybill: WAYBILL, chargedFeeVnd },
      });
      await expect(client.create(account(), parcel)).rejects.toMatchObject({
        code: 'DISPATCH.CARRIER_OUTCOME_UNCERTAIN',
      });
      http.request.mockResolvedValue({
        status: 200,
        data: {
          found: true,
          shipment: { packageRef: 'pkg-1', waybill: WAYBILL, chargedFeeVnd },
        },
      });
      expect(await client.resolve(account(), 'pkg-1')).toMatchObject({
        kind: 'UNRESOLVED',
      });
    },
  );
  it('cancels by stable reference and verifies the returned waybill and terminal status', async () => {
    const { http, client } = harness();
    http.request.mockResolvedValue({
      status: 200,
      data: { packageRef: 'pkg-1', waybill: WAYBILL, status: 'CANCELLED' },
    });
    await expect(
      client.cancel(account(), WAYBILL, 'pkg-1'),
    ).resolves.toBeUndefined();
    const call = http.request.mock.calls[0]?.[0];
    expect(call).toMatchObject({
      method: 'POST',
      url: 'http://127.0.0.1:3100/mock3pl/v1/carriers/VIETTEL_POST/cancel',
      data: { scenarioId: 's5-demo', packageRef: 'pkg-1' },
    });
    expect(JSON.stringify(call)).not.toContain('secret-token');
    expect(call).toMatchObject({
      data: { accountRef: expect.stringMatching(/^[a-f0-9]{32}$/) },
    });
  });
  it('refuses missing references and production cancellation before HTTP', async () => {
    const { http, client } = harness();
    await expect(client.cancel(account(), WAYBILL)).rejects.toMatchObject({
      code: 'DISPATCH.CANCELLATION_REFERENCE_REQUIRED',
    });
    await expect(
      client.cancel(
        account('VIETTEL_POST', DeploymentEnvironment.PRODUCTION),
        WAYBILL,
        'pkg-1',
      ),
    ).rejects.toMatchObject({
      code: 'DISPATCH.SIMULATOR_FORBIDDEN_IN_PRODUCTION',
    });
    expect(http.request).not.toHaveBeenCalled();
  });
  it.each([
    { packageRef: 'other', waybill: WAYBILL, status: 'CANCELLED' },
    {
      packageRef: 'pkg-1',
      waybill: 'VIETTEL_POST-aaaaaaaaaaaaaaaaaaaa',
      status: 'CANCELLED',
    },
    { packageRef: 'pkg-1', waybill: WAYBILL, status: 'CREATED' },
  ])(
    'does not treat mismatched cancellation evidence as success: %j',
    async (data) => {
      const { http, client } = harness();
      http.request.mockResolvedValue({ status: 200, data });
      await expect(
        client.cancel(account(), WAYBILL, 'pkg-1'),
      ).rejects.toMatchObject({
        code: 'DISPATCH.CANCELLATION_OUTCOME_UNCERTAIN',
      });
    },
  );
  it('retries a lost cancellation response with the identical reference', async () => {
    const { http, client } = harness();
    http.request
      .mockRejectedValueOnce(new Error('Response lost'))
      .mockResolvedValueOnce({
        status: 200,
        data: { packageRef: 'pkg-1', waybill: WAYBILL, status: 'CANCELLED' },
      });
    await expect(client.cancel(account(), WAYBILL, 'pkg-1')).rejects.toThrow(
      'Response lost',
    );
    await expect(
      client.cancel(account(), WAYBILL, 'pkg-1'),
    ).resolves.toBeUndefined();
    expect(http.request.mock.calls[1]).toEqual(http.request.mock.calls[0]);
  });
  it('creates with stable reference, decimal cm, COD string and never sends the credential', async () => {
    const { http, client } = harness();
    http.request.mockResolvedValue({
      status: 201,
      data: { packageRef: 'pkg-1', waybill: WAYBILL },
    });
    await expect(client.create(account(), parcel)).resolves.toEqual({
      trackingNumber: WAYBILL,
      reference: 'pkg-1',
    });
    const call = http.request.mock.calls[0]?.[0];
    expect(call?.url).toBe(
      'http://127.0.0.1:3100/mock3pl/v1/carriers/VIETTEL_POST/shipments',
    );
    expect(call?.data).toMatchObject({
      scenarioId: 's5-demo',
      packageRef: 'pkg-1',
      lengthCm: '10.50',
      codVnd: '230000',
    });
    expect(JSON.stringify(call)).not.toContain('secret-token');
  });
  it.each([
    [503, 'DISPATCH.CARRIER_UNAVAILABLE'],
    [408, 'DISPATCH.CARRIER_OUTCOME_UNCERTAIN'],
    [500, 'DISPATCH.CARRIER_OUTCOME_UNCERTAIN'],
    [409, 'DISPATCH.CARRIER_REFERENCE_EXISTS'],
    [400, 'DISPATCH.CARRIER_REJECTED'],
  ])('maps simulator HTTP %s to %s', async (status, code) => {
    const { http, client } = harness();
    http.request.mockResolvedValue({ status, data: {} });
    await expect(client.create(account(), parcel)).rejects.toMatchObject({
      code,
    });
  });
  it('treats a 2xx without matching reference/waybill as uncertain, not success', async () => {
    const { http, client } = harness();
    http.request.mockResolvedValue({
      status: 201,
      data: { packageRef: 'other', waybill: WAYBILL },
    });
    await expect(client.create(account(), parcel)).rejects.toMatchObject({
      code: 'DISPATCH.CARRIER_OUTCOME_UNCERTAIN',
    });
  });
  it('resolves FOUND, documented ABSENT and UNRESOLVED distinctly', async () => {
    const { http, client } = harness();
    http.request
      .mockResolvedValueOnce({
        status: 200,
        data: {
          found: true,
          shipment: { packageRef: 'pkg-1', waybill: WAYBILL },
        },
      })
      .mockResolvedValueOnce({
        status: 200,
        data: { found: false, shipment: null },
      })
      .mockResolvedValueOnce({ status: 503, data: {} })
      .mockResolvedValueOnce({
        status: 200,
        data: {
          found: true,
          shipment: { packageRef: 'pkg-2', waybill: WAYBILL },
        },
      });
    await expect(client.resolve(account(), 'pkg-1')).resolves.toEqual({
      kind: 'FOUND',
      trackingNumber: WAYBILL,
    });
    await expect(client.resolve(account(), 'pkg-1')).resolves.toEqual({
      kind: 'ABSENT',
      evidenceCode: 'MOCK3PL_LOOKUP_NOT_FOUND',
    });
    await expect(client.resolve(account(), 'pkg-1')).resolves.toMatchObject({
      kind: 'UNRESOLVED',
    });
    await expect(client.resolve(account(), 'pkg-1')).resolves.toMatchObject({
      kind: 'UNRESOLVED',
    });
  });
  it('cancels by stable package reference and confirms only a matching CANCELLED body', async () => {
    const { http, client } = harness();
    http.request.mockResolvedValue({
      status: 200,
      data: { packageRef: 'pkg-1', waybill: WAYBILL, status: 'CANCELLED' },
    });

    await expect(
      client.cancel(account(), WAYBILL, 'pkg-1'),
    ).resolves.toBeUndefined();

    const call = http.request.mock.calls[0]?.[0];
    expect(call?.method).toBe('POST');
    expect(call?.url).toBe(
      'http://127.0.0.1:3100/mock3pl/v1/carriers/VIETTEL_POST/cancel',
    );
    expect(call?.data).toMatchObject({
      scenarioId: 's5-demo',
      packageRef: 'pkg-1',
    });
    expect(JSON.stringify(call)).not.toContain('secret-token');
  });
  it.each([
    [503, 'DISPATCH.CARRIER_UNAVAILABLE'],
    [408, 'DISPATCH.CANCELLATION_OUTCOME_UNCERTAIN'],
    [500, 'DISPATCH.CANCELLATION_OUTCOME_UNCERTAIN'],
    [409, 'DISPATCH.CANCELLATION_HANDOVER_STARTED'],
    [404, 'DISPATCH.CANCELLATION_UNCONFIRMED'],
  ])('maps simulator cancel HTTP %s to %s', async (status, code) => {
    const { http, client } = harness();
    http.request.mockResolvedValue({ status, data: {} });

    await expect(
      client.cancel(account(), WAYBILL, 'pkg-1'),
    ).rejects.toMatchObject({ code });
  });
  it('treats a 2xx cancel with a mismatched or non-cancelled body as uncertain', async () => {
    const { http, client } = harness();
    http.request
      .mockResolvedValueOnce({
        status: 200,
        data: { packageRef: 'pkg-1', waybill: WAYBILL, status: 'CREATED' },
      })
      .mockResolvedValueOnce({
        status: 200,
        data: { packageRef: 'other', waybill: WAYBILL, status: 'CANCELLED' },
      });

    for (let i = 0; i < 2; i++)
      await expect(
        client.cancel(account(), WAYBILL, 'pkg-1'),
      ).rejects.toMatchObject({
        code: 'DISPATCH.CANCELLATION_OUTCOME_UNCERTAIN',
      });
  });
  it('refuses cancel for PRODUCTION accounts before any HTTP', async () => {
    const { http, client } = harness();

    await expect(
      client.cancel(
        account('VIETTEL_POST', DeploymentEnvironment.PRODUCTION),
        WAYBILL,
        'pkg-1',
      ),
    ).rejects.toMatchObject({
      code: 'DISPATCH.SIMULATOR_FORBIDDEN_IN_PRODUCTION',
    });
    expect(http.request).not.toHaveBeenCalled();
  });
  it('refuses PRODUCTION accounts and missing configuration before any HTTP', async () => {
    const { http, client } = harness();
    await expect(
      client.create(
        account('VIETTEL_POST', DeploymentEnvironment.PRODUCTION),
        parcel,
      ),
    ).rejects.toMatchObject({
      code: 'DISPATCH.SIMULATOR_FORBIDDEN_IN_PRODUCTION',
    });
    const missing = harness({ DISPATCH_MOCK3PL_TOKEN: '' });
    await expect(
      missing.client.create(account(), parcel),
    ).rejects.toMatchObject({
      code: 'DISPATCH.SIMULATOR_NOT_CONFIGURED',
    });
    expect(http.request).not.toHaveBeenCalled();
    expect(missing.http.request).not.toHaveBeenCalled();
  });
});

describe('Carrier transport routing', () => {
  function routing(transport?: string) {
    const real = {
      create: jest.fn().mockResolvedValue('real'),
      cancel: jest.fn().mockResolvedValue(undefined),
    } as unknown as RealCarrierBookingClient;
    const sim = {
      create: jest.fn().mockResolvedValue('sim'),
      cancel: jest.fn().mockResolvedValue(undefined),
    } as unknown as Mock3plCarrierBookingClient;
    const values: Record<string, string> = transport
      ? { DISPATCH_CARRIER_TRANSPORT: transport }
      : {};
    const router = new RoutingCarrierBookingClient(real, sim, {
      get: (k: string) => values[k],
    } as unknown as ConfigService);
    return { router, real, sim };
  }
  it('defaults to real carriers', async () => {
    const { router } = routing();
    await expect(router.create(account('GHTK'), parcel)).resolves.toBe('real');
  });
  it('uses the simulator only for SANDBOX when explicitly enabled', async () => {
    const { router } = routing('MOCK3PL');
    await expect(router.create(account('GHTK'), parcel)).resolves.toBe('sim');
    await expect(
      router.create(account('GHTK', DeploymentEnvironment.PRODUCTION), parcel),
    ).rejects.toMatchObject({
      code: 'DISPATCH.SIMULATOR_FORBIDDEN_IN_PRODUCTION',
    });
  });
  it('rejects an unknown transport value', async () => {
    const { router } = routing('FAKE');
    await expect(router.create(account('GHTK'), parcel)).rejects.toMatchObject({
      code: 'DISPATCH.INVALID_TRANSPORT',
    });
  });
  it('forwards the persisted cancellation reference through the selected transport', async () => {
    const { router, real, sim } = routing('MOCK3PL');
    await router.cancel(account(), WAYBILL, 'pkg-1');
    expect(sim.cancel).toHaveBeenCalledWith(account(), WAYBILL, 'pkg-1');
    expect(real.cancel).not.toHaveBeenCalled();
  });
});
