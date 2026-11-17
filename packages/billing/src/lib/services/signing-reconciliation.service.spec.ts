import type { OrcaDatabaseContext, PrismaService } from '@orca/db';
import type { AuthPrincipal } from '@orca/iam';

import { SigningReconciliationService } from './signing-reconciliation.service';

const id = '00000001-0000-4000-8000-000000000001';
const documentId = 'a'.repeat(40);
const admin: AuthPrincipal = {
  userId: id,
  sessionId: id,
  tenantId: null,
  actorScope: 'PLATFORM',
  roles: ['ORCA_ADMIN'],
  permissions: [],
  email: 'admin@example.test',
  fullName: 'Demo Admin',
  phone: null,
  avatarUrl: null,
};

describe('SigningReconciliationService.request', () => {
  it.each([
    ['FAILED', 'commercial.signing_reconcile'],
    ['COMPLETED', 'commercial.invoice_requested'],
  ])(
    'queues the scoped operation for a %s request',
    async (status, eventType) => {
      const tx = {
        contractSigningRequest: {
          findFirst: jest
            .fn()
            .mockResolvedValue({ status, documentId, contractId: id }),
        },
        outboxEvent: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
      };
      const service = new SigningReconciliationService({
        withOrcaActor: (
          _context: OrcaDatabaseContext,
          work: (client: typeof tx) => Promise<unknown>,
        ) => work(tx),
      } as unknown as PrismaService);

      await expect(
        service.request(admin, id, id, 'b'.repeat(40)),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.SIGNNOW_DOCUMENT_MISMATCH',
      });
      expect(tx.outboxEvent.createMany).not.toHaveBeenCalled();

      await expect(service.request(admin, id, id, documentId)).resolves.toEqual(
        { queued: true },
      );
      expect(tx.outboxEvent.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            tenantId: id,
            aggregateId: id,
            type: eventType,
          }),
        ],
      });
    },
  );
});
