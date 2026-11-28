import { readAutoCod, type AutoCodShipment } from './auto-cod-view';

const now = Date.parse('2026-11-28T02:00:00Z');
const children = [
  {
    id: 'first',
    status: 'LABEL_CREATED',
    goodsDueVnd: '120000',
    packingVersion: 1,
  },
  { id: 'second', status: 'PACKED', goodsDueVnd: '80000', packingVersion: 1 },
];

function shipment(
  fulfillmentOrderId: string,
  goodsDueVnd: string,
  quotedFeeVnd: string,
  patch: Partial<AutoCodShipment> = {},
): AutoCodShipment {
  const finalCodVnd = (BigInt(goodsDueVnd) + BigInt(quotedFeeVnd)).toString();
  return {
    id: `shipment-${fulfillmentOrderId}`,
    fulfillmentOrderId,
    bookingState: 'CONFIRMED',
    active: true,
    direction: 'OUTBOUND',
    deliveredAt: null,
    codVnd: finalCodVnd,
    snapshot: {
      version: 3,
      autoCodFreeze: {
        goodsDueVnd,
        quotedFeeVnd,
        finalCodVnd,
        orderVersion: 1,
        packingVersion: 1,
        expiresAt: '2026-11-28T01:59:00Z',
      },
    },
    failureCode: null,
    autoCodHeldAt: null,
    autoCodApprovedAt: null,
    ...patch,
  };
}

describe('Owner carrier-quote COD read model', () => {
  it('tracks pending, partial and final split COD using immutable carrier evidence', () => {
    const a = shipment('first', '120000', '20000');
    const b = shipment('second', '80000', '12000', { bookingState: 'UNKNOWN' });
    expect(readAutoCod('200000', 1, false, [], [], now).order).toEqual({
      state: 'PENDING',
      goodsDueVnd: '200000',
      parcelCount: null,
      fixedParcelCount: 0,
      fixedCodSubtotalVnd: '0',
      finalOrderCodVnd: null,
    });
    expect(readAutoCod('200000', 1, false, children, [a], now).order).toEqual({
      state: 'PARTIAL',
      goodsDueVnd: '200000',
      parcelCount: 2,
      fixedParcelCount: 1,
      fixedCodSubtotalVnd: '140000',
      finalOrderCodVnd: null,
    });
    const final = readAutoCod('200000', 1, false, children, [b, a], now);
    expect(final.order).toEqual({
      state: 'FINAL',
      goodsDueVnd: '200000',
      parcelCount: 2,
      fixedParcelCount: 2,
      fixedCodSubtotalVnd: '232000',
      finalOrderCodVnd: '232000',
    });
    expect(final.parcels.get('second')).toEqual({
      goodsDueVnd: '80000',
      quotedFeeVnd: '12000',
      finalCodVnd: '92000',
      approvalShipmentId: null,
    });
  });

  it('keeps held evidence available for confirmation and excludes it from the fixed total', () => {
    const held = shipment('first', '120000', '20000', {
      bookingState: 'INTENT',
      autoCodHeldAt: new Date(now - 120000),
    });
    const second = shipment('second', '80000', '12000');
    const view = readAutoCod('200000', 1, false, children, [held, second], now);
    expect(view.order).toMatchObject({
      state: 'PARTIAL',
      fixedCodSubtotalVnd: '92000',
      fixedParcelCount: 1,
    });
    expect(view.parcels.get('first')).toMatchObject({
      finalCodVnd: '140000',
      quotedFeeVnd: '20000',
      approvalShipmentId: held.id,
    });
  });

  it('discards stale unsent terms after an order or packing revision and preserves attempted COD', () => {
    const first = shipment('first', '120000', '20000', {
      bookingState: 'REQUESTED',
    });
    const unsent = shipment('second', '80000', '12000');
    const intent = {
      ...unsent,
      bookingState: 'INTENT',
      snapshot: {
        version: 3,
        autoCodFreeze: {
          goodsDueVnd: '80000',
          quotedFeeVnd: '12000',
          finalCodVnd: '92000',
          orderVersion: 1,
          packingVersion: 1,
          expiresAt: '2026-11-28T02:01:00Z',
        },
      },
    };
    expect(
      readAutoCod('200000', 1, false, children, [first, intent], now).order
        .finalOrderCodVnd,
    ).toBe('232000');
    const second = children[1];
    if (!second) throw new Error('Two parcels are required.');
    const revisedChildren = children.map((child) =>
      child.id === second.id ? { ...child, packingVersion: 2 } : child,
    );
    expect(
      readAutoCod('200000', 2, false, children, [first, intent], now).order,
    ).toMatchObject({ state: 'PARTIAL', fixedCodSubtotalVnd: '140000' });
    expect(
      readAutoCod(
        '200000',
        1,
        false,
        revisedChildren,
        [first, intent],
        now,
      ).parcels.get(second.id),
    ).toMatchObject({ finalCodVnd: null, approvalShipmentId: null });
  });

  it.each([
    { bookingState: 'INTENT' },
    {
      bookingState: 'INTENT',
      failureCode: 'DISPATCH.AUTO_COD_REPRICE_REQUIRED',
      autoCodHeldAt: new Date(now),
    },
    { active: false },
    { direction: 'RETURN' },
    { snapshot: { version: 2, codVnd: '140000' } },
    { codVnd: '140001' },
  ])(
    'ignores expired, superseded, legacy or mismatched evidence (%j)',
    (patch) => {
      const view = readAutoCod(
        '200000',
        1,
        false,
        children,
        [shipment('first', '120000', '20000', patch)],
        now,
      );
      expect(view.order).toMatchObject({
        state: 'PENDING',
        fixedCodSubtotalVnd: '0',
        fixedParcelCount: 0,
      });
      expect(view.parcels.get('first')).toEqual({
        goodsDueVnd: '120000',
        finalCodVnd: null,
        quotedFeeVnd: null,
        approvalShipmentId: null,
      });
    },
  );

  it('drops cancelled undelivered parcels and preserves confirmed COD of previously delivered parcels', () => {
    const delivered = shipment('first', '120000', '20000', {
      active: false,
      deliveredAt: new Date(now),
    });
    const cancelled = [children[0]!, { ...children[1]!, status: 'CANCELLED' }];
    const view = readAutoCod(
      '200000',
      2,
      true,
      cancelled,
      [delivered, shipment('second', '80000', '12000')],
      now,
    );
    expect(view.order).toMatchObject({
      state: 'FINAL',
      parcelCount: 1,
      goodsDueVnd: '120000',
      finalOrderCodVnd: '140000',
    });
    expect(view.parcels.has('second')).toBe(false);
  });
});
