import type { OrcaDatabaseContext, PrismaService } from '@smartchain/db';

import { AdminDivisionService } from './admin-division.service';

const context = {
  actorScope: 'PLATFORM',
  platformUserId: '00000000-0000-4000-8000-000000000001',
  action: 'warehouse.read',
} as unknown as OrcaDatabaseContext;

function harness(rows: unknown[]) {
  const findMany = jest.fn().mockResolvedValue(rows);
  const db = {
    withOrcaActor: (_ctx: unknown, fn: (tx: unknown) => unknown) =>
      fn({ adminDivision: { findMany } }),
  } as unknown as PrismaService;
  return { findMany, service: new AdminDivisionService(db) };
}
const row = (code: string) => ({
  code,
  name: `Name ${code}`,
  type: 'PROVINCE',
  parentCode: null,
});

describe('AdminDivisionService', () => {
  it('returns the project list contract so the interceptor can fill meta.pagination', async () => {
    const { service, findMany } = harness([row('01'), row('02'), row('03')]);
    const page = await service.provinces(context, { limit: 2 });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 3, orderBy: { code: 'asc' } }),
    );
    expect(page.items.map((r) => r.code)).toEqual(['01', '02']);
    expect(page.pagination).toEqual({
      limit: 2,
      hasNext: true,
      nextCursor: '02',
    });
    expect(page).not.toHaveProperty('hasMore');
  });

  it('marks the last page and searches accent-insensitively', async () => {
    const { service, findMany } = harness([row('79')]);
    const page = await service.provinces(context, { search: 'Hồ Chí Minh' });
    expect(page.pagination).toMatchObject({ hasNext: false, nextCursor: null });
    expect(findMany.mock.calls[0]?.[0].where).toMatchObject({
      nameNormalized: { contains: 'ho chi minh' },
    });
  });

  it('rejects a non-numeric province code before touching the database', async () => {
    const { service, findMany } = harness([]);
    await expect(
      service.wards(context, "01'; DROP TABLE x", {}),
    ).rejects.toMatchObject({ code: 'ADMIN_DIVISION.INVALID_PROVINCE_CODE' });
    expect(findMany).not.toHaveBeenCalled();
  });
});
