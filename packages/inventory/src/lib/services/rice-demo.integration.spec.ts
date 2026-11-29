import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { PrismaClient } from '@prisma/client';
import { verify } from 'argon2';
import { type PrismaService, type OrcaRlsContext } from '@orca/db';

import { InventoryClock } from '../adapters/inventory-clock';
import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { PrismaAsnRepository } from '../repositories/prisma-asn.repository';
import { AsnArrivalService } from './asn-arrival.service';
import { AsnService } from './asn.service';

const enabled = Boolean(
  process.env['SS1099_OWNER_URL'] && process.env['SS1099_APP_URL'],
);
const site = process.env['SS1099_SITE'] ?? 'HN';
if (!['HN', 'DN'].includes(site))
  throw new Error('Unsupported rice fixture site.');
const id = (n: number): string =>
  `10990000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function fixtureUrl(name: string): string {
  const value = process.env[name];
  if (!value || process.env['ORCA_DISPOSABLE_DB'] !== '1')
    throw new Error('Explicit SS1099 test target required.');
  const url = new URL(value);
  if (
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    url.pathname !== '/orca_ss1099_test'
  )
    throw new Error(
      'SS1099 must use its dedicated loopback disposable database.',
    );
  return value;
}

(enabled ? describe : describe.skip)(
  'SS-1099 rice fixture on restricted PostgreSQL',
  () => {
    let owner: PrismaClient;
    let app: PrismaService;
    let service: AsnService;
    const seller = (action: OrcaRlsContext['action']): OrcaRlsContext => ({
      actorScope: 'TENANT',
      tenantId: id(1),
      sellerUserId: id(2),
      action,
    });
    const platform = (
      actor: number,
      action: OrcaRlsContext['action'],
    ): OrcaRlsContext => ({
      actorScope: 'PLATFORM',
      platformUserId: id(actor),
      warehouseId: id(20),
      action,
    });
    beforeAll(async () => {
      owner = new PrismaClient({
        datasourceUrl: fixtureUrl('SS1099_OWNER_URL'),
      });
      app = createInventoryIntegrationPrisma({
        datasourceUrl: fixtureUrl('SS1099_APP_URL'),
      });
      const [role] = await app.$queryRaw<
        { rolsuper: boolean; rolbypassrls: boolean }[]
      >`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`;
      expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
      service = new AsnService(new PrismaAsnRepository(app));
    });
    afterAll(async () => {
      await app?.$disconnect();
      await owner?.$disconnect();
    });

    it('provides 200 declared bags with sufficient empty capacity, active login principals and no physical/financial evidence', async () => {
      const draft = await service.get(id(60), seller('asn.read'));
      expect(draft).toMatchObject({
        status: 'DRAFT',
        cartonCount: 20,
        version: 1,
        cartonLabelRefs: [],
        receiptIds: [],
        lines: [
          {
            sku: 'SS1099-RICE-5KG',
            declaredQty: 200,
            receivedQty: 0,
            acceptedQty: 0,
            quarantinedQty: 0,
            rejectedQty: 0,
          },
        ],
      });
      expect(
        await owner.warehouse.findUniqueOrThrow({ where: { id: id(20) } }),
      ).toMatchObject({
        code: `SS1099-${site}`,
        region: site === 'DN' ? 'CENTRAL' : 'NORTH',
        provinceCode: site === 'DN' ? '48' : '01',
      });
      const product = await owner.product.findUniqueOrThrow({
        where: { id: id(50) },
      });
      expect(product).toMatchObject({
        weightG: 5000,
        trackLot: true,
        trackExpiry: true,
        manufactureRequired: true,
        shelfLifeDays: 180,
      });
      expect(
        product.lengthCm
          .mul(product.widthCm)
          .mul(product.heightCm)
          .div(1000000)
          .toString(),
      ).toBe('0.008');
      const bins = await owner.binLocation.findMany({
        where: { warehouseId: id(20) },
      });
      expect(bins).toHaveLength(4);
      expect(
        bins.every(
          (bin) =>
            bin.maxWeightG >= 200 * product.weightG &&
            bin.maxVolumeM3.gte('1.6'),
        ),
      ).toBe(true);
      expect(
        await owner.tenant.findUnique({
          where: { id: id(1) },
          select: { serviceStatus: true },
        }),
      ).toEqual({ serviceStatus: 'ACTIVE' });
      expect(
        await owner.platformUserWarehouse.count({
          where: { warehouseId: id(20), revokedAt: null },
        }),
      ).toBe(2);
      const login = await owner.user.findUniqueOrThrow({
        where: { id: id(2) },
      });
      expect(await verify(login.passwordHash, 'Demo@123456')).toBe(true);
      expect(await owner.productLot.count({ where: { tenantId: id(1) } })).toBe(
        0,
      );
      expect(
        await owner.inventoryStock.count({ where: { tenantId: id(1) } }),
      ).toBe(0);
      expect(
        await owner.inventoryTransaction.count({ where: { tenantId: id(1) } }),
      ).toBe(0);
      expect(
        await owner.billableEvent.count({ where: { tenantId: id(1) } }),
      ).toBe(0);
      expect(
        await owner.paymentTransaction.count({ where: { tenantId: id(1) } }),
      ).toBe(0);
    });

    it('isolates the draft from another real Seller and disallows warehouse mutation of Seller declarations', async () => {
      const foreign = randomUUID();
      await owner.tenant.create({
        data: {
          id: foreign,
          name: 'Synthetic foreign Seller',
          slug: `ss1099-foreign-${foreign}`,
        },
      });
      const foreignUser = await new IntegrationPrincipals(owner).sellerUser(
        foreign,
        'SELLER_OWNER',
      );
      await expect(
        service.get(id(60), {
          actorScope: 'TENANT',
          tenantId: foreign,
          sellerUserId: foreignUser,
          action: 'asn.read',
        }),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_NOT_FOUND' });
      await expect(
        service.submit(id(60), 1, platform(12, 'asn.update')),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_INVALID_STATE' });
      expect(
        await owner.inboundShipment.findUnique({
          where: { id: id(60) },
          select: { status: true, version: true },
        }),
      ).toEqual({ status: 'DRAFT', version: 1 });
    });

    it('submits and checks in through normal services without manufacturing stock, and reseeding preserves the progressed receipt', async () => {
      const submitted = await service.submit(id(60), 1, seller('asn.update'));
      expect(submitted.status).toBe('SUBMITTED');
      expect(submitted.cartonLabelRefs).toHaveLength(20);
      expect(new Set(submitted.cartonLabelRefs).size).toBe(20);
      const arrival = new AsnArrivalService(app, new InventoryClock());
      await expect(
        arrival.checkIn(
          id(60),
          submitted.version,
          platform(11, 'asn_arrival.create'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_NOT_FOUND' });
      const arrived = await arrival.checkIn(
        id(60),
        submitted.version,
        platform(12, 'asn_arrival.create'),
      );
      expect(arrived).toMatchObject({
        asnId: id(60),
        warehouseId: id(20),
        version: submitted.version + 1,
      });
      const original = await owner.inboundLine.findUniqueOrThrow({
        where: { id: id(61) },
      });
      const seed = readFileSync(
        path.resolve(
          __dirname,
          '../../../../../scripts/sql/16-screen1-rice-demo.sql',
        ),
        'utf8',
      );
      // Execute the seed as the disposable migration owner; runtime actions above use app_user.
      const container = process.env['SS1099_CONTAINER'];
      if (!container)
        throw new Error('Runner-owned disposable container is required.');
      execFileSync(
        'docker',
        [
          'exec',
          '--interactive',
          container,
          'psql',
          '-X',
          '-q',
          '-U',
          'postgres',
          '-d',
          'orca_ss1099_test',
          '-v',
          'ON_ERROR_STOP=1',
        ],
        {
          input: `SET orca.ss1099_site='${site}';\n${seed}`,
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );
      const current = await service.get(id(60), seller('asn.read'));
      expect(current).toMatchObject({
        status: 'ARRIVED',
        version: arrived.version,
        receiptIds: [arrived.receiptId],
        lines: [{ declaredQty: 200, receivedQty: 0, acceptedQty: 0 }],
      });
      expect(
        await owner.inboundLine.findUniqueOrThrow({ where: { id: id(61) } }),
      ).toEqual(original);
      expect(
        await owner.inboundReceipt.count({
          where: { inboundShipmentId: id(60) },
        }),
      ).toBe(1);
      expect(
        await owner.receiptCount.count({ where: { tenantId: id(1) } }),
      ).toBe(0);
      expect(
        await owner.putawayTask.count({ where: { tenantId: id(1) } }),
      ).toBe(0);
      expect(
        await owner.inventoryStock.count({ where: { tenantId: id(1) } }),
      ).toBe(0);
      expect(
        await owner.inventoryTransaction.count({ where: { tenantId: id(1) } }),
      ).toBe(0);
      expect(await owner.productLot.count({ where: { tenantId: id(1) } })).toBe(
        0,
      );
    });
  },
);
