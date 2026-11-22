import { stableOperationKey } from './stable-operation-key';

const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const source = '00000000-0000-4000-8000-000000000001';

describe('stableOperationKey', () => {
  it('returns the same UUIDv4-shaped key for the same namespace and source', () => {
    const key = stableOperationKey('putaway-claim', source);

    expect(key).toMatch(uuidV4);
    expect(stableOperationKey('putaway-claim', source.toUpperCase())).toBe(key);
  });

  it('returns different keys for different namespaces or sources', () => {
    const key = stableOperationKey('putaway-claim', source);

    expect(stableOperationKey('auto-receipt-stock', source)).not.toBe(key);
    expect(
      stableOperationKey(
        'putaway-claim',
        '00000000-0000-4000-8000-000000000002',
      ),
    ).not.toBe(key);
  });
});
