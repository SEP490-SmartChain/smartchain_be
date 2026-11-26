import type { OrcaRlsContext } from '@orca/db';

import type { AsnPage, AsnSummary } from '../domain/asn.types';
import { AsnRepository } from '../domain/asn.types';
import { AsnService } from './asn.service';

const context: OrcaRlsContext = {
  actorScope: 'TENANT',
  tenantId: '00000100-0000-0000-0000-000000000001',
  sellerUserId: '00000200-0000-0000-0000-000000000001',
  action: 'asn.read',
};

const asn = { id: '00000000-0000-4000-8000-000000000001' } as AsnSummary;

describe('AsnService', () => {
  it('delegates scoped listing to the repository', async () => {
    const page: AsnPage = {
      items: [asn],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    };
    const repository = {
      list: jest.fn().mockResolvedValue(page),
    } as unknown as AsnRepository;
    const service = new AsnService(repository);

    await expect(
      service.list({ limit: 20, warehouseId: undefined }, context),
    ).resolves.toBe(page);
    expect(repository.list).toHaveBeenCalledWith(
      { limit: 20, warehouseId: undefined },
      context,
    );
  });

  it('turns a missing ASN into a stable not-found error', async () => {
    const repository = {
      get: jest.fn().mockResolvedValue(null),
    } as unknown as AsnRepository;
    const service = new AsnService(repository);

    await expect(service.get(asn.id, context)).rejects.toMatchObject({
      code: 'INBOUND.ASN_NOT_FOUND',
      category: 'NOT_FOUND',
    });
  });

  it('passes the optimistic version to submit and cancel commands', async () => {
    const repository = {
      submit: jest.fn().mockResolvedValue(asn),
      cancel: jest.fn().mockResolvedValue(asn),
    } as unknown as AsnRepository;
    const service = new AsnService(repository);

    await expect(
      service.submit(asn.id, 3, { ...context, action: 'asn.update' }),
    ).resolves.toBe(asn);
    await expect(
      service.cancel(
        asn.id,
        { version: 4, reason: 'No longer needed' },
        { ...context, action: 'asn.delete' },
      ),
    ).resolves.toBe(asn);
    expect(repository.submit).toHaveBeenCalledWith(asn.id, 3, {
      ...context,
      action: 'asn.update',
    });
    expect(repository.cancel).toHaveBeenCalledWith(
      asn.id,
      { version: 4, reason: 'No longer needed' },
      {
        ...context,
        action: 'asn.delete',
      },
    );
  });

  it('delegates warehouseOptions lookup to the repository', async () => {
    const page = {
      items: [
        {
          id: '00000400-0000-4000-8000-000000000001',
          code: 'HN',
          name: 'Ha Noi',
        },
      ],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    };
    const repository = {
      warehouseOptions: jest.fn().mockResolvedValue(page),
    } as unknown as AsnRepository;
    const service = new AsnService(repository);

    await expect(
      service.warehouseOptions(
        { limit: 20 },
        { ...context, action: 'asn.create' },
      ),
    ).resolves.toBe(page);
    expect(repository.warehouseOptions).toHaveBeenCalledWith(
      { limit: 20 },
      { ...context, action: 'asn.create' },
    );
  });
});
