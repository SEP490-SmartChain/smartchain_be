import { Injectable } from '@nestjs/common';
import { AdminDivisionType } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@smartchain/db';
import { ApplicationError } from '@smartchain/shared';

import type {
  AdminDivisionPage,
  AdminDivisionQueryDto,
} from '../dto/admin-division.dto';
import { normalizeVietnameseName } from '../utils/vietnamese-name.util';

/** Read-only administrative catalogue (global master data, seeded by script). */
@Injectable()
export class AdminDivisionService {
  constructor(private readonly db: PrismaService) {}

  provinces(
    context: OrcaDatabaseContext,
    query: AdminDivisionQueryDto,
  ): Promise<AdminDivisionPage> {
    return this.page(context, AdminDivisionType.PROVINCE, null, query);
  }

  async wards(
    context: OrcaDatabaseContext,
    provinceCode: string,
    query: AdminDivisionQueryDto,
  ): Promise<AdminDivisionPage> {
    if (!/^[0-9]{1,10}$/.test(provinceCode))
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'ADMIN_DIVISION.INVALID_PROVINCE_CODE',
        message: 'Province code is invalid.',
      });
    return this.page(context, AdminDivisionType.WARD, provinceCode, query);
  }

  private page(
    context: OrcaDatabaseContext,
    type: AdminDivisionType,
    parentCode: string | null,
    query: AdminDivisionQueryDto,
  ): Promise<AdminDivisionPage> {
    const limit = query.limit ?? 100;
    const search = query.search ? normalizeVietnameseName(query.search) : '';
    return this.db.withOrcaActor(context, async (tx) => {
      const rows = await tx.adminDivision.findMany({
        where: {
          type,
          ...(parentCode ? { parentCode } : {}),
          ...(search ? { nameNormalized: { contains: search } } : {}),
        },
        orderBy: { code: 'asc' },
        take: limit + 1,
        ...(query.cursor ? { cursor: { code: query.cursor }, skip: 1 } : {}),
        select: { code: true, name: true, type: true, parentCode: true },
      });
      const items = rows.slice(0, limit);
      const hasNext = rows.length > limit;
      return {
        items,
        pagination: {
          limit,
          hasNext,
          nextCursor: hasNext ? (items.at(-1)?.code ?? null) : null,
        },
      };
    });
  }

  /** Province exists; ward (when given) belongs to it. Throws a typed conflict otherwise. */
  async assertAddress(
    context: OrcaDatabaseContext,
    provinceCode: string,
    wardCode: string,
  ): Promise<void> {
    const rows = await this.db.withOrcaActor(context, (tx) =>
      tx.adminDivision.findMany({
        where: { code: { in: [provinceCode, wardCode] } },
        select: { code: true, type: true, parentCode: true },
      }),
    );
    const province = rows.find(
      (r) => r.code === provinceCode && r.type === AdminDivisionType.PROVINCE,
    );
    const ward = rows.find(
      (r) =>
        r.code === wardCode &&
        r.type === AdminDivisionType.WARD &&
        r.parentCode === provinceCode,
    );
    if (!province || !ward)
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'WAREHOUSE.INVALID_ADDRESS_DIVISION',
        message: 'Province or ward is not in the administrative catalogue.',
        messageKey: 'warehouse.invalidAddressDivision',
      });
  }
}
