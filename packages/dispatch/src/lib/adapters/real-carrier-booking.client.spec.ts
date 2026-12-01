import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DeploymentEnvironment } from '@prisma/client';
import { CARRIER_DEFAULT_ENDPOINTS } from '@orca/catalog';
import { RealCarrierBookingClient } from './real-carrier-booking.client';
import {
  type CarrierBookingAccount,
  type PackedCarrierParcel,
  type CarrierBookingHttpClient,
} from '../ports/carrier-booking.client';

const parcel: PackedCarrierParcel = {
  reference: 'sandbox-parcel-001',
  status: 'PACKED',
  contentsVerified: true,
  weightG: 1234,
  lengthCm: 10,
  widthCm: 12,
  heightCm: 15,
  codVnd: '20000',
  declaredValueVnd: '0',
  content: 'Synthetic parcel',
  serviceCode: '2',
  sender: {
    name: 'Synthetic sender',
    phone: '0900000000',
    address: 'Synthetic pickup',
    province: 'Hà Nội',
    district: 'Cầu Giấy',
    ward: 'Dịch Vọng',
    newAddress: false,
  },
  recipient: {
    name: 'Synthetic recipient',
    phone: '0900000001',
    address: 'Synthetic recipient address',
    province: 'Hà Nội',
    ward: 'Cầu Giấy',
    newAddress: true,
  },
};
function account(
  carrier: 'GHN' | 'GHTK',
  environment: DeploymentEnvironment = DeploymentEnvironment.SANDBOX,
): CarrierBookingAccount {
  return {
    carrier,
    environment,
    baseUrl: CARRIER_DEFAULT_ENDPOINTS[carrier]?.[environment] ?? '',
    apiToken: 'test-only',
    shopId: '123',
  };
}
function harness(env: Record<string, string> = {}) {
  const http: jest.Mocked<CarrierBookingHttpClient> = { request: jest.fn() };
  // An explicit lookup keeps a developer's process.env GHTK_QUOTE_* out of these contracts.
  const config = {
    get: (key: string) => env[key],
  } as unknown as ConfigService;
  return { http, client: new RealCarrierBookingClient(http, config) };
}
describe('Real carrier booking contract', () => {
  it('preserves fractional centimetres for GHTK instead of rejecting measured parcel data', async () => {
    const { http, client } = harness();
    http.request.mockResolvedValue({
      status: 200,
      data: {
        success: true,
        order: { partner_id: parcel.reference, label: 'TEST123' },
      },
    });

    await client.create(account('GHTK'), {
      ...parcel,
      serviceCode: 'road',
      lengthCm: 10.5,
      widthCm: 12.25,
      heightCm: 15.75,
    });

    expect(http.request).toHaveBeenCalledWith(
      expect.objectContaining({
        timeoutMs: 20000,
        data: expect.objectContaining({
          products: [
            expect.objectContaining({
              length: 10.5,
              width: 12.25,
              height: 15.75,
            }),
          ],
        }),
      }),
    );
  });

  it('continues to reject fractional centimetres for GHN before sending a request', async () => {
    const { http, client } = harness();

    await expect(
      client.create(account('GHN'), { ...parcel, lengthCm: 10.5 }),
    ).rejects.toMatchObject({ code: 'DISPATCH.INVALID_PACKED_MEASUREMENTS' });
    expect(http.request).not.toHaveBeenCalled();
  });

  it.each(['GHN', 'GHTK'] as const)(
    'forwards bounded delivery instructions to %s with sender-paid collection',
    async (carrier) => {
      const { http, client } = harness();
      http.request.mockResolvedValue({
        status: 200,
        data:
          carrier === 'GHN'
            ? { code: 200, data: { order_code: 'TEST123' } }
            : {
                success: true,
                order: { partner_id: parcel.reference, label: 'TEST123' },
              },
      });
      await client.create(account(carrier), {
        ...parcel,
        serviceCode: carrier === 'GHN' ? '2' : 'road',
        deliveryNote: 'Call before delivery',
      });
      expect(http.request).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining(
            carrier === 'GHN'
              ? {
                  note: 'Call before delivery',
                  cod_amount: 20000,
                  payment_type_id: 1,
                }
              : {
                  order: expect.objectContaining({
                    note: 'Call before delivery',
                    pick_money: 20000,
                    is_freeship: 1,
                  }),
                },
          ),
        }),
      );
    },
  );
  it.each(['GHN', 'GHTK'] as const)(
    'blocks production URL for a %s sandbox account before HTTP',
    async (carrier) => {
      const { http, client } = harness();
      await expect(
        client.lookup(
          {
            ...account(carrier),
            baseUrl: account(carrier, DeploymentEnvironment.PRODUCTION).baseUrl,
          },
          parcel.reference,
        ),
      ).rejects.toMatchObject({
        code: 'DISPATCH.ENVIRONMENT_ENDPOINT_MISMATCH',
      });
      expect(http.request).not.toHaveBeenCalled();
    },
  );
  it.each(['GHN', 'GHTK'] as const)(
    'blocks arbitrary URL/redirect input for %s',
    async (carrier) => {
      const { http, client } = harness();
      await expect(
        client.lookup(
          { ...account(carrier), baseUrl: 'https://untrusted.example' },
          parcel.reference,
        ),
      ).rejects.toMatchObject({
        code: 'DISPATCH.ENVIRONMENT_ENDPOINT_MISMATCH',
      });
      expect(http.request).not.toHaveBeenCalled();
    },
  );
  it('blocks parcels without verified PACKED evidence', async () => {
    const { http, client } = harness();
    await expect(
      client.create(account('GHN'), {
        ...parcel,
        contentsVerified: false,
      } as unknown as PackedCarrierParcel),
    ).rejects.toMatchObject({ code: 'DISPATCH.PACKED_EVIDENCE_REQUIRED' });
    expect(http.request).not.toHaveBeenCalled();
  });
  it.each([DeploymentEnvironment.SANDBOX, DeploymentEnvironment.PRODUCTION])(
    'maps GHN measurements, reference, COD and address version in %s',
    async (environment) => {
      const { http, client } = harness();
      http.request.mockResolvedValue({
        status: 200,
        data: { code: 200, data: { order_code: 'TEST123' } },
      });
      await expect(
        client.create(account('GHN', environment), parcel),
      ).resolves.toEqual({
        trackingNumber: 'TEST123',
        reference: parcel.reference,
      });
      expect(http.request).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'POST',
          url:
            account('GHN', environment).baseUrl + '/v2/shipping-order/create',
          headers: expect.objectContaining({ ShopId: '123' }),
          data: expect.objectContaining({
            client_order_code: parcel.reference,
            weight: 1234,
            payment_type_id: 1,
            cod_amount: 20000,
            insurance_value: 0,
            is_new_to_address: true,
            to_district_name: '',
            from_district_name: 'Cầu Giấy',
            to_ward_name: 'Cầu Giấy',
          }),
        }),
      );
    },
  );
  it.each([DeploymentEnvironment.SANDBOX, DeploymentEnvironment.PRODUCTION])(
    'maps GHTK units and explicit sender-paid freight in %s',
    async (environment) => {
      const { http, client } = harness();
      http.request.mockResolvedValue({
        status: 200,
        data: {
          success: true,
          order: { partner_id: parcel.reference, label: 'S1.TEST.123' },
        },
      });
      await client.create(account('GHTK', environment), {
        ...parcel,
        serviceCode: 'road',
      });
      expect(http.request).toHaveBeenCalledWith(
        expect.objectContaining({
          url:
            account('GHTK', environment).baseUrl + '/services/shipment/order',
          data: {
            products: [expect.objectContaining({ weight: 1.234, quantity: 1 })],
            order: expect.objectContaining({
              weight_option: 'kilogram',
              total_weight: 1.234,
              is_freeship: 1,
              pick_money: 20000,
              value: 1,
              id: parcel.reference,
            }),
          },
        }),
      );
    },
  );
  it.each([500, 503, 408, 429])(
    'does not retry create after HTTP %s and exposes no raw response',
    async (status) => {
      const { http, client } = harness();
      http.request.mockResolvedValue({
        status,
        data: { message: 'private token or address' },
      });
      await expect(client.create(account('GHN'), parcel)).rejects.toMatchObject(
        { code: 'DISPATCH.CARRIER_OUTCOME_UNCERTAIN', retryable: false },
      );
      expect(http.request).toHaveBeenCalledTimes(1);
    },
  );
  it.each([400, 401, 403])(
    'rejects HTTP %s without a fake success',
    async (status) => {
      const { http, client } = harness();
      http.request.mockResolvedValue({ status, data: { code: status } });
      await expect(client.create(account('GHN'), parcel)).rejects.toMatchObject(
        { code: 'DISPATCH.CARRIER_REJECTED' },
      );
    },
  );
  describe('GHTK production quote override', () => {
    const quoteEnv = {
      GHTK_QUOTE_BASE_URL: 'https://services.giaohangtietkiem.vn',
      GHTK_QUOTE_TOKEN: 'test-only-quote',
    };
    const created = {
      success: true,
      order: { partner_id: parcel.reference, label: 'TEST123', fee: 20000 },
    };
    const found = {
      success: true,
      order: {
        partner_id: parcel.reference,
        label_id: 'TEST123',
        ship_money: 20000,
      },
    };

    it.each([
      { name: 'override on, sandbox', env: quoteEnv, mode: 'SANDBOX', fee: {} },
      {
        name: 'override off, sandbox',
        env: {},
        mode: 'SANDBOX',
        fee: { chargedFeeVnd: '20000' },
      },
      {
        name: 'override on, production account',
        env: quoteEnv,
        mode: 'PRODUCTION',
        fee: { chargedFeeVnd: '20000' },
      },
    ] as const)(
      'reports the create and lookup fee correctly: $name',
      async ({ env, mode, fee }) => {
        const { http, client } = harness(env);
        const ghtk = account('GHTK', mode);
        const expected = {
          trackingNumber: 'TEST123',
          reference: parcel.reference,
          ...fee,
        };

        http.request.mockResolvedValueOnce({ status: 200, data: created });
        await expect(
          client.create(ghtk, { ...parcel, serviceCode: 'road' }),
        ).resolves.toEqual(expected);

        http.request.mockResolvedValueOnce({ status: 200, data: found });
        await expect(client.lookup(ghtk, parcel.reference)).resolves.toEqual(
          expected,
        );
        // Booking keeps the account's own endpoint and token in every mode.
        for (const [request] of http.request.mock.calls) {
          expect(request.url.startsWith(`${ghtk.baseUrl}/`)).toBe(true);
          expect(request.headers).toMatchObject({ Token: 'test-only' });
        }
      },
    );
  });

  describe('GHN production quote override', () => {
    it.each([
      {
        name: 'on',
        env: {
          GHN_QUOTE_BASE_URL: 'https://online-gateway.ghn.vn/shiip/public-api',
          GHN_QUOTE_TOKEN: 'test-only-quote',
        },
        fee: {},
      },
      { name: 'off', env: {}, fee: { chargedFeeVnd: '20000' } },
      {
        name: 'on for GHTK only',
        env: { GHTK_QUOTE_TOKEN: 'test-only-quote' },
        fee: { chargedFeeVnd: '20000' },
      },
    ])(
      'reports the GHN create and lookup fee correctly: override $name',
      async ({ env, fee }) => {
        const { http, client } = harness(env as Record<string, string>);
        const ghn = account('GHN');
        const expected = {
          trackingNumber: 'TEST123',
          reference: parcel.reference,
          ...fee,
        };
        const order = {
          order_code: 'TEST123',
          client_order_code: parcel.reference,
          total_fee: 20000,
        };
        http.request.mockResolvedValue({
          status: 200,
          data: { code: 200, data: order },
        });

        await expect(client.create(ghn, parcel)).resolves.toEqual(expected);
        await expect(client.lookup(ghn, parcel.reference)).resolves.toEqual(
          expected,
        );
        for (const [request] of http.request.mock.calls) {
          expect(request.url.startsWith(`${ghn.baseUrl}/`)).toBe(true);
          expect(request.headers).toMatchObject({ Token: 'test-only' });
        }
      },
    );
  });

  describe('GHTK Express value limit', () => {
    const ghtkParcel = { ...parcel, serviceCode: 'road' };
    it('accepts GHTK declared values above the GHN five-million cap', async () => {
      const { http, client } = harness();
      http.request.mockResolvedValue({
        status: 200,
        data: {
          success: true,
          order: { partner_id: parcel.reference, label: 'TEST123' },
        },
      });

      await client.create(account('GHTK'), {
        ...ghtkParcel,
        declaredValueVnd: '6000000',
        codVnd: '0',
      });

      expect(http.request).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            order: expect.objectContaining({ value: 6000000 }),
          }),
        }),
      );
    });
    it('retains GHN declared-value validation before HTTP', async () => {
      const { http, client } = harness();

      await expect(
        client.create(account('GHN'), {
          ...parcel,
          declaredValueVnd: '5000001',
        }),
      ).rejects.toMatchObject({ code: 'DISPATCH.INVALID_PROVIDER_AMOUNT' });
      expect(http.request).not.toHaveBeenCalled();
    });
    it.each([
      { declaredValueVnd: '0', sent: 1 },
      { declaredValueVnd: '1', sent: 1 },
      { declaredValueVnd: '100000', sent: 100000 },
    ])(
      'sends GHTK goods value $sent when the order declares $declaredValueVnd',
      async ({ declaredValueVnd, sent }) => {
        const { http, client } = harness();
        http.request.mockResolvedValue({
          status: 200,
          data: {
            success: true,
            order: { partner_id: parcel.reference, label: 'TEST123' },
          },
        });
        const input = { ...ghtkParcel, declaredValueVnd };

        await client.create(account('GHTK'), input);

        expect(http.request).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              order: expect.objectContaining({
                value: sent,
                pick_money: 20000,
              }),
            }),
          }),
        );
        expect(input.declaredValueVnd).toBe(declaredValueVnd);
      },
    );

    it('rejects with DISPATCH.CARRIER_VALUE_LIMIT_EXCEEDED before calling GHTK when declared value + COD reaches 20,000,000', async () => {
      const { http, client } = harness();

      await expect(
        client.create(account('GHTK'), {
          ...ghtkParcel,
          codVnd: '15000000',
          declaredValueVnd: '5000000',
        }),
      ).rejects.toMatchObject({
        code: 'DISPATCH.CARRIER_VALUE_LIMIT_EXCEEDED',
        category: 'BUSINESS_RULE',
        retryable: false,
      });
      expect(http.request).not.toHaveBeenCalled();
    });
    it('books with GHTK when declared value + COD stays just below 20,000,000', async () => {
      const { http, client } = harness();
      http.request.mockResolvedValue({
        status: 200,
        data: {
          success: true,
          order: { partner_id: parcel.reference, label: 'TEST123' },
        },
      });

      await expect(
        client.create(account('GHTK'), {
          ...ghtkParcel,
          codVnd: '14999999',
          declaredValueVnd: '5000000',
        }),
      ).resolves.toMatchObject({ trackingNumber: 'TEST123' });
    });
    it('does not apply the GHTK limit to GHN bookings', async () => {
      const { http, client } = harness();
      http.request.mockResolvedValue({
        status: 200,
        data: { code: 200, data: { order_code: 'TEST123' } },
      });

      await expect(
        client.create(account('GHN'), {
          ...parcel,
          codVnd: '15000000',
          declaredValueVnd: '5000000',
        }),
      ).resolves.toMatchObject({ trackingNumber: 'TEST123' });
    });
  });
  describe('carrier rejection logging', () => {
    afterEach(() => jest.restoreAllMocks());
    it.each([
      [
        'GHN',
        '2',
        { code: 400, message: 'Số điện thoại 0912345678 không hợp lệ' },
      ],
      [
        'GHTK',
        'road',
        { success: false, message: 'Số điện thoại 0912345678 không hợp lệ' },
      ],
    ] as const)(
      'logs a masked %s rejection reason and returns only DISPATCH.CARRIER_REJECTED',
      async (carrier, serviceCode, data) => {
        const { http, client } = harness();
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        http.request.mockResolvedValue({ status: 200, data });

        const failure = client.create(account(carrier), {
          ...parcel,
          serviceCode,
        });

        await expect(failure).rejects.toMatchObject({
          code: 'DISPATCH.CARRIER_REJECTED',
          details: undefined,
        });
        await expect(failure).rejects.not.toMatchObject({
          message: expect.stringContaining('không hợp lệ'),
        });
        expect(warn).toHaveBeenCalledWith(
          expect.objectContaining({
            event: 'carrier_request_rejected',
            carrier,
            bookingRef: parcel.reference,
            carrierMessage: 'Số điện thoại *** không hợp lệ',
          }),
        );
        expect(JSON.stringify(warn.mock.calls)).not.toContain('0912345678');
      },
    );
    it('logs the carrier host and HTTP status for a non-2xx refusal', async () => {
      const { http, client } = harness();
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      http.request.mockResolvedValue({
        status: 400,
        data: { code: 400, message: 'Invalid ward' },
      });

      await expect(client.create(account('GHN'), parcel)).rejects.toMatchObject(
        { code: 'DISPATCH.CARRIER_REJECTED' },
      );
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          httpStatus: 400,
          carrierCode: '400',
          carrierMessage: 'Invalid ward',
        }),
      );
    });
  });
  it('treats a successful HTTP response without a tracking number as uncertain', async () => {
    const { http, client } = harness();
    http.request.mockResolvedValue({
      status: 200,
      data: { code: 200, data: {} },
    });
    await expect(client.create(account('GHN'), parcel)).rejects.toMatchObject({
      code: 'DISPATCH.CARRIER_OUTCOME_UNCERTAIN',
    });
  });
  it.each(['GHN', 'GHTK'] as const)(
    'looks up stable reference and validates provider ownership for %s',
    async (carrier) => {
      const { http, client } = harness();
      http.request.mockResolvedValue({
        status: 200,
        data:
          carrier === 'GHN'
            ? {
                code: 200,
                data: {
                  client_order_code: parcel.reference,
                  order_code: 'TEST123',
                },
              }
            : {
                success: true,
                order: { partner_id: parcel.reference, label_id: 'TEST123' },
              },
      });
      await expect(
        client.lookup(account(carrier), parcel.reference),
      ).resolves.toEqual({
        trackingNumber: 'TEST123',
        reference: parcel.reference,
      });
      http.request.mockResolvedValue({
        status: 200,
        data:
          carrier === 'GHN'
            ? {
                code: 200,
                data: { client_order_code: 'different', order_code: 'TEST123' },
              }
            : {
                success: true,
                order: { partner_id: 'different', label_id: 'TEST123' },
              },
      });
      await expect(
        client.lookup(account(carrier), parcel.reference),
      ).rejects.toMatchObject({ code: 'DISPATCH.LOOKUP_REFERENCE_MISMATCH' });
    },
  );
  describe('reported booking fee', () => {
    it('returns GHN total_fee from Create Order', async () => {
      const { http, client } = harness();
      http.request.mockResolvedValue({
        status: 200,
        data: { code: 200, data: { order_code: 'TEST123', total_fee: 33000 } },
      });

      await expect(client.create(account('GHN'), parcel)).resolves.toEqual({
        trackingNumber: 'TEST123',
        reference: parcel.reference,
        chargedFeeVnd: '33000',
      });
    });

    it('adds GHTK insurance_fee to the shipping fee returned by Create Order', async () => {
      const { http, client } = harness();
      http.request.mockResolvedValue({
        status: 200,
        data: {
          success: true,
          order: {
            partner_id: parcel.reference,
            label: 'TEST123',
            fee: '30400',
            insurance_fee: '15000',
          },
        },
      });

      await expect(
        client.create(account('GHTK'), { ...parcel, serviceCode: 'road' }),
      ).resolves.toMatchObject({ chargedFeeVnd: '45400' });
    });

    it('sums GHTK ship_money, insurance and ext_fees from the order status lookup', async () => {
      const { http, client } = harness();
      http.request.mockResolvedValue({
        status: 200,
        data: {
          success: true,
          order: {
            partner_id: parcel.reference,
            label_id: 'TEST123',
            ship_money: '16500',
            insurance: '16500',
            ext_fees: [{ type: 'fragile_fee', amount: 5000 }],
          },
        },
      });

      await expect(
        client.lookup(account('GHTK'), parcel.reference),
      ).resolves.toMatchObject({ chargedFeeVnd: '38000' });
    });

    it.each([
      ['a malformed component', { fee: '30400', insurance_fee: 'n/a' }],
      ['a zero total', { fee: '0', insurance_fee: '0' }],
    ])(
      'omits the fee when GHTK reports %s so the frozen quote is billed',
      async (_case, fees) => {
        const { http, client } = harness();
        http.request.mockResolvedValue({
          status: 200,
          data: {
            success: true,
            order: { partner_id: parcel.reference, label: 'TEST123', ...fees },
          },
        });

        const waybill = await client.create(account('GHTK'), {
          ...parcel,
          serviceCode: 'road',
        });

        expect(waybill.chargedFeeVnd).toBeUndefined();
      },
    );
  });
  it('never assumes absence from GHTK HTTP 200/success:false', async () => {
    const { http, client } = harness();
    http.request.mockResolvedValue({ status: 200, data: { success: false } });
    await expect(
      client.lookup(account('GHTK'), parcel.reference),
    ).rejects.toMatchObject({ code: 'DISPATCH.LOOKUP_UNRESOLVED' });
    expect(http.request).toHaveBeenCalledTimes(1);
  });
  it('requires GHN per-order cancellation result, even if top-level code is 200', async () => {
    const { http, client } = harness();
    http.request.mockResolvedValue({
      status: 200,
      data: { code: 200, data: [{ order_code: 'TEST123', result: false }] },
    });
    await expect(
      client.cancel(account('GHN'), 'TEST123'),
    ).rejects.toMatchObject({ code: 'DISPATCH.CANCELLATION_UNCONFIRMED' });
    http.request.mockResolvedValue({
      status: 200,
      data: { code: 200, data: [{ order_code: 'TEST123', result: true }] },
    });
    await expect(
      client.cancel(account('GHN'), 'TEST123'),
    ).resolves.toBeUndefined();
    expect(http.request).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: {
          order_codes: ['TEST123'],
          reason_code: 'GHN-CANCEL-OTHER',
          reason: 'ORCA cancellation request',
        },
      }),
    );
  });
  it('requires GHTK success:true for confirmed cancellation', async () => {
    const { http, client } = harness();
    http.request.mockResolvedValue({ status: 200, data: { success: false } });
    await expect(
      client.cancel(account('GHTK'), 'S1.TEST.123'),
    ).rejects.toMatchObject({ code: 'DISPATCH.CANCELLATION_UNCONFIRMED' });
    http.request.mockResolvedValue({ status: 200, data: { success: true } });
    await client.cancel(account('GHTK'), 'S1.TEST.123');
    expect(http.request).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'POST',
        url: account('GHTK').baseUrl + '/services/shipment/cancel/S1.TEST.123',
      }),
    );
  });
});

describe('Carrier tracking read projection', () => {
  it('reads GHN detail with identity and source time, excluding contact and financial fields', async () => {
    const { http, client } = harness();
    http.request.mockResolvedValue({
      status: 200,
      data: {
        code: 200,
        data: {
          order_code: 'TEST123',
          status: 'delivered',
          updated_date: '2026-11-01T00:00:00Z',
          to_phone: 'private',
          cod_amount: 1000,
        },
      },
    });
    expect(await client.track(account('GHN'), 'TEST123')).toEqual({
      trackingNumber: 'TEST123',
      status: 'DELIVERED',
      eventCode: 'delivered',
      eventTime: '2026-11-01T00:00:00.000Z',
    });
    expect(http.request).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'GET',
        params: { order_code: 'TEST123' },
      }),
    );
  });
  it('normalizes GHTK status and Vietnam source timestamp', async () => {
    const { http, client } = harness();
    http.request.mockResolvedValue({
      status: 200,
      data: {
        success: true,
        order: {
          label_id: 'S1.A1.17373471',
          status: '21',
          modified: '2026-11-01 07:00:00',
        },
      },
    });
    expect(await client.track(account('GHTK'), 'S1.A1.17373471')).toEqual({
      trackingNumber: 'S1.A1.17373471',
      status: 'RETURNED',
      eventCode: '21',
      eventTime: '2026-11-01T00:00:00.000Z',
    });
  });
  it.each([
    {
      order_code: 'OTHER',
      status: 'delivered',
      updated_date: '2026-11-01T00:00:00Z',
    },
    {
      order_code: 'TEST123',
      status: 'new-unknown-code',
      updated_date: '2026-11-01T00:00:00Z',
    },
    { order_code: 'TEST123', status: 'delivered' },
  ])('rejects mismatched or incomplete source evidence %#', async (data) => {
    const { http, client } = harness();
    http.request.mockResolvedValue({ status: 200, data: { code: 200, data } });
    await expect(client.track(account('GHN'), 'TEST123')).rejects.toThrow();
  });
});
