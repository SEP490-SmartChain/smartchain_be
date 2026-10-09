import { UnavailableInventoryFacade } from './unavailable-inventory-facade';

describe('UnavailableInventoryFacade', () => {
  it.each([
    'receive',
    'move',
    'adjust',
    'reserveFefo',
    'consume',
    'release',
    'transaction',
  ] as const)(
    'rejects %s without inventing an inventory effect',
    async (method) => {
      await expect(
        new UnavailableInventoryFacade()[method](),
      ).rejects.toMatchObject({
        code: 'INVENTORY.NOT_READY',
        retryable: false,
      });
    },
  );
});
