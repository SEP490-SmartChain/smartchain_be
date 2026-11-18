import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import type { AuthPrincipal, AuthRole } from '@orca/iam';
import { PrivateArtifactStorage } from '@orca/uploads';

import { CustomContractService } from './custom-contract.service';

const tenantId = '00000001-0000-4000-8000-000000000001';
const contractId = '00000002-0000-4000-8000-000000000001';
const userId = '00000003-0000-4000-8000-000000000001';
function actor(role: AuthRole): AuthPrincipal {
  return {
    userId,
    sessionId: userId,
    tenantId: role.startsWith('SELLER_') ? tenantId : null,
    actorScope: role.startsWith('SELLER_') ? 'TENANT' : 'PLATFORM',
    roles: [role],
    permissions: [],
    email: 'synthetic@example.test',
    fullName: 'Synthetic principal',
    phone: null,
    avatarUrl: null,
  };
}
const roles: AuthRole[] = [
  'ORCA_ADMIN',
  'ORCA_ACCOUNTANT',
  'OPS_DISPATCHER',
  'WAREHOUSE_MANAGER',
  'WAREHOUSE_STAFF',
  'SELLER_OWNER',
  'SELLER_STAFF',
];
function fixture() {
  const row = {
    id: contractId,
    tenantId,
    contractKind: 'CUSTOM',
    status: 'DRAFT',
    version: 1,
    agreementVersionRef: 'ENTERPRISE-TEST',
    planVersionId: userId,
    serviceTariffVersionId: userId,
    freightTariffVersionId: userId,
    depositRequiredVnd: new Prisma.Decimal('2000000'),
    creditLimitVnd: new Prisma.Decimal('8000000'),
    claimCapVnd: new Prisma.Decimal('4000000'),
    effectiveFrom: new Date('2026-10-01T00:00:00Z'),
    acceptedAt: null,
    confirmedAt: null as Date | null,
    signedEvidenceKey: null as string | null,
  };
  const tenant = {
    currentContractId: null as string | null,
    serviceStatus: 'PENDING_ACTIVATION',
    deletedAt: null,
  };
  let exists = true,
    changedCount = 1,
    setting: string | null = null;
  const settings = new Map<string, string>();
  const create = jest.fn(
    async ({ data }: { data: Record<string, unknown> }) => ({
      ...row,
      ...data,
    }),
  );
  const update = jest.fn(
    async ({ data }: { data: { status: string; confirmedAt: Date } }) => {
      row.status = data.status;
      row.confirmedAt = data.confirmedAt;
      row.version++;
      return row;
    },
  );
  const outbox = jest.fn(async () => ({ count: 1 }));
  const tx = {
    $queryRaw: jest.fn(async () => []),
    tenant: {
      findUnique: jest.fn(async () => tenant),
      update: jest.fn(async () => tenant),
    },
    tenantSetting: {
      findUnique: jest.fn(
        async ({ where }: { where: { tenantId_key: { key: string } } }) =>
          setting !== null
            ? { value: setting }
            : settings.has(where.tenantId_key.key)
              ? { value: settings.get(where.tenantId_key.key) }
              : null,
      ),
      findFirst: jest.fn(async () =>
        settings.size ? { key: [...settings.keys()][0] } : null,
      ),
      findMany: jest.fn(async () =>
        [...settings.values()].map((value) => ({ value })),
      ),
      create: jest.fn(
        async ({ data }: { data: { key: string; value: string } }) => {
          settings.set(data.key, data.value);
          return data;
        },
      ),
    },
    servicePlanVersion: {
      findUnique: jest.fn(async () => ({
        id: userId,
        orcaPlan: { code: 'ENTERPRISE', deletedAt: null },
      })),
    },
    serviceTariffVersion: { findFirst: jest.fn(async () => ({ id: userId })) },
    sellerFreightTariffVersion: {
      findFirst: jest.fn(async () => ({ id: userId })),
    },
    sellerContract: {
      create,
      findFirst: jest.fn(async () => (exists ? row : null)),
      update,
      updateMany: jest.fn(async () => ({ count: changedCount })),
    },
    outboxEvent: { createMany: outbox },
  };
  const transaction = jest.fn(
    async (
      _context: OrcaDatabaseContext,
      work: (t: typeof tx) => Promise<unknown>,
    ) => work(tx),
  );
  const prisma = { withOrcaActor: transaction, withOrcaContext: transaction };
  const storage = { putImmutable: jest.fn(async () => 'synthetic-hash') };
  return {
    row,
    tenant,
    tx,
    create,
    update,
    outbox,
    transaction,
    storage,
    setExists: (v: boolean) => {
      exists = v;
    },
    setChanged: (v: number) => {
      changedCount = v;
    },
    setSetting: (v: string) => {
      setting = v;
    },
    service: new CustomContractService(
      prisma as unknown as PrismaService,
      storage as unknown as PrivateArtifactStorage,
    ),
  };
}
const input = {
  planVersionId: userId,
  serviceTariffVersionId: userId,
  freightTariffVersionId: userId,
  agreementVersionRef: 'ENTERPRISE-TEST',
  effectiveFrom: '2026-10-01T00:00:00Z',
  depositRequiredVnd: '2000000',
  creditLimitVnd: '8000000',
  claimCapVnd: '4000000',
};
const command = { expectedVersion: 1, reason: 'Synthetic agreed terms' };
describe('CustomContractService negotiated Enterprise boundaries', () => {
  it('defaults a new custom contract to the published CARRIER_API reference', async () => {
    const f = fixture();
    const { freightTariffVersionId: _id, ...withoutTariff } = input;
    await f.service.inquire(actor('SELLER_OWNER'), {
      operationKey: userId,
      message: 'Synthetic negotiation',
    });

    await f.service.create(actor('ORCA_ADMIN'), tenantId, withoutTariff);

    expect(f.tx.sellerFreightTariffVersion.findFirst).toHaveBeenCalledWith({
      where: { code: 'CARRIER_API', status: 'PUBLISHED' },
    });
    expect(f.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ freightTariffVersionId: userId }),
    });
  });
  it.each(['BASIC', 'STANDARD'])(
    'rejects a %s version for a new custom contract',
    async (code) => {
      const f = fixture();
      await f.service.inquire(actor('SELLER_OWNER'), {
        operationKey: userId,
        message: 'Synthetic negotiation',
      });
      f.tx.servicePlanVersion.findUnique.mockResolvedValue({
        id: userId,
        orcaPlan: { code, deletedAt: null },
      });
      await expect(
        f.service.create(actor('ORCA_ADMIN'), tenantId, input),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.CUSTOM_PLAN_VERSION_REQUIRED',
      });
      expect(f.create).not.toHaveBeenCalled();
    },
  );
  it.each(roles.filter((role) => role !== 'ORCA_ADMIN'))(
    'denies %s from creating or confirming Enterprise contracts',
    async (role) => {
      const f = fixture();
      await expect(
        f.service.create(actor(role), tenantId, input),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.ADMIN_REQUIRED' });
      await expect(
        f.service.confirm(actor(role), tenantId, contractId, command),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.ADMIN_REQUIRED' });
      expect(f.transaction).not.toHaveBeenCalled();
      expect(f.create).not.toHaveBeenCalled();
      expect(f.outbox).not.toHaveBeenCalled();
    },
  );
  it.each(roles.filter((role) => role !== 'SELLER_OWNER'))(
    'denies %s from submitting an Owner inquiry',
    async (role) => {
      const f = fixture();
      await expect(
        f.service.inquire(actor(role), {
          operationKey: userId,
          message: 'Synthetic negotiation',
        }),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.SELLER_OWNER_REQUIRED' });
      expect(f.transaction).not.toHaveBeenCalled();
    },
  );
  it('records explicit Enterprise amounts without applying Basic or Standard prices', async () => {
    const f = fixture();
    await f.service.inquire(actor('SELLER_OWNER'), {
      operationKey: userId,
      message: 'Synthetic negotiation',
    });
    const result = await f.service.create(actor('ORCA_ADMIN'), tenantId, input);
    expect(result).toMatchObject({
      contractKind: 'CUSTOM',
      status: 'DRAFT',
      depositRequiredVnd: '2000000',
      creditLimitVnd: '8000000',
    });
    expect(f.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contractKind: 'CUSTOM',
        status: 'DRAFT',
        claimCapVnd: new Prisma.Decimal('4000000'),
      }),
    });
    expect(f.tx.tenantSetting.findFirst).toHaveBeenLastCalledWith({
      where: {
        tenantId,
        key: { startsWith: 'commercial.customInquiry.' },
        deletedAt: null,
      },
      select: { id: true },
    });
    expect(f.outbox).toHaveBeenCalledTimes(1);
  });
  it('blocks Admin from attaching a custom draft before the Owner requests it', async () => {
    const f = fixture();
    await expect(
      f.service.create(actor('ORCA_ADMIN'), tenantId, input),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.CUSTOM_INQUIRY_REQUIRED' });
    expect(f.tx.servicePlanVersion.findUnique).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.tx.tenant.update).not.toHaveBeenCalled();
  });
  it.each(['ACTIVE', 'SUSPENDED', 'CLOSED'])(
    'does not attach a new draft to a seller in %s',
    async (status) => {
      const f = fixture();
      f.tenant.serviceStatus = status;
      await expect(
        f.service.create(actor('ORCA_ADMIN'), tenantId, input),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.CUSTOM_CONTRACT_NOT_ELIGIBLE',
      });
      expect(f.create).not.toHaveBeenCalled();
    },
  );
  it('does not replace a current seller agreement while creating a negotiated draft', async () => {
    const f = fixture();
    f.tenant.currentContractId = contractId;
    await expect(
      f.service.create(actor('ORCA_ADMIN'), tenantId, input),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.CUSTOM_CONTRACT_NOT_ELIGIBLE',
    });
    expect(f.create).not.toHaveBeenCalled();
    expect(f.tx.tenant.update).not.toHaveBeenCalled();
  });
  it('replays the same inquiry without a duplicate setting or outbox event', async () => {
    const f = fixture(),
      inquiry = { operationKey: userId, message: 'Synthetic negotiation' };
    const first = await f.service.inquire(actor('SELLER_OWNER'), inquiry);
    await expect(
      f.service.inquire(actor('SELLER_OWNER'), inquiry),
    ).resolves.toEqual(first);
    expect(f.tx.tenantSetting.create).toHaveBeenCalledTimes(1);
    expect(f.outbox).toHaveBeenCalledTimes(1);
    await expect(
      f.service.inquire(actor('SELLER_OWNER'), {
        ...inquiry,
        message: 'Changed terms',
      }),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.IDEMPOTENCY_CONFLICT' });
    expect(f.outbox).toHaveBeenCalledTimes(1);
  });
  it('does not silently accept a corrupt saved inquiry', async () => {
    const f = fixture();
    f.setSetting('{invalid');
    await expect(
      f.service.inquire(actor('SELLER_OWNER'), {
        operationKey: userId,
        message: 'Synthetic',
      }),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.INQUIRY_RECORD_INVALID' });
    expect(f.outbox).not.toHaveBeenCalled();
  });
  it('rejects a second inquiry with a fresh reference without creating another request or event', async () => {
    const f = fixture();
    await f.service.inquire(actor('SELLER_OWNER'), {
      operationKey: userId,
      message: 'Synthetic negotiation',
    });
    await expect(
      f.service.inquire(actor('SELLER_OWNER'), {
        operationKey: contractId,
        message: 'Another negotiation',
      }),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.CUSTOM_INQUIRY_PENDING',
      category: 'CONFLICT',
    });
    expect(f.tx.tenantSetting.create).toHaveBeenCalledTimes(1);
    expect(f.outbox).toHaveBeenCalledTimes(1);
  });
  it('reads persisted own requests after a new session without exposing hashes or sender IDs', async () => {
    const f = fixture();
    const input = { operationKey: userId, message: 'Synthetic negotiation' };
    const saved = await f.service.inquire(actor('SELLER_OWNER'), input);
    await expect(f.service.inquiries(actor('SELLER_OWNER'))).resolves.toEqual({
      inquiries: [{ ...saved, message: input.message }],
    });
    expect(f.transaction).toHaveBeenLastCalledWith(
      expect.objectContaining({ tenantId, action: 'workspace.read' }),
      expect.any(Function),
    );
    expect(f.tx.tenantSetting.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId, key: { startsWith: 'commercial.customInquiry.' } },
        take: 20,
        select: { value: true },
      }),
    );
  });
  it.each(roles.filter((role) => role !== 'SELLER_OWNER'))(
    'denies %s from the own inquiry listing',
    async (role) => {
      const f = fixture();
      await expect(f.service.inquiries(actor(role))).rejects.toMatchObject({
        code: 'COMMERCIAL.SELLER_OWNER_REQUIRED',
      });
      expect(f.transaction).not.toHaveBeenCalled();
    },
  );
  it('prevents an Owner from using a foreign seller path', async () => {
    const f = fixture();
    await expect(
      f.service.inquiries(actor('SELLER_OWNER'), contractId),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.ADMIN_REQUIRED' });
    expect(f.transaction).not.toHaveBeenCalled();
  });
  it('rejects a new inquiry when a current agreement already exists', async () => {
    const f = fixture();
    f.tenant.currentContractId = contractId;
    await expect(
      f.service.inquire(actor('SELLER_OWNER'), {
        operationKey: userId,
        message: 'Synthetic negotiation',
      }),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.CUSTOM_CONTRACT_NOT_ELIGIBLE',
    });
    expect(f.tx.tenantSetting.create).not.toHaveBeenCalled();
    expect(f.outbox).not.toHaveBeenCalled();
  });
  it.each([
    { name: 'empty', createBytes: () => new Uint8Array() },
    { name: 'non-PDF', createBytes: () => Buffer.from('not a PDF') },
    {
      name: 'over 20 MiB',
      createBytes: () => new Uint8Array(20 * 1024 * 1024 + 1),
    },
  ])('rejects $name PDF evidence before storage', async ({ createBytes }) => {
    // Jest enumerates object-table keys during registration; keep large byte arrays lazy.
    const bytes = createBytes();
    const f = fixture();
    await expect(
      f.service.uploadSignedEvidence(
        actor('ORCA_ADMIN'),
        tenantId,
        contractId,
        bytes,
        1,
      ),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.PDF_REQUIRED' });
    expect(f.storage.putImmutable).not.toHaveBeenCalled();
  });
  it('does not upload evidence for an inaccessible or stale draft', async () => {
    const f = fixture();
    f.setExists(false);
    await expect(
      f.service.uploadSignedEvidence(
        actor('ORCA_ADMIN'),
        tenantId,
        contractId,
        Buffer.from('%PDF-synthetic'),
        1,
      ),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.CUSTOM_CONTRACT_STALE' });
    expect(f.storage.putImmutable).not.toHaveBeenCalled();
  });
  it('does not attach an immutable artifact after a concurrent version change', async () => {
    const f = fixture();
    f.setChanged(0);
    await expect(
      f.service.uploadSignedEvidence(
        actor('ORCA_ADMIN'),
        tenantId,
        contractId,
        Buffer.from('%PDF-synthetic'),
        1,
      ),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.CUSTOM_CONTRACT_STALE' });
    expect(f.storage.putImmutable).toHaveBeenCalledTimes(1);
    expect(f.outbox).not.toHaveBeenCalled();
  });
  it.each([null, 'tenants/foreign/contracts/foreign/custom-signed-hash.pdf'])(
    'does not confirm missing or foreign evidence %s',
    async (key) => {
      const f = fixture();
      f.tenant.currentContractId = contractId;
      f.row.signedEvidenceKey = key;
      await expect(
        f.service.confirm(actor('ORCA_ADMIN'), tenantId, contractId, command),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.SIGNED_CUSTOM_EVIDENCE_REQUIRED',
      });
      expect(f.update).not.toHaveBeenCalled();
      expect(f.outbox).not.toHaveBeenCalled();
    },
  );
  it('confirms only a current evidenced version and issues the invoice request once', async () => {
    const f = fixture();
    f.tenant.currentContractId = contractId;
    f.row.signedEvidenceKey = `tenants/${tenantId}/contracts/${contractId}/custom-signed-synthetic.pdf`;
    const first = await f.service.confirm(
      actor('ORCA_ADMIN'),
      tenantId,
      contractId,
      command,
    );
    expect(first).toMatchObject({ status: 'CONFIRMED', version: 2 });
    await expect(
      f.service.confirm(actor('ORCA_ADMIN'), tenantId, contractId, command),
    ).resolves.toEqual(first);
    expect(f.outbox).toHaveBeenCalledTimes(1);
    expect(f.update).toHaveBeenCalledTimes(1);
    expect(f.outbox).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          type: 'commercial.invoice_requested',
          tenantId,
          aggregateId: contractId,
        }),
      ],
    });
  });
  it('does not confirm a draft after another agreement becomes current', async () => {
    const f = fixture();
    f.tenant.currentContractId = userId;
    await expect(
      f.service.confirm(actor('ORCA_ADMIN'), tenantId, contractId, command),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.CONTRACT_NOT_CURRENT' });
    expect(f.outbox).not.toHaveBeenCalled();
  });
});
