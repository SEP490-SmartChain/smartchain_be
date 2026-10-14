import { Injectable } from '@nestjs/common';
import { PrismaService, type OrcaDatabaseContext } from '@smartchain/db';
import { ApplicationError } from '@smartchain/shared';

export interface OrderLocation {
  code: string;
  name: string;
  type: 'PROVINCE' | 'WARD';
  parentCode: string | null;
}

export function locationName(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase('vi')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/^(tinh|thanh pho|tp\.?|phuong|xa|dac khu)\s+/, '')
    .replace(/\s+/g, ' ');
}

/** Preserve accents first: Sơn Hà and Sơn Hạ are different official wards. */
export function matchOrderLocations<T extends { name: string }>(
  locations: readonly T[],
  name: string,
): T[] {
  const accented = (value: string) =>
    value
      .trim()
      .normalize('NFC')
      .toLocaleLowerCase('vi')
      .replace(/^(tỉnh|thành phố|tp\.?|phường|xã|đặc khu)\s+/, '')
      .replace(/\s+/g, ' ');
  const exact = locations.filter(
    (location) => accented(location.name) === accented(name),
  );
  return exact.length
    ? exact
    : locations.filter(
        (location) => locationName(location.name) === locationName(name),
      );
}

/** Public address reference data, queried only after verifying the live seller owner. */
@Injectable()
export class OrderLocationsService {
  constructor(private readonly db: PrismaService) {}

  /** Basic own-seller entry metadata for an already authenticated orders:write integration. No prices or credentials. */
  channelOptions(
    client: { tenantId: string; apiKeyId: string },
    skus?: readonly string[],
  ) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.actor_scope','CHANNEL',true),set_config('app.current_tenant',${client.tenantId},true),set_config('app.api_key_id',${client.apiKeyId},true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.orca_action','orders.create',true),set_config('app.warehouse','',true),set_config('app.system_job','',true)`;
      const [actor] = await tx.$queryRaw<
        { allowed: boolean }[]
      >`SELECT current_user='app_user' AND public.orca_order_channel_active() AS allowed`;
      if (!actor?.allowed)
        throw new ApplicationError({
          code: 'AUTH.FORBIDDEN',
          category: 'AUTHORIZATION',
          message: 'An active seller order key is required.',
          messageKey: 'common.forbidden',
        });
      const products = await tx.product.findMany({
        where: {
          tenantId: client.tenantId,
          deletedAt: null,
          ...(skus ? { sku: { in: [...skus] } } : { isActive: true }),
        },
        select: { id: true, sku: true, name: true },
        take: 5000,
      });
      const locations = await tx.adminDivision.findMany({
        where: { type: { in: ['PROVINCE', 'WARD'] } },
        select: { code: true, name: true, type: true, parentCode: true },
        take: 20000,
      });
      return { products, locations };
    });
  }

  list(context: OrcaDatabaseContext): Promise<OrderLocation[]> {
    return this.db.withOrcaActor(
      { ...context, action: 'catalog.read' },
      async (tx) => {
        const [actor] = await tx.$queryRaw<
          { allowed: boolean }[]
        >`SELECT public.orca_has_seller_role(ARRAY['SELLER_OWNER']::text[]) AS allowed`;
        if (context.actorScope !== 'TENANT' || !actor?.allowed)
          throw new ApplicationError({
            code: 'AUTH.FORBIDDEN',
            category: 'AUTHORIZATION',
            message: 'Seller owner access is required.',
            messageKey: 'common.forbidden',
          });
        const records = await tx.adminDivision.findMany({
          where: { type: { in: ['PROVINCE', 'WARD'] } },
          select: { code: true, name: true, type: true, parentCode: true },
          orderBy: [{ name: 'asc' }, { code: 'asc' }],
          take: 20001,
        });
        if (records.length > 20000)
          throw new ApplicationError({
            code: 'ORDERS.INVALID_WORKBOOK',
            category: 'VALIDATION',
            message: 'The address directory exceeds the workbook limit.',
            messageKey: 'orders.INVALID_WORKBOOK',
          });
        return records as OrderLocation[];
      },
    );
  }
}
