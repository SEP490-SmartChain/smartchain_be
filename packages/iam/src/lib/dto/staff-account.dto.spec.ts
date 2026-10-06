import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { CreateStaffAccountDto } from './staff-account.dto';

describe('CreateStaffAccountDto Validation', () => {
  it('accepts SELLER_STAFF without permission scopes, matching the frontend payload', async () => {
    const dto = plainToInstance(CreateStaffAccountDto, {
      email: 'staff@example.test',
      fullName: 'Valid Staff',
      roleCode: 'SELLER_STAFF',
    });

    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it.each([
    'DISPATCHER',
    'ACCOUNTANT',
    'TENANT_ADMIN',
    'SUPER_ADMIN',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
    'SELLER_OWNER',
    'UNKNOWN_ROLE',
  ])(
    'rejects invalid or legacy role %s with validation error',
    async (invalidRole) => {
      const dto = plainToInstance(CreateStaffAccountDto, {
        email: 'staff@example.test',
        fullName: 'Invalid Staff',
        roleCode: invalidRole,
      });

      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      const roleError = errors.find((e) => e.property === 'roleCode');
      expect(roleError).toBeDefined();
      expect(roleError?.constraints).toHaveProperty('isEnum');
    },
  );
});
