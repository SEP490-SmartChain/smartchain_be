import { PrismaService } from '@orca/db';
import type { AuthPrincipal } from '@orca/iam';

import { SepayReconciliationService } from './sepay-reconciliation.service';

const accountant: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000005',
  sessionId: '00000000-0000-4000-8000-000000000099',
  tenantId: null,
  actorScope: 'PLATFORM',
  roles: ['ORCA_ACCOUNTANT'],
  permissions: [],
  email: 'accountant@orca.test',
  fullName: 'Accountant',
  phone: null,
  avatarUrl: null,
};
const notificationId = '00000000-0000-4000-8000-000000000101';
const invoiceNo = 'ONB-00000000-0000-4000-8000-000000000201';

function row(receivedAt: string) {
  return {
    id: notificationId,
    environment: 'SANDBOX',
    external_ref: '92704',
    amount_vnd: '399',
    content: 'ORCA ONB 1',
    code: null,
    gateway: 'TestBank',
    transaction_date: '2026-10-20 09:00:00',
    received_at: new Date(receivedAt),
  };
}

describe('SepayReconciliationService', () => {
  const queryRaw = jest.fn();
  const withOrcaActor = jest.fn();
  let service: SepayReconciliationService;

  beforeEach(() => {
    jest.resetAllMocks();
    withOrcaActor.mockImplementation(
      async (
        _context: unknown,
        work: (tx: { $queryRaw: typeof queryRaw }) => Promise<unknown>,
      ) => work({ $queryRaw: queryRaw }),
    );
    service = new SepayReconciliationService({
      withOrcaActor,
    } as unknown as PrismaService);
  });

  describe('listUnmatched', () => {
    it('returns a page with a cursor when one more row exists', async () => {
      queryRaw.mockResolvedValue([
        row('2026-10-20T03:00:00.000Z'),
        row('2026-10-20T02:00:00.000Z'),
      ]);

      const page = await service.listUnmatched(accountant, 1, undefined);

      expect(page.items).toEqual([
        expect.objectContaining({ amountVnd: '399', externalRef: '92704' }),
      ]);
      expect(page.pagination).toEqual({
        limit: 1,
        hasNext: true,
        nextCursor: '2026-10-20T03:00:00.000Z',
      });
      expect(withOrcaActor).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'finance.read' }),
        expect.any(Function),
      );
    });

    it('rejects with COMMERCIAL.ACCOUNTANT_REQUIRED for another role before any query', async () => {
      await expect(
        service.listUnmatched(
          { ...accountant, roles: ['ORCA_ADMIN'] },
          20,
          undefined,
        ),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.ACCOUNTANT_REQUIRED' });

      expect(withOrcaActor).not.toHaveBeenCalled();
    });

    it('rejects with COMMERCIAL.INVALID_CURSOR for an unparsable cursor', async () => {
      await expect(
        service.listUnmatched(accountant, 20, 'yesterday'),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.INVALID_CURSOR' });
    });
  });

  describe('match', () => {
    it('returns the posted receipt under the finance.create context', async () => {
      const result = {
        receiptId: 'r',
        tenantId: 't',
        invoiceId: 'i',
        amountVnd: '399',
        unallocatedVnd: '0',
      };
      queryRaw.mockResolvedValue([{ result }]);

      await expect(
        service.match(accountant, notificationId, invoiceNo),
      ).resolves.toEqual(result);

      expect(withOrcaActor).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'finance.create' }),
        expect.any(Function),
      );
    });

    it.each([
      ['PAYMENT_EVIDENCE_NOT_FOUND', 'COMMERCIAL.PAYMENT_EVIDENCE_NOT_FOUND'],
      [
        'PAYMENT_EVIDENCE_ALREADY_POSTED',
        'COMMERCIAL.PAYMENT_EVIDENCE_ALREADY_POSTED',
      ],
      [
        'PAYMENT_EVIDENCE_NOT_VERIFIED',
        'COMMERCIAL.PAYMENT_EVIDENCE_NOT_VERIFIED',
      ],
      ['INVOICE_NOT_FOUND', 'COMMERCIAL.INVOICE_NOT_FOUND'],
    ])('maps database refusal %s to %s', async (databaseCode, expected) => {
      queryRaw.mockRejectedValue(new Error(`ERROR: ${databaseCode}`));

      await expect(
        service.match(accountant, notificationId, invoiceNo),
      ).rejects.toMatchObject({ code: expected });
    });

    it('rejects a non-Accountant before any database work', async () => {
      await expect(
        service.match(
          { ...accountant, roles: ['OPS_DISPATCHER'] },
          notificationId,
          invoiceNo,
        ),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.ACCOUNTANT_REQUIRED' });

      expect(withOrcaActor).not.toHaveBeenCalled();
    });
  });
});
