import { ApplicationError } from '@orca/shared';

import {
  type OrderFreightRow,
  type Origin,
  type ProjectedSellerOrder,
  type Tier,
  type TierResult,
} from '../shared/entities';
import {
  EstimateLimitPort,
  OrderFreightProjectionPort,
  OrderParcelQuotePort,
} from '../shared/ports';
import {
  SYNTHETIC_SELLER_B_TENANT_ID,
  SYNTHETIC_WAREHOUSE_OUTSIDE_CONTRACT_ID,
  SYNTHETIC_WAREHOUSE_PRIMARY_ID,
  makeActorScope,
  makeMixedSelection,
  makeOrderFreightState,
  makeOrigin,
  makeProjectedChild,
} from '../shared/test-fixtures';
import { OrderFreightService } from './order-freight.service';

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`Expected item at index ${index}`);
  }
  return item;
}

function createOrderHarness(
  options: {
    readonly projectSequence?: readonly (readonly ProjectedSellerOrder[])[];
    readonly quoteHandler?: (
      input: {
        originWarehouseId: string;
        parcel: { weightG: number };
        codVnd: string;
        declaredValueVnd: string;
      },
      tier: Tier,
    ) => Promise<{
      origin: Origin;
      quotedAt: string;
      refreshAfter: string;
      result: TierResult;
    }>;
    readonly limitConsume?: jest.Mock<Promise<void>, [unknown, number?]>;
  } = {},
) {
  let projectCall = 0;
  const sequence = options.projectSequence ?? [makeMixedSelection().orders];
  const projectMock = jest.fn(
    async (_actor: unknown, orderIds: readonly string[]) => {
      const idx = Math.min(projectCall, sequence.length - 1);
      projectCall += 1;
      const rows = sequence[idx] ?? [];
      const wanted = new Set(orderIds);
      return rows.filter((row) => wanted.has(row.orderId));
    },
  );
  const projectionPort: OrderFreightProjectionPort = {
    project: projectMock,
  };

  const quoteTierMock = jest.fn(async (_actor, input, tier: Tier) => {
    if (options.quoteHandler) {
      return options.quoteHandler(input, tier);
    }
    return {
      origin: makeOrigin(),
      quotedAt: '2026-11-28T03:35:00.000Z',
      refreshAfter: '2026-11-28T03:40:00.000Z',
      result: {
        tier,
        status: 'QUOTED',
        amountVnd: '32000',
        deliveryDays: 2,
      } satisfies TierResult,
    };
  });
  const parcelQuotePort: OrderParcelQuotePort = {
    quoteTier: quoteTierMock,
  };

  const consumeMock =
    options.limitConsume ?? jest.fn().mockResolvedValue(undefined);
  const limitPort: EstimateLimitPort = {
    consume: consumeMock,
  };

  const service = new OrderFreightService(
    projectionPort,
    parcelQuotePort,
    limitPort,
  );

  return {
    service,
    projectMock,
    quoteTierMock,
    consumeMock,
  };
}

describe('OrderFreightService (C06 D6/A8-A10)', () => {
  it('D11 reads recorded, approved and changed-price parcels without any quote or charge', async () => {
    const approved = { state: 'APPROVED', amountVnd: '23000' } as const;
    const changed = {
      state: 'REVIEW_REQUIRED',
      reason: 'PRICE_CHANGED',
      previousAmountVnd: '23000',
      newAmountVnd: '26000',
      canChoose: true,
    } as const;
    const children = [
      makeProjectedChild({ sellerReviewFreight: approved }),
      makeProjectedChild({ sellerReviewFreight: changed }),
      makeProjectedChild({
        sellerReviewFreight: approved,
        recordedFreight: {
          billableEventId: 'fee',
          amountVnd: '27000',
          recordedAt: '2026-11-28T05:04:00.000Z',
        },
      }),
    ].map((child, i) => ({
      ...child,
      sequenceNo: (i + 1) * 2,
      fulfillmentOrderId: child.fulfillmentOrderId.slice(0, -1) + (i + 1),
    }));
    const order = makeOrderFreightState({
      dispatchMode: 'SELLER_REVIEW',
      children,
    });
    const h = createOrderHarness({ projectSequence: [[order]] });
    const actor = makeActorScope();
    for (const rows of [
      await h.service.status(actor, [order.orderId], true),
      await h.service.lookup(actor, [{ orderId: order.orderId }], true),
    ]) {
      expect(rows[0]).toMatchObject({
        parcelCount: 3,
        recorded: { count: 1, subtotalVnd: '27000' },
        estimated: { count: 0, subtotalVnd: null },
        parcels: [
          { parcelNumber: 2, freight: approved },
          { parcelNumber: 4, freight: changed },
          { freight: { state: 'RECORDED', amountVnd: '27000' } },
        ],
      });
    }
    expect(h.projectMock).toHaveBeenCalledWith(actor, [order.orderId], true);
    expect(h.quoteTierMock).not.toHaveBeenCalled();
    expect(h.consumeMock).not.toHaveBeenCalled();
  });

  it.each([
    [true, false, 'BOOKING_PENDING'],
    [false, true, 'RECORDED_FEE_MISSING'],
  ] as const)(
    'D11 keeps the approved price and booking evidence until a fee is recorded (%s, %s)',
    async (hasPending, hasConfirmed, bookingState) => {
      const approved = { state: 'APPROVED', amountVnd: '23000' } as const;
      const order = makeOrderFreightState({
        children: [
          makeProjectedChild({
            sellerReviewFreight: approved,
            outboundShipment: {
              hasPending,
              hasConfirmed,
              fingerprint: 'booking',
            },
          }),
        ],
      });
      const h = createOrderHarness({ projectSequence: [[order]] });
      const rows = await h.service.status(
        makeActorScope(),
        [order.orderId],
        true,
      );
      expect(rows[0]).toMatchObject({
        parcels: [{ freight: { ...approved, bookingState } }],
      });
    },
  );

  it('D11 prefers the saved approval if a late lookup started before the seller confirmed', async () => {
    const before = makeOrderFreightState({ children: [makeProjectedChild()] });
    const approved = { state: 'APPROVED', amountVnd: '23000' } as const;
    const after = {
      ...before,
      children: [makeProjectedChild({ sellerReviewFreight: approved })],
    };
    const h = createOrderHarness({ projectSequence: [[before], [after]] });
    const rows = await h.service.lookup(
      makeActorScope(),
      [{ orderId: before.orderId }],
      true,
    );
    expect(rows[0]).toMatchObject({
      parcels: [{ freight: approved }],
      estimated: { count: 0, subtotalVnd: null },
    });
    expect(h.projectMock).toHaveBeenLastCalledWith(
      makeActorScope(),
      [before.orderId],
      true,
    );
  });

  it('status() reads DB projection for up to 50 orders with 0 carrier calls and 0 rate-limit charges', async () => {
    const fixture = makeMixedSelection();
    const firstOrder = at(fixture.orders, 1);
    const orders = fixture.expectedStatusOrderIds.map((orderId, i) =>
      i === 0
        ? { ...firstOrder, orderId }
        : makeOrderFreightState({ orderId, sourceRevision: `rev-${i}` }),
    );
    const h = createOrderHarness({ projectSequence: [orders] });

    const rows = await h.service.status(
      makeActorScope(),
      fixture.expectedStatusOrderIds,
    );

    expect(rows).toHaveLength(50);
    expect(h.quoteTierMock).not.toHaveBeenCalled();
    expect(h.consumeMock).not.toHaveBeenCalled();
    expect(rows[0]).toMatchObject({
      state: 'VISIBLE',
      recorded: { count: 1, subtotalVnd: '35000' },
      estimated: { count: 0, subtotalVnd: null },
    });
    expect(rows[1]).toMatchObject({
      state: 'VISIBLE',
      parcelCount: null,
      parcels: [
        {
          fulfillmentOrderId: null,
          freight: {
            state: 'NEEDS_INPUT',
            fields: ['origin', 'parcel', 'oneParcelConfirmation'],
          },
        },
      ],
    });
  });

  it('lookup() handles mixed selection: recorded fallback=0 calls, split 1/2 quotes only unbooked parcel 2 without summing, foreign order=NOT_FOUND', async () => {
    const fixture = makeMixedSelection();
    const h = createOrderHarness({ projectSequence: [fixture.orders] });
    const o0 = at(fixture.orders, 0);
    const o1 = at(fixture.orders, 1);
    const o2 = at(fixture.orders, 2);
    const o3 = at(fixture.orders, 3);
    const foreignOrderId = at(fixture.expectedBulkOrderIds, 4);

    const rows = await h.service.lookup(makeActorScope(), [
      {
        orderId: o0.orderId,
        assumptions: [
          {
            fulfillmentOrderId: null,
            originWarehouseId: SYNTHETIC_WAREHOUSE_PRIMARY_ID,
            parcel: {
              weightG: 500,
              lengthCm: 20,
              widthCm: 15,
              heightCm: 10,
              itemCount: 1,
            },
          },
        ],
      },
      { orderId: o1.orderId }, // fallbackRecorded: 35000 -> 0 carrier calls!
      {
        orderId: o2.orderId, // halfRecordedSplit: parcel 1 recorded 20000, parcel 2 needs assumption
        assumptions: [
          {
            fulfillmentOrderId: '00001050-0000-4000-8000-000000000003',
            parcel: {
              weightG: 400,
              lengthCm: 18,
              widthCm: 12,
              heightCm: 8,
              itemCount: 1,
            },
          },
        ],
      },
      { orderId: o3.orderId }, // packed unbooked parcel -> uses packed evidence
      { orderId: foreignOrderId }, // foreign order
    ]);

    expect(rows.map((r) => r.orderId)).toEqual(fixture.expectedBulkOrderIds);
    expect(h.consumeMock).toHaveBeenCalledTimes(3);
    expect(h.consumeMock).toHaveBeenNthCalledWith(1, expect.any(Object), 1);
    expect(h.consumeMock).toHaveBeenNthCalledWith(2, expect.any(Object), 1);
    expect(h.consumeMock).toHaveBeenNthCalledWith(3, expect.any(Object), 1);
    expect(h.quoteTierMock).toHaveBeenCalledTimes(fixture.expectedCarrierCalls);

    const recordedRow = at(rows, 1) as Extract<
      OrderFreightRow,
      { state: 'VISIBLE' }
    >;
    expect(recordedRow.recorded).toEqual({ count: 1, subtotalVnd: '35000' });
    expect(recordedRow.estimated).toEqual({ count: 0, subtotalVnd: null });

    const splitRow = at(rows, 2) as Extract<
      OrderFreightRow,
      { state: 'VISIBLE' }
    >;
    expect(splitRow.parcelCount).toBe(2);
    expect(splitRow.recorded).toEqual({ count: 1, subtotalVnd: '20000' });
    expect(splitRow.estimated).toEqual({ count: 1, subtotalVnd: '32000' });
    expect(at(splitRow.parcels, 0).freight.state).toBe('RECORDED');
    expect(at(splitRow.parcels, 1).freight).toMatchObject({
      state: 'ESTIMATED',
      basis: 'ASSUMED',
      amountVnd: '32000',
    });

    expect(rows[4]).toEqual({
      orderId: foreignOrderId,
      state: 'NOT_FOUND',
    });
  });

  it('prefers RECORDED over late ESTIMATED when booking confirms mid-flight during carrier lookup', async () => {
    const initial = makeOrderFreightState({
      orderId: '00001030-0000-4000-8000-000000000005',
      children: [
        makeProjectedChild({
          fulfillmentOrderId: '00001050-0000-4000-8000-000000000005',
        }),
      ],
    });
    const refreshedConfirmed = makeOrderFreightState({
      orderId: '00001030-0000-4000-8000-000000000005',
      children: [
        makeProjectedChild({
          fulfillmentOrderId: '00001050-0000-4000-8000-000000000005',
          outboundShipment: {
            hasConfirmed: true,
            hasPending: false,
            fingerprint: 's-confirmed',
          },
          recordedFreight: {
            billableEventId: '00001295-0000-4000-8000-000000000099',
            amountVnd: '35000',
            recordedAt: '2026-11-28T03:35:05.000Z',
          },
        }),
      ],
    });
    const h = createOrderHarness({
      projectSequence: [[initial], [refreshedConfirmed]],
    });

    const rows = await h.service.lookup(makeActorScope(), [
      { orderId: initial.orderId },
    ]);
    const row = at(rows, 0);
    expect(row.state).toBe('VISIBLE');
    if (row.state === 'VISIBLE') {
      expect(row.recorded).toEqual({ count: 1, subtotalVnd: '35000' });
      expect(row.estimated).toEqual({ count: 0, subtotalVnd: null });
      expect(at(row.parcels, 0).freight).toEqual({
        state: 'RECORDED',
        amountVnd: '35000',
        recordedAt: '2026-11-28T03:35:05.000Z',
      });
    }
  });

  it('returns ORDER_DATA_CHANGED when an unbooked order changes version/tier mid-flight without booking', async () => {
    const initial = makeOrderFreightState({
      orderId: '00001030-0000-4000-8000-000000000006',
      version: 1,
      children: [makeProjectedChild()],
    });
    const mutated = makeOrderFreightState({
      orderId: '00001030-0000-4000-8000-000000000006',
      version: 2,
      children: [makeProjectedChild()],
    });
    const h = createOrderHarness({
      projectSequence: [[initial], [mutated]],
    });

    const rows = await h.service.lookup(makeActorScope(), [
      { orderId: initial.orderId },
    ]);
    const row = at(rows, 0);
    expect(row.state).toBe('VISIBLE');
    if (row.state === 'VISIBLE') {
      expect(at(row.parcels, 0).freight).toEqual({
        state: 'UNAVAILABLE',
        reason: 'ORDER_DATA_CHANGED',
      });
    }
  });

  it('never lets request assumption override packed dimensions, and keeps CANCELLED order recorded fees visible with 0 carrier calls', async () => {
    const packedOrder = makeOrderFreightState({
      orderId: '00001030-0000-4000-8000-000000000007',
      children: [
        makeProjectedChild({
          fulfillmentOrderId: '00001050-0000-4000-8000-000000000007',
          packing: {
            id: 'pack-1',
            version: 1,
            packedAt: '2026-11-28T03:00:00.000Z',
            contentVerifiedAt: '2026-11-28T03:00:00.000Z',
            actualWeightG: 800,
            actualLengthCm: '20.2',
            actualWidthCm: 15,
            actualHeightCm: 10,
          },
        }),
      ],
    });
    const cancelledRecorded = makeOrderFreightState({
      orderId: '00001030-0000-4000-8000-000000000008',
      status: 'CANCELLED',
      children: [
        makeProjectedChild({
          outboundShipment: {
            hasConfirmed: false,
            hasPending: false,
            fingerprint: 's:CANCELLED:2:TRK-1',
          },
          recordedFreight: {
            billableEventId: 'ev-cancelled',
            amountVnd: '35000',
            recordedAt: '2026-11-28T03:10:00+00:00',
          },
        }),
      ],
    });
    const withdrawalOrder = makeOrderFreightState({
      orderId: '00001030-0000-4000-8000-000000000009',
      kind: 'WITHDRAWAL',
      children: [],
    });

    const h = createOrderHarness({
      projectSequence: [[packedOrder, cancelledRecorded, withdrawalOrder]],
    });

    const rows = await h.service.lookup(makeActorScope(), [
      {
        orderId: packedOrder.orderId,
        assumptions: [
          {
            fulfillmentOrderId: '00001050-0000-4000-8000-000000000007',
            parcel: {
              weightG: 100,
              lengthCm: 5,
              widthCm: 5,
              heightCm: 5,
              itemCount: 1,
            },
          },
        ],
      },
      { orderId: cancelledRecorded.orderId },
      { orderId: withdrawalOrder.orderId },
    ]);

    expect(h.quoteTierMock).toHaveBeenCalledTimes(1);
    expect(h.quoteTierMock).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        parcel: {
          weightG: 800,
          lengthCm: 21,
          widthCm: 15,
          heightCm: 10,
          itemCount: 1,
        },
      }),
      'ECONOMY',
    );
    expect(
      at(
        (at(rows, 0) as Extract<OrderFreightRow, { state: 'VISIBLE' }>).parcels,
        0,
      ).freight,
    ).toMatchObject({
      state: 'ESTIMATED',
      basis: 'PACKED',
    });
    expect(
      at(
        (at(rows, 1) as Extract<OrderFreightRow, { state: 'VISIBLE' }>).parcels,
        0,
      ).freight,
    ).toEqual({
      state: 'RECORDED',
      amountVnd: '35000',
      recordedAt: '2026-11-28T03:10:00.000Z',
    });
    expect(
      at(
        (at(rows, 2) as Extract<OrderFreightRow, { state: 'VISIBLE' }>).parcels,
        0,
      ).freight,
    ).toEqual({
      state: 'NOT_APPLICABLE',
    });
  });

  it('denies unbooked carrier quotes for out-of-D2 warehouse, SUSPENDED owner, and PENDING/CONFIRMED bookings without failing recorded rows', async () => {
    const outsideOrigin = makeOrderFreightState({
      orderId: '00001030-0000-4000-8000-000000000010',
      children: [
        makeProjectedChild({
          warehouseId: SYNTHETIC_WAREHOUSE_OUTSIDE_CONTRACT_ID,
        }),
      ],
    });
    const missingFeeConfirmed = makeOrderFreightState({
      orderId: '00001030-0000-4000-8000-000000000011',
      children: [
        makeProjectedChild({
          outboundShipment: {
            hasConfirmed: true,
            hasPending: false,
            fingerprint: 's:CONFIRMED:1:',
          },
          recordedFreight: null,
        }),
      ],
    });
    const pendingBooking = makeOrderFreightState({
      orderId: '00001030-0000-4000-8000-000000000012',
      children: [
        makeProjectedChild({
          outboundShipment: {
            hasConfirmed: false,
            hasPending: true,
            fingerprint: 's:UNKNOWN:1:',
          },
        }),
      ],
    });
    const h = createOrderHarness({
      projectSequence: [[outsideOrigin, missingFeeConfirmed, pendingBooking]],
    });

    const rows = await h.service.lookup(
      makeActorScope({ sellerStatus: 'SUSPENDED' }),
      [
        { orderId: outsideOrigin.orderId },
        { orderId: missingFeeConfirmed.orderId },
        { orderId: pendingBooking.orderId },
      ],
    );

    expect(h.consumeMock).not.toHaveBeenCalled();
    expect(h.quoteTierMock).not.toHaveBeenCalled();
    expect(
      at(
        (at(rows, 0) as Extract<OrderFreightRow, { state: 'VISIBLE' }>).parcels,
        0,
      ).freight,
    ).toEqual({
      state: 'UNAVAILABLE',
      reason: 'ORIGIN_UNAVAILABLE',
    });
    expect(
      at(
        (at(rows, 1) as Extract<OrderFreightRow, { state: 'VISIBLE' }>).parcels,
        0,
      ).freight,
    ).toEqual({
      state: 'RECORDED_FEE_MISSING',
    });
    expect(
      at(
        (at(rows, 2) as Extract<OrderFreightRow, { state: 'VISIBLE' }>).parcels,
        0,
      ).freight,
    ).toEqual({
      state: 'BOOKING_PENDING',
    });
  });

  it('isolates per-order TEMPORARY errors so recorded rows still succeed in a mixed batch', async () => {
    const fixture = makeMixedSelection();
    const o1 = at(fixture.orders, 1);
    const o3 = at(fixture.orders, 3);
    const h = createOrderHarness({
      projectSequence: [[o1, o3]],
      quoteHandler: async () => {
        throw new ApplicationError({
          category: 'DEPENDENCY_UNAVAILABLE',
          code: 'FREIGHT_ESTIMATE.TEMPORARILY_UNAVAILABLE',
          message: 'timeout',
        });
      },
    });

    const rows = await h.service.lookup(makeActorScope(), [
      { orderId: o1.orderId },
      { orderId: o3.orderId },
    ]);
    expect(
      at(
        (at(rows, 0) as Extract<OrderFreightRow, { state: 'VISIBLE' }>).parcels,
        0,
      ).freight,
    ).toMatchObject({
      state: 'RECORDED',
      amountVnd: '35000',
    });
    expect(
      at(
        (at(rows, 1) as Extract<OrderFreightRow, { state: 'VISIBLE' }>).parcels,
        0,
      ).freight,
    ).toEqual({
      state: 'UNAVAILABLE',
      reason: 'TEMPORARY',
    });
    void SYNTHETIC_SELLER_B_TENANT_ID;
  });

  it('sends combined merchandise COD + recipient shipping fee and full totalItemQty for unallocated orders (Finding #4)', async () => {
    const calculatedUnallocated = makeOrderFreightState({
      orderId: '00001030-0000-4000-8000-000000000020',
      collectionMode: 'CALCULATED',
      codAmountVnd: '200000',
      customerShippingFeeVnd: '32000',
      shippingFeePayer: 'RECIPIENT',
      declaredValueVnd: '250000',
      totalItemQty: 8,
      children: [],
    });
    const directUnallocated = makeOrderFreightState({
      orderId: '00001030-0000-4000-8000-000000000021',
      collectionMode: 'DIRECT',
      codAmountVnd: '200000',
      customerShippingFeeVnd: '32000',
      shippingFeePayer: 'RECIPIENT',
      declaredValueVnd: '200000',
      totalItemQty: 3,
      children: [],
    });
    const h = createOrderHarness({
      projectSequence: [[calculatedUnallocated, directUnallocated]],
    });

    await h.service.lookup(makeActorScope(), [
      {
        orderId: calculatedUnallocated.orderId,
        assumptions: [
          {
            fulfillmentOrderId: null,
            originWarehouseId: SYNTHETIC_WAREHOUSE_PRIMARY_ID,
            parcel: {
              weightG: 500,
              lengthCm: 20,
              widthCm: 15,
              heightCm: 10,
              itemCount: 1,
            },
          },
        ],
      },
      {
        orderId: directUnallocated.orderId,
        assumptions: [
          {
            fulfillmentOrderId: null,
            originWarehouseId: SYNTHETIC_WAREHOUSE_PRIMARY_ID,
            parcel: {
              weightG: 500,
              lengthCm: 20,
              widthCm: 15,
              heightCm: 10,
              itemCount: 1,
            },
          },
        ],
      },
    ]);

    expect(h.quoteTierMock).toHaveBeenCalledTimes(2);
    expect(h.quoteTierMock).toHaveBeenNthCalledWith(
      1,
      expect.any(Object),
      expect.objectContaining({
        codVnd: '232000',
        declaredValueVnd: '250000',
        parcel: {
          weightG: 500,
          lengthCm: 20,
          widthCm: 15,
          heightCm: 10,
          itemCount: 8,
        },
      }),
      'ECONOMY',
    );
    expect(h.quoteTierMock).toHaveBeenNthCalledWith(
      2,
      expect.any(Object),
      expect.objectContaining({
        codVnd: '200000',
        parcel: expect.objectContaining({ itemCount: 3 }),
      }),
      'ECONOMY',
    );
  });

  it('reserves rate limit per order so 5x3=15 parcels admits 3 orders immediately under 10/min cap and finishes remaining 2 after reset (Finding #5)', async () => {
    const packedOrders = Array.from({ length: 5 }, (_, idx) =>
      makeOrderFreightState({
        orderId: `00001030-0000-4000-8000-00000000003${idx}`,
        children: [0, 1, 2].map((cIdx) =>
          makeProjectedChild({
            fulfillmentOrderId: `00001050-0000-4000-8000-000000000${idx}0${cIdx}`,
            sequenceNo: cIdx + 1,
            packing: {
              id: `pack-${idx}-${cIdx}`,
              version: 1,
              packedAt: '2026-11-28T03:00:00.000Z',
              contentVerifiedAt: '2026-11-28T03:00:00.000Z',
              actualWeightG: 500,
              actualLengthCm: 20,
              actualWidthCm: 15,
              actualHeightCm: 10,
            },
          }),
        ),
      }),
    );

    let budget = 10;
    const limitConsume = jest.fn(async (_actor: unknown, units = 1) => {
      if (units > budget) {
        throw new ApplicationError({
          category: 'RATE_LIMIT',
          code: 'FREIGHT_ESTIMATE.RATE_LIMITED',
          message: 'Too many requests',
          details: { retryAfter: 60 },
          retryable: true,
        });
      }
      budget -= units;
    });

    const h = createOrderHarness({
      projectSequence: [packedOrders, packedOrders, packedOrders, packedOrders],
      limitConsume,
    });

    const batchItems = packedOrders.map((o) => ({ orderId: o.orderId }));
    const firstPass = await h.service.lookup(makeActorScope(), batchItems);

    expect(budget).toBe(1);
    expect(h.quoteTierMock).toHaveBeenCalledTimes(9);
    for (let i = 0; i < 3; i++) {
      const row = at(firstPass, i) as Extract<
        OrderFreightRow,
        { state: 'VISIBLE' }
      >;
      expect(row.estimated).toEqual({ count: 3, subtotalVnd: '96000' });
    }
    for (let i = 3; i < 5; i++) {
      const row = at(firstPass, i) as Extract<
        OrderFreightRow,
        { state: 'VISIBLE' }
      >;
      expect(row.estimated).toEqual({ count: 0, subtotalVnd: null });
      expect(row.parcels.every((p) => p.freight.state === 'NOT_QUOTED')).toBe(
        true,
      );
    }

    // While budget=1 remains (<3 for next order), attempting remaining 2 throws 429 cleanly with 0 carrier calls.
    await expect(
      h.service.lookup(makeActorScope(), batchItems.slice(3)),
    ).rejects.toMatchObject({
      category: 'RATE_LIMIT',
      details: { retryAfter: 60 },
    });
    expect(h.quoteTierMock).toHaveBeenCalledTimes(9);

    // After rate-limit window refills, remaining 2 orders (6 parcels) succeed cleanly.
    budget = 10;
    const secondPass = await h.service.lookup(
      makeActorScope(),
      batchItems.slice(3),
    );
    expect(h.quoteTierMock).toHaveBeenCalledTimes(15);
    for (const row of secondPass) {
      expect(
        (row as Extract<OrderFreightRow, { state: 'VISIBLE' }>).estimated,
      ).toEqual({
        count: 3,
        subtotalVnd: '96000',
      });
    }
  });

  it.each([false, true])(
    'keeps recorded P3 waybills and unbooked parcels with D11 details enabled: %s',
    async (includeDispatchReview) => {
      const order = makeOrderFreightState({
        orderId: '00001030-0000-4000-8000-000000000055',
        children: [
          makeProjectedChild({
            fulfillmentOrderId: '00001050-0000-4000-8000-000000000051',
            outboundShipment: {
              hasConfirmed: true,
              hasPending: false,
              fingerprint: 's1:CONFIRMED:1:GHN84920173',
              trackingNumber: 'GHN84920173',
              carrierCode: 'GHN',
            },
            recordedFreight: {
              billableEventId: 'ev-51',
              amountVnd: '35000',
              recordedAt: '2026-11-28T03:10:00.000Z',
            },
          }),
          makeProjectedChild({
            fulfillmentOrderId: '00001050-0000-4000-8000-000000000052',
            sequenceNo: 2,
            outboundShipment: {
              hasConfirmed: false,
              hasPending: false,
              fingerprint: '',
              trackingNumber: null,
              carrierCode: null,
            },
          }),
        ],
      });
      const h = createOrderHarness({ projectSequence: [[order]] });

      const rows = await h.service.status(
        makeActorScope(),
        [order.orderId],
        includeDispatchReview,
      );
      const row = at(rows, 0) as Extract<OrderFreightRow, { state: 'VISIBLE' }>;
      expect(at(row.parcels, 0)).toEqual({
        fulfillmentOrderId: '00001050-0000-4000-8000-000000000051',
        ...(includeDispatchReview ? { parcelNumber: 1 } : {}),
        trackingNumber: 'GHN84920173',
        carrierCode: 'GHN',
        freight: {
          state: 'RECORDED',
          amountVnd: '35000',
          recordedAt: '2026-11-28T03:10:00.000Z',
        },
      });
      expect(at(row.parcels, 1)).toEqual({
        fulfillmentOrderId: '00001050-0000-4000-8000-000000000052',
        ...(includeDispatchReview ? { parcelNumber: 2 } : {}),
        freight: {
          state: 'NOT_QUOTED',
        },
      });
    },
  );
});
