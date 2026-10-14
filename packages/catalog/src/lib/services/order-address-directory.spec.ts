import { CatalogClock } from '../adapters/catalog-clock';
import { OrderAddressApiClient } from '../adapters/order-address-api.client';
import { OrderAddressDirectory } from './order-address-directory';

const DAY = 86400000;
const response = () => [
  {
    code: 1,
    name: 'Thành phố Hà Nội',
    wards: [{ code: 8, name: 'Phường Ngọc Hà' }],
  },
];

describe('OrderAddressDirectory', () => {
  let now: number;
  let load: jest.Mock<Promise<unknown>>;
  let directory: OrderAddressDirectory;
  beforeEach(() => {
    now = DAY;
    load = jest.fn(async () => response());
    directory = new OrderAddressDirectory(
      { load } as OrderAddressApiClient,
      { now: () => new Date(now) } as CatalogClock,
    );
  });
  it('normalizes padded codes and shares a single request across concurrent consumers', async () => {
    const [a, b] = await Promise.all([directory.get(), directory.get()]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
    expect(a).toContainEqual({
      code: '00008',
      name: 'Phường Ngọc Hà',
      type: 'WARD',
      parentCode: '01',
    });
    const first = a[0];
    expect(first).toBeDefined();
    if (first) first.name = 'Changed by consumer';
    expect(await directory.get()).toEqual(b);
    expect(load).toHaveBeenCalledTimes(1);
  });
  it('refreshes after 24 hours and retains the previous valid snapshot during an outage', async () => {
    const rows = await directory.get();
    now += DAY;
    load.mockRejectedValueOnce(new Error('Network error'));
    expect(await directory.get()).toEqual(rows);
    expect(await directory.get()).toEqual(rows);
    expect(load).toHaveBeenCalledTimes(2);
    now += 30001;
    load.mockResolvedValueOnce([
      { code: 1, name: 'Hà Nội', wards: [{ code: 8, name: 'Ngọc Hà mới' }] },
    ]);
    expect(await directory.get()).toContainEqual(
      expect.objectContaining({ name: 'Ngọc Hà mới' }),
    );
  });
  it('rejects a cold outage with a retryable error and suppresses repeated failing requests', async () => {
    load.mockRejectedValue(new Error('Network error'));
    for (let i = 0; i < 2; i++)
      await expect(directory.get()).rejects.toMatchObject({
        code: 'CATALOG.ADDRESS_DIRECTORY_UNAVAILABLE',
        retryable: true,
      });
    expect(load).toHaveBeenCalledTimes(1);
  });
  it('rejects expired fallback data instead of returning an indefinitely stale directory', async () => {
    await directory.get();
    now += 7 * DAY;
    load.mockRejectedValue(new Error('Network error'));
    await expect(directory.get()).rejects.toMatchObject({
      code: 'CATALOG.ADDRESS_DIRECTORY_UNAVAILABLE',
    });
  });
  it.each(
    [
      [],
      [{ code: 1, name: 'Hà Nội' }],
      [{ code: 1, name: 'Hà Nội', wards: [] }],
      [
        {
          code: 1,
          name: 'Hà Nội',
          wards: [{ code: 8, name: 'Ngọc Hà', province_code: 2 }],
        },
      ],
      [
        {
          code: 1,
          name: 'Hà Nội',
          wards: [
            { code: 8, name: 'Ngọc Hà' },
            { code: 8, name: 'Duplicate' },
          ],
        },
      ],
      [{ code: 1, name: 'Hà Nội', wards: [{ code: 100000, name: 'Invalid' }] }],
    ].map((value) => ({ value })),
  )(
    'rejects malformed response %# without replacing a valid snapshot',
    async ({ value: invalid }) => {
      const rows = await directory.get();
      now += DAY;
      load.mockResolvedValueOnce(invalid);
      expect(await directory.get()).toEqual(rows);
    },
  );
});
