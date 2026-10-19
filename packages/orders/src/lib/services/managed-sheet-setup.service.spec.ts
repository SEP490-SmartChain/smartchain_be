import { ConfigService } from '@nestjs/config';
import { CredentialCrypto } from '@orca/catalog';
import type { PrismaService } from '@orca/db';
import { ManagedSheetSetupService } from './managed-sheet-setup.service';
import type { OrderImportService } from './order-import.service';
import type { ManagedSheetProvisioner } from '../ports/managed-sheet-provisioner';

const context = {
  actorScope: 'TENANT',
  tenantId: '00000000-0000-4000-8000-000000000001',
  sellerUserId: 'owner',
  action: 'orders.create',
} as const;
const result = {
  spreadsheetId: 'test_document_identifier_12345',
  sheetId: '123',
  name: 'Orders',
};
function fixture() {
  const config = new ConfigService({
    ORCA_MANAGED_SHEETS_ENABLED: 'true',
    CREDENTIAL_ENCRYPTION_KEY: '12'.repeat(32),
  });
  const crypto = new CredentialCrypto(config);
  type Row = {
    id: string;
    status: string;
    updatedAt: Date;
    encryptedCredentials: unknown;
  };
  let row: Row | null = null;
  const connection = {
    findFirst: jest.fn().mockImplementation(async () => row),
    create: jest
      .fn()
      .mockImplementation(
        async ({ data }: { data: Row }) =>
          (row = { ...data, status: 'UNVERIFIED', updatedAt: new Date() }),
      ),
    updateMany: jest
      .fn()
      .mockImplementation(async ({ data }: { data: Partial<Row> }) => {
        if (row) row = { ...row, ...data, updatedAt: new Date() };
        return { count: 1 };
      }),
  };
  const tx = { integrationConnection: connection, $executeRaw: jest.fn() };
  const db = {
    withOrcaActor: jest
      .fn()
      .mockImplementation(
        (_actor: unknown, work: (transaction: typeof tx) => unknown) =>
          work(tx),
      ),
  };
  const importer = {
    template: jest.fn().mockResolvedValue({ contentBase64: 'workbook' }),
  };
  const provisioner = {
    available: jest.fn().mockReturnValue(true),
    provision: jest.fn().mockResolvedValue(result),
  };
  const issue = jest.fn().mockResolvedValue({
    rawKey: 'private-test-key',
    apiKey: { id: 'key-id' },
  });
  const service = new ManagedSheetSetupService(
    db as unknown as PrismaService,
    crypto,
    importer as unknown as OrderImportService,
    provisioner as unknown as ManagedSheetProvisioner,
    config,
  );
  return {
    service,
    db,
    config,
    crypto,
    connection,
    importer,
    provisioner,
    issue,
    row: () => row,
    requireRow: () => {
      if (!row) throw new Error('Expected saved setup');
      return row;
    },
    setRow: (value: Row) => {
      row = value;
    },
  };
}
describe('Managed seller sheet setup', () => {
  it('uses own scope, encrypts the scoped key and reuses the confirmed connection', async () => {
    const f = fixture();
    expect(
      await f.service.create(context, 'owner@example.test', f.issue),
    ).toEqual(result);
    expect(f.provisioner.provision).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerEmail: 'owner@example.test',
        channelKey: 'private-test-key',
        templateBase64: 'workbook',
      }),
    );
    expect(f.connection.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: context.tenantId,
          provider: 'ORCA_MANAGED_ORDER_SHEETS',
        }),
      }),
    );
    expect(JSON.stringify(f.row())).not.toContain('private-test-key');
    expect(f.crypto.decrypt(f.row()?.encryptedCredentials)).toEqual(
      expect.objectContaining({ channelKey: 'private-test-key', ...result }),
    );
    await f.service.create(context, 'owner@example.test', f.issue);
    expect(f.issue).toHaveBeenCalledTimes(1);
    expect(f.provisioner.provision).toHaveBeenCalledTimes(1);
    expect(f.db.withOrcaActor).toHaveBeenCalledWith(
      context,
      expect.any(Function),
    );
  });
  it('upgrades legacy connections without reusing their document or losing history and reuses the generation on retry', async () => {
    const f = fixture();
    f.setRow({
      id: context.tenantId,
      status: 'CONNECTED',
      updatedAt: new Date(),
      encryptedCredentials: f.crypto.encrypt({
        channelKey: 'stable-key',
        spreadsheetId: 'legacy_document_identifier_12345',
        sheetId: '42',
        name: 'Old Orders',
      }),
    });
    f.provisioner.provision.mockRejectedValueOnce(
      new Error('unknown external outcome'),
    );
    await expect(
      f.service.create(context, 'owner@example.test', f.issue),
    ).rejects.toMatchObject({ code: 'ORDERS.SHEET_SETUP_NOT_CONFIRMED' });
    const pending = f.crypto.decrypt(f.requireRow().encryptedCredentials);
    expect(pending).toMatchObject({
      spreadsheetId: 'legacy_document_identifier_12345',
      previousSpreadsheetId: 'legacy_document_identifier_12345',
      previousSheetId: '42',
    });
    expect(pending.documentKey).not.toBe(context.tenantId);
    expect(pending.templateVersion).toBeUndefined();
    f.setRow({ ...f.requireRow(), updatedAt: new Date(Date.now() - 180001) });
    await f.service.create(context, 'owner@example.test', f.issue);
    const upgraded = f.crypto.decrypt(f.requireRow().encryptedCredentials);
    expect(upgraded).toMatchObject({
      ...result,
      documentKey: pending.documentKey,
      templateVersion: '4',
      previousSheetId: '42',
    });
    expect(f.provisioner.provision).toHaveBeenLastCalledWith(
      expect.objectContaining({
        connectionId: context.tenantId,
        documentKey: pending.documentKey,
        channelKey: 'stable-key',
      }),
    );
    expect(f.issue).not.toHaveBeenCalled();
    await f.service.create(context, 'owner@example.test', f.issue);
    expect(f.provisioner.provision).toHaveBeenCalledTimes(2);
  });
  it('blocks concurrent requests and recovers a stale lease', async () => {
    const f = fixture();
    f.setRow({
      id: context.tenantId,
      status: 'UNVERIFIED',
      updatedAt: new Date(),
      encryptedCredentials: f.crypto.encrypt({ channelKey: 'stable-key' }),
    });
    await expect(
      f.service.create(context, 'owner@example.test', f.issue),
    ).rejects.toMatchObject({ code: 'ORDERS.SHEET_SETUP_IN_PROGRESS' });
    f.setRow({ ...f.requireRow(), updatedAt: new Date(Date.now() - 600001) });
    expect((await f.service.current(context))?.status).toBe('FAILED');
    await f.service.create(context, 'owner@example.test', f.issue);
    expect(f.issue).not.toHaveBeenCalled();
    expect(f.provisioner.provision).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: context.tenantId,
        channelKey: 'stable-key',
      }),
    );
  });
  it('retains the key after an unknown external outcome and enforces retry cooldown', async () => {
    const f = fixture();
    f.provisioner.provision.mockRejectedValue(
      new Error('remote secret should not escape'),
    );
    await expect(
      f.service.create(context, 'owner@example.test', f.issue),
    ).rejects.toMatchObject({ code: 'ORDERS.SHEET_SETUP_NOT_CONFIRMED' });
    expect(f.row()?.status).toBe('FAILED');
    expect((await f.service.current(context))?.status).toBe('UNVERIFIED');
    await expect(
      f.service.create(context, 'owner@example.test', f.issue),
    ).rejects.toMatchObject({ code: 'ORDERS.SHEET_SETUP_IN_PROGRESS' });
    f.setRow({ ...f.requireRow(), updatedAt: new Date(Date.now() - 180001) });
    f.provisioner.provision.mockResolvedValue(result);
    await f.service.create(context, 'owner@example.test', f.issue);
    expect(f.issue).toHaveBeenCalledTimes(1);
  });
  it('does not touch persistence or issue keys when the platform is disabled', async () => {
    const f = fixture();
    f.config.set('ORCA_MANAGED_SHEETS_ENABLED', 'false');
    expect(await f.service.current(context)).toBeNull();
    await expect(
      f.service.create(context, 'owner@example.test', f.issue),
    ).rejects.toMatchObject({ code: 'ORDERS.SHEET_SETUP_UNAVAILABLE' });
    expect(f.db.withOrcaActor).not.toHaveBeenCalled();
    expect(f.issue).not.toHaveBeenCalled();
  });
});
