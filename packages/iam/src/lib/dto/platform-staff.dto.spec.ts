import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { AssignStaffWarehousesDto } from './platform-staff.dto';

describe('AssignStaffWarehousesDto', () => {
  it.each([{ warehouseIds: [] }, { warehouseIds: [randomUUID()] }])(
    'accepts a replacement array including empty revocation',
    async (input) => {
      const errors = await validate(
        plainToInstance(AssignStaffWarehousesDto, input),
      );
      expect(errors).toHaveLength(0);
    },
  );
  it.each(
    [
      undefined,
      null,
      'warehouse',
      ['invalid'],
      Array(101).fill(randomUUID()),
      [
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000001',
      ],
    ].map((warehouseIds) => ({ warehouseIds })),
  )(
    'rejects invalid, duplicate or oversized input',
    async ({ warehouseIds }) => {
      const errors = await validate(
        plainToInstance(AssignStaffWarehousesDto, { warehouseIds }),
      );
      expect(errors.length).toBeGreaterThan(0);
    },
  );
});
