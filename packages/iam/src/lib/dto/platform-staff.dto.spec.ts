import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { AssignStaffWarehousesDto } from './platform-staff.dto';

describe('AssignStaffWarehousesDto', () => {
  it('accepts an uppercase UUID without changing the input', async () => {
    const warehouseId = '00000000-0000-4000-8000-00000000000A';
    const input = plainToInstance(AssignStaffWarehousesDto, {
      warehouseIds: [warehouseId],
    });

    const errors = await validate(input);

    expect(errors).toHaveLength(0);
    expect(input.warehouseIds).toEqual([warehouseId]);
  });
  it('rejects duplicate UUIDs that differ only in casing', async () => {
    const warehouseId = '00000000-0000-4000-8000-00000000000a';
    const input = plainToInstance(AssignStaffWarehousesDto, {
      warehouseIds: [warehouseId, warehouseId.toUpperCase()],
    });

    const errors = await validate(input);

    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          property: 'warehouseIds',
          constraints: expect.objectContaining({
            arrayUnique: expect.any(String),
          }),
        }),
      ]),
    );
  });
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
