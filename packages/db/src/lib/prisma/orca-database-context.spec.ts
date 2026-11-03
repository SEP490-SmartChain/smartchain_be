import 'reflect-metadata';

import {
  type OrcaDatabaseContext,
  validateOrcaDatabaseContext,
} from './orca-database-context';

const SELLER_CONTEXT: OrcaDatabaseContext = {
  actorScope: 'TENANT',
  sellerUserId: '00000200-0000-0000-0000-000000000001',
  tenantId: '00000100-0000-0000-0000-000000000001',
  action: 'inventory.read',
};
const PLATFORM_CONTEXT: OrcaDatabaseContext = {
  actorScope: 'PLATFORM',
  platformUserId: '00000300-0000-0000-0000-000000000004',
  warehouseId: '00000400-0000-0000-0000-000000000001',
  action: 'execution.create',
};

describe('validateOrcaDatabaseContext', () => {
  it.each([SELLER_CONTEXT, PLATFORM_CONTEXT])(
    'accepts a single authenticated $actorScope identity',
    (context) => {
      expect(() => validateOrcaDatabaseContext(context)).not.toThrow();
    },
  );

  it('accepts a seller resource filter without changing platform identity', () => {
    const context = { ...PLATFORM_CONTEXT, tenantId: SELLER_CONTEXT.tenantId };

    expect(() => validateOrcaDatabaseContext(context)).not.toThrow();
    expect(context.actorScope).toBe('PLATFORM');
  });

  it.each([
    ['mixed identities', { platformUserId: PLATFORM_CONTEXT.platformUserId }],
    ['missing seller', { tenantId: undefined }],
    ['malformed actor', { sellerUserId: 'not-a-uuid' }],
    ['empty warehouse', { warehouseId: '' }],
    ['unknown resource', { action: 'unknown.read' }],
    ['unknown operation', { action: 'inventory.approve' }],
    ['extra action segment', { action: 'inventory.read.all' }],
    ['missing action', { action: undefined }],
    ['unsupported worker scope', { actorScope: 'SYSTEM' }],
  ])(
    'rejects with DB.INVALID_ORCA_CONTEXT when %s is supplied',
    (_name, patch) => {
      // Malformed server metadata must also deny at runtime, beyond the union type.
      const context = Object.assign({}, SELLER_CONTEXT, patch);

      expect(() => validateOrcaDatabaseContext(context)).toThrow(
        expect.objectContaining({
          code: 'DB.INVALID_ORCA_CONTEXT',
          category: 'AUTHORIZATION',
          retryable: false,
        }),
      );
    },
  );
});
