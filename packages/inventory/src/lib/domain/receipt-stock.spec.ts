import 'reflect-metadata';
import {
  autoReceiptOperationKey,
  receiptStockKey,
  type ReceiptStockInput,
} from './receipt-stock';
const id = '00000000-0000-4000-8000-000000000001',
  actor = '00000000-0000-4000-8000-000000000002';
const input: ReceiptStockInput = {
  operationKey: id,
  expectedVersion: 5,
  binId: actor,
};
describe('receipt stock operation identity', () => {
  it('binds the physical record and authenticated actor while retaining identity across retry revisions', () => {
    expect(receiptStockKey(id, actor, input)).toBe(
      receiptStockKey(id, actor, { ...input, expectedVersion: 99 }),
    );
    expect(receiptStockKey(id, id, input)).not.toBe(
      receiptStockKey(id, actor, input),
    );
  });
  it.each([
    { operationKey: 'bad' },
    { expectedVersion: 0 },
    { expectedVersion: 1.5 },
    { expectedVersion: 2147483647 },
    { binId: 'bad' },
    { quarantineBinId: actor },
  ])('rejects invalid stock command %j', (changes) => {
    expect(() => receiptStockKey(id, actor, { ...input, ...changes })).toThrow(
      expect.objectContaining({ code: 'INBOUND.STOCK_INVALID' }),
    );
  });
});
describe('autoReceiptOperationKey', () => {
  it('returns the same UUIDv4-shaped key for the same physical record', () => {
    const key = autoReceiptOperationKey(id);

    expect(key).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(autoReceiptOperationKey(id.toUpperCase())).toBe(key);
    expect(autoReceiptOperationKey(actor)).not.toBe(key);
  });

  it('returns a key accepted by the stock command validator', () => {
    expect(() =>
      receiptStockKey(id, actor, {
        ...input,
        operationKey: autoReceiptOperationKey(id),
      }),
    ).not.toThrow();
  });
});
