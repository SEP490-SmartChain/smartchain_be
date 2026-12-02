import { ConfigService } from '@nestjs/config';

import type { PrismaService } from '@orca/db';
import type { AuthPrincipal } from '@orca/iam';

import { DebtPaymentService } from './debt-payment.service';

const id = '00000000-0000-4000-8000-000000000001';
const owner: AuthPrincipal = {
  actorScope: 'TENANT',
  tenantId: id,
  userId: id,
  sessionId: id,
  email: 'debt-owner@example.test',
  fullName: 'Synthetic Owner',
  phone: null,
  avatarUrl: null,
  roles: ['SELLER_OWNER'],
  permissions: [],
};

describe('debt payment owner requests', () => {
  const query = jest.fn();
  const withOrcaActor = jest.fn(
    (_context: unknown, run: (tx: { $queryRaw: typeof query }) => unknown) =>
      run({ $queryRaw: query }),
  );
  const service = new DebtPaymentService(
    { withOrcaActor } as unknown as PrismaService,
    new ConfigService({
      SEPAY_BANK_CODE: 'MB',
      SEPAY_BANK_BIN: '970422',
      SEPAY_ACCOUNT_NUMBER: '123456789',
    }),
  );

  beforeEach(() => {
    query.mockReset();
    withOrcaActor.mockClear();
  });

  it('rejects seller staff before reading or creating a bill', async () => {
    await expect(
      service.create({ ...owner, roles: ['SELLER_STAFF'] }, id),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.DEBT_PAYMENT_OWNER_REQUIRED' });
    expect(withOrcaActor).not.toHaveBeenCalled();
  });

  it.each([
    ['0', 'CLEAR'],
    ['83698', 'SUPERSEDED'],
  ])(
    'rechecks balance %s when replaying a zero-debt request',
    async (debt, status) => {
      query.mockResolvedValueOnce([{ id: null }]);
      query.mockResolvedValueOnce([{ current_debt_vnd: debt }]);
      await expect(service.create(owner, id)).resolves.toMatchObject({
        id: null,
        status,
        amountVnd: '0',
        currentDebtVnd: debt,
        lines: [],
      });
    },
  );

  it('returns a dedicated bank reference and keeps line amounts as strings', async () => {
    const reference = 'DBT-00000000000040008000000000000001';
    const lines = [
      { kind: 'INVOICE', amountVnd: '4000000' },
      { kind: 'LEDGER', amountVnd: '83698' },
    ];
    query.mockResolvedValueOnce([{ id }]);
    query.mockResolvedValueOnce([
      {
        id,
        reference,
        status: 'PENDING',
        amount_vnd: '4083698',
        current_debt_vnd: '4083698',
        created_at: new Date('2026-12-02T08:00:00Z'),
        receipt_id: null,
        lines,
      },
    ]);
    await expect(service.create(owner, id)).resolves.toMatchObject({
      reference,
      amountVnd: '4083698',
      lines,
      bankTransfer: { content: 'ORCA' + reference.replace('-', '') },
    });
  });
});
