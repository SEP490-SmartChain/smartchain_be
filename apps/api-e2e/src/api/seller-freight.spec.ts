import 'dotenv/config';
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { hash as argon2Hash } from 'argon2';
import axios, { type AxiosError } from 'axios';
import { Workbook } from 'exceljs';
import { PrismaClient } from '@prisma/client';

import { addEventHandler } from 'jest-circus';
import { appendFileSync, mkdirSync } from 'node:fs';

if (process.env['GITHUB_ACTIONS'] === 'true') {
  addEventHandler((event) => {
    if (event.name !== 'test_fn_failure' && event.name !== 'hook_failure')
      return;
    const error = event.error as {
      message?: string;
      stack?: string;
      code?: string;
      response?: { status?: number; data?: { error?: { code?: string } } };
      matcherResult?: { name?: string };
    };
    const message = String(error?.message ?? event.error);
    const stack = String(error?.stack ?? '');
    const reason = message.match(
      /SMTP worker (?:did not shut down cleanly|exited before teardown) \([A-Z0-9]+\)|Exceeded timeout of [0-9]+ ms|SMTP receipt timed out|Request failed with status code [0-9]+/i,
    )?.[0];
    const safeCode = (v: unknown) =>
      typeof v === 'string' && /^[A-Z0-9_.]{1,80}$/.test(v) ? v : undefined;
    mkdirSync('coverage/api-e2e', { recursive: true });
    appendFileSync(
      'coverage/api-e2e/seller-freight-failures.jsonl',
      JSON.stringify({
        event: event.name,
        test:
          event.name === 'test_fn_failure' ? event.test.name : event.hook.type,
        reason,
        code: safeCode(error?.response?.data?.error?.code ?? error?.code),
        status: error?.response?.status,
        jwtAccessConfigured: Boolean(process.env['JWT_ACCESS_SECRET']),
        jwtRefreshConfigured: Boolean(process.env['JWT_REFRESH_SECRET']),
        matcher: error?.matcherResult?.name,
        frames: [
          ...stack.matchAll(
            /(?:seller-freight|password-reset)\.spec\.ts:\d+:\d+/g,
          ),
        ].map((match) => match[0]),
      }) + '\n',
    );
  });
}

const RUN_E2E =
  process.env['ORCA_DISPOSABLE_DB'] === '1' &&
  Boolean(process.env['DIRECT_DATABASE_URL']);
const describeE2E = RUN_E2E ? describe : describe.skip;

const MOCK3PL_CONTROL_URL = process.env['E2E_MOCK3PL_CONTROL_URL'] ?? '';
const P4_MOCK = process.env['E2E_P4_MOCK3PL_URL'];
const P4_TEST = P4_MOCK ? it : it.skip;

const IDS = {
  tenantA: '00009100-0000-4000-8000-000000000001',
  tenantB: '00009100-0000-4000-8000-000000000002',
  ownerA: '00009200-0000-4000-8000-000000000001',
  staffA: '00009200-0000-4000-8000-000000000002',
  ownerB: '00009200-0000-4000-8000-000000000003',
  opsUser: '00009300-0000-4000-8000-000000000002',
  whSelectedStocked: '00009400-0000-4000-8000-000000000001',
  whOutsideStocked: '00009400-0000-4000-8000-000000000002',
  whSelectedZeroStock: '00009400-0000-4000-8000-000000000003',
  planStd: '00009910-0000-4000-8000-000000000001',
  planVer: '00009911-0000-4000-8000-000000000001',
  svcTariff: '00009912-0000-4000-8000-000000000001',
  frtTariff: '00009913-0000-4000-8000-000000000001',
  contractA: '00009914-0000-4000-8000-000000000001',
  accGhnHcm: '00009922-0000-4000-8000-000000000001',
  accGhtkHn: '00009922-0000-4000-8000-000000000002',
  productA: '00009930-0000-4000-8000-000000000001',
  orderRecorded: '00009940-0000-4000-8000-000000000001',
  orderSplit: '00009940-0000-4000-8000-000000000002',
  orderUnallocated: '00009940-0000-4000-8000-000000000003',
  orderForeignB: '00009940-0000-4000-8000-000000000004',
  foRecorded: '00009950-0000-4000-8000-000000000001',
  foSplit1: '00009950-0000-4000-8000-000000000002',
  foSplit2: '00009950-0000-4000-8000-000000000003',
  packRecorded: '00009960-0000-4000-8000-000000000001',
  packSplit1: '00009960-0000-4000-8000-000000000002',
  packSplit2: '00009960-0000-4000-8000-000000000003',
};

describeE2E(
  'Seller Freight E2E (disposable Postgres + Redis + mock3pl + live API)',
  () => {
    let prisma: PrismaClient;
    let ghnId: string;
    let ghtkId: string;
    let ownerAToken = '';
    let staffAToken = '';
    let opsToken = '';

    async function mock3plStats(): Promise<{ quoteCalls: number }> {
      if (!MOCK3PL_CONTROL_URL) return { quoteCalls: 0 };
      const res = await axios.get<{ quoteCalls: number }>(
        `${MOCK3PL_CONTROL_URL}/stats`,
      );
      return res.data;
    }

    async function setMock3plMode(mode: 'ok' | 'fail'): Promise<void> {
      if (!MOCK3PL_CONTROL_URL) return;
      await axios.post(`${MOCK3PL_CONTROL_URL}/mode`, { mode });
    }

    beforeAll(async () => {
      prisma = new PrismaClient({
        datasources: { db: { url: process.env['DIRECT_DATABASE_URL'] } },
      });
      await prisma.$connect();

      const pwHash = await argon2Hash('OrcaE2ePass#1');
      const businessToday = new Date().toISOString().slice(0, 10);

      // Integration fixtures can already own these codes under different UUIDs.
      const carrier = (code: string) =>
        prisma.carrier.upsert({
          where: { code },
          update: {},
          create: { code, name: `${code} E2E` },
          select: { id: true },
        });
      ghnId = (await carrier('GHN')).id;
      ghtkId = (await carrier('GHTK')).id;

      const service = (
        carrierId: string,
        code: string,
        name: string,
        volumetricDivisor: number,
      ) =>
        prisma.carrierService.upsert({
          where: { carrierId_code: { carrierId, code } },
          update: {},
          create: {
            carrierId,
            code,
            name,
            volumetricDivisor,
            transportMode: 'ROAD',
          },
          select: { id: true },
        });
      const ghnService = await service(ghnId, '2', 'Standard', 5000);
      await service(ghtkId, 'ROAD', 'Road', 6000);

      const seedStatements = [
        `INSERT INTO admin_divisions (code, type, parent_code, name, name_normalized, updated_at) VALUES
        ('79', 'PROVINCE', NULL, 'Thành phố Hồ Chí Minh', 'thanh pho ho chi minh', now()),
        ('79001', 'WARD', '79', 'Phường Linh Xuân', 'phuong linh xuan', now()),
        ('01', 'PROVINCE', NULL, 'Thành phố Hà Nội', 'thanh pho ha noi', now()),
        ('01001', 'WARD', '01', 'Phường Phúc Xá', 'phuong phuc xa', now())
      ON CONFLICT (code) DO NOTHING`,
        `INSERT INTO roles (id, code, name, updated_at) VALUES
        (gen_random_uuid(), 'SELLER_OWNER', 'Seller Owner', now()),
        (gen_random_uuid(), 'SELLER_STAFF', 'Seller Staff', now()),
        (gen_random_uuid(), 'OPS_DISPATCHER', 'Ops Dispatcher', now())
      ON CONFLICT (code) DO NOTHING`,
        `INSERT INTO tenants (id, name, slug, service_status, updated_at) VALUES
        ('${IDS.tenantA}', 'E2E Seller A', 'e2e-seller-a', 'PENDING_ACTIVATION', now()),
        ('${IDS.tenantB}', 'E2E Seller B', 'e2e-seller-b', 'PENDING_ACTIVATION', now())
      ON CONFLICT (id) DO NOTHING`,
        `INSERT INTO users (id, tenant_id, email, password_hash, full_name, status, email_verified_at, updated_at) VALUES
        ('${IDS.ownerA}', '${IDS.tenantA}', 'owner-a-e2e@orca.test', '${pwHash}', 'Owner A', 'ACTIVE', now(), now()),
        ('${IDS.staffA}', '${IDS.tenantA}', 'staff-a-e2e@orca.test', '${pwHash}', 'Staff A', 'ACTIVE', now(), now()),
        ('${IDS.ownerB}', '${IDS.tenantB}', 'owner-b-e2e@orca.test', '${pwHash}', 'Owner B', 'ACTIVE', now(), now())
      ON CONFLICT (id) DO NOTHING`,
        `INSERT INTO user_roles (user_id, role_id, tenant_id, updated_at)
        SELECT u.id, r.id, u.tenant_id, now()
        FROM (VALUES
          ('${IDS.ownerA}'::uuid, '${IDS.tenantA}'::uuid, 'SELLER_OWNER'),
          ('${IDS.staffA}'::uuid, '${IDS.tenantA}'::uuid, 'SELLER_STAFF'),
          ('${IDS.ownerB}'::uuid, '${IDS.tenantB}'::uuid, 'SELLER_OWNER')
        ) AS u(id, tenant_id, code)
        JOIN roles r ON r.code = u.code
      ON CONFLICT DO NOTHING`,
        `INSERT INTO platform_users (id, email, password_hash, full_name, status, updated_at) VALUES
        ('${IDS.opsUser}', 'ops-e2e@orca.test', '${pwHash}', 'Ops E2E', 'ACTIVE', now())
      ON CONFLICT (id) DO NOTHING`,
        `INSERT INTO platform_user_roles (id, platform_user_id, role_id, updated_at)
        SELECT gen_random_uuid(), '${IDS.opsUser}'::uuid, r.id, now()
        FROM roles r WHERE r.code = 'OPS_DISPATCHER'
      ON CONFLICT DO NOTHING`,
        `INSERT INTO warehouses (id, code, name, address, ownership_scope, region, province_code, ward_code, latitude, longitude, daily_capacity, operating_start_minute, operating_end_minute, cutoff_minute, status, version, updated_at) VALUES
        ('${IDS.whSelectedStocked}', 'E2E-HCM-1', 'Kho Thủ Đức E2E', 'Synthetic HCM address', 'PLATFORM', 'SOUTH', '79', '79001', 10.8, 106.7, 100, 0, 1440, 1439, 'ACTIVE', 1, now()),
        ('${IDS.whOutsideStocked}', 'E2E-DN-2', 'Kho Ngoài Hợp Đồng E2E', 'Synthetic HN outside', 'PLATFORM', 'CENTRAL', '01', '01001', 21.0, 105.8, 100, 0, 1440, 1439, 'ACTIVE', 1, now()),
        ('${IDS.whSelectedZeroStock}', 'E2E-HN-3', 'Kho Tồn 0 E2E', 'Synthetic HN zero', 'PLATFORM', 'NORTH', '01', '01001', 21.0, 105.8, 100, 0, 1440, 1439, 'ACTIVE', 1, now())
      ON CONFLICT (id) DO NOTHING`,
        `INSERT INTO subscription_plans (id, code, name, order_quota, api_call_quota, updated_at) VALUES
        ('${IDS.planStd}', 'STANDARD', 'Standard E2E', 1500, 0, now())
      ON CONFLICT DO NOTHING`,
        `INSERT INTO service_plan_versions (id, plan_id, version_no, monthly_fee_vnd, sales_order_allowance, storage_allowance_m3, warehouse_allowance, included_services, effective_from, published_by_platform_user_id, updated_at) VALUES
        ('${IDS.planVer}', '${IDS.planStd}', 1, 0, 1500, 30, 3, '[]'::jsonb, '${businessToday}T00:00:00Z'::timestamptz, '${IDS.opsUser}', now())
      ON CONFLICT DO NOTHING`,
        `INSERT INTO service_tariff_versions (id, code, version_no, effective_from, status, published_by_platform_user_id, updated_at) VALUES
        ('${IDS.svcTariff}', 'E2E-SVC-T1', 1, '${businessToday}T00:00:00Z'::timestamptz, 'PUBLISHED', '${IDS.opsUser}', now())
      ON CONFLICT DO NOTHING`,
        `INSERT INTO seller_freight_tariff_versions (id, code, version_no, effective_from, status, reference_basis, updated_at) VALUES
        ('${IDS.frtTariff}', 'E2E-CARRIER-API', 1, '${businessToday}T00:00:00Z'::timestamptz, 'PUBLISHED', '{"mode":"CARRIER_API"}'::jsonb, now())
      ON CONFLICT DO NOTHING`,
        `INSERT INTO seller_contracts (id, tenant_id, contract_kind, agreement_version_ref, plan_version_id, service_tariff_version_id, freight_tariff_version_id, status, effective_from, deposit_required_vnd, credit_limit_vnd, claim_cap_vnd, accepted_by_user_id, accepted_at, signed_evidence_key, asn_warehouse_selection, version, updated_at) VALUES
        ('${IDS.contractA}', '${IDS.tenantA}', 'STANDARD', 'E2E-STD-V1', '${IDS.planVer}', '${IDS.svcTariff}', '${IDS.frtTariff}', 'ACCEPTED', '${businessToday}'::date, 0, 5000000, 1000000, '${IDS.ownerA}', now(), 'e2e-contract.pdf',
         '{"version":1,"warehouseIds":["${IDS.whSelectedStocked}","${IDS.whSelectedZeroStock}"]}'::jsonb, 1, now())
      ON CONFLICT DO NOTHING`,
        `UPDATE tenants SET current_contract_id = '${IDS.contractA}', service_status = 'ACTIVE' WHERE id = '${IDS.tenantA}'`,
        `INSERT INTO carrier_accounts (id, warehouse_id, carrier_id, environment, auth_type, status, encrypted_credentials, masked_preview, pickup_mapping, key_version, updated_at) VALUES
        ('${IDS.accGhnHcm}', '${IDS.whSelectedStocked}', '${ghnId}', 'SANDBOX', 'API_TOKEN', 'CONNECTED', '{}', 'e2e-ghn', '{}', 'E2E', now()),
        ('${IDS.accGhtkHn}', '${IDS.whSelectedZeroStock}', '${ghtkId}', 'SANDBOX', 'API_TOKEN', 'CONNECTED', '{}', 'e2e-ghtk', '{}', 'E2E', now())
      ON CONFLICT DO NOTHING`,
        `INSERT INTO products (id, tenant_id, sku, name, weight_g, length_cm, width_cm, height_cm, declared_value, is_active, updated_at) VALUES
        ('${IDS.productA}', '${IDS.tenantA}', 'E2E-SKU-1', 'SP E2E 1', 500, 20, 15, 10, 200000, true, now())
      ON CONFLICT DO NOTHING`,
        `INSERT INTO orders (id, tenant_id, external_order_code, source_channel, delivery_tier, recipient_name, recipient_phone, recipient_address, to_province_code, to_ward_code, declared_value, cod_amount, total_amount, customer_shipping_fee, shipping_fee_payer, status, version, updated_at) VALUES
        ('${IDS.orderRecorded}', '${IDS.tenantA}', 'E2E-REC-01', 'manual', 'ECONOMY', 'Khách A', '0900000001', 'Addr', '01', '01001', 200000, 200000, 200000, 0, 'SENDER', 'DISPATCHED', 2, now()),
        ('${IDS.orderSplit}', '${IDS.tenantA}', 'E2E-SPLIT-01', 'manual', 'ECONOMY', 'Khách B', '0900000002', 'Addr', '01', '01001', 300000, 300000, 300000, 0, 'SENDER', 'PARTIALLY_DELIVERED', 3, now()),
        ('${IDS.orderUnallocated}', '${IDS.tenantA}', 'E2E-UNALLOC-01', 'manual', 'BALANCED', 'Khách C', '0900000003', 'Addr', '01', '01001', 200000, 200000, 200000, 0, 'SENDER', 'RECEIVED', 1, now()),
        ('${IDS.orderForeignB}', '${IDS.tenantB}', 'E2E-FOREIGN-01', 'manual', 'ECONOMY', 'Khách F', '0900000004', 'Addr', '01', '01001', 100000, 100000, 100000, 0, 'SENDER', 'RECEIVED', 1, now())
      ON CONFLICT DO NOTHING`,
        `INSERT INTO order_items (id, tenant_id, order_id, product_id, qty, unit_price, updated_at) VALUES
        ('00009941-0000-4000-8000-000000000001', '${IDS.tenantA}', '${IDS.orderRecorded}', '${IDS.productA}', 1, 200000, now()),
        ('00009941-0000-4000-8000-000000000002', '${IDS.tenantA}', '${IDS.orderSplit}', '${IDS.productA}', 2, 150000, now()),
        ('00009941-0000-4000-8000-000000000003', '${IDS.tenantA}', '${IDS.orderUnallocated}', '${IDS.productA}', 1, 200000, now())
      ON CONFLICT DO NOTHING`,
        `INSERT INTO fulfillment_orders (id, tenant_id, parent_order_id, warehouse_id, sequence_no, cod_amount, chargeable_weight_g, status, version, updated_at) VALUES
        ('${IDS.foRecorded}', '${IDS.tenantA}', '${IDS.orderRecorded}', '${IDS.whSelectedStocked}', 1, 200000, 500, 'PACKED', 1, now()),
        ('${IDS.foSplit1}', '${IDS.tenantA}', '${IDS.orderSplit}', '${IDS.whSelectedStocked}', 1, 150000, 500, 'PACKED', 1, now()),
        ('${IDS.foSplit2}', '${IDS.tenantA}', '${IDS.orderSplit}', '${IDS.whSelectedStocked}', 2, 150000, 500, 'PACKED', 1, now())
      ON CONFLICT DO NOTHING`,
        `INSERT INTO fulfillment_order_items (id, tenant_id, fulfillment_order_id, product_id, qty, parent_order_item_id, warehouse_id, updated_at) VALUES
        ('00009951-0000-4000-8000-000000000001', '${IDS.tenantA}', '${IDS.foRecorded}', '${IDS.productA}', 1, '00009941-0000-4000-8000-000000000001', '${IDS.whSelectedStocked}', now()),
        ('00009951-0000-4000-8000-000000000002', '${IDS.tenantA}', '${IDS.foSplit1}', '${IDS.productA}', 1, '00009941-0000-4000-8000-000000000002', '${IDS.whSelectedStocked}', now()),
        ('00009951-0000-4000-8000-000000000003', '${IDS.tenantA}', '${IDS.foSplit2}', '${IDS.productA}', 1, '00009941-0000-4000-8000-000000000002', '${IDS.whSelectedStocked}', now())
      ON CONFLICT DO NOTHING`,
        `INSERT INTO packing_records (id, tenant_id, fulfillment_order_id, content_verified_at, actual_weight_g, actual_length_cm, actual_width_cm, actual_height_cm, packed_by_platform_user_id, packed_at, warehouse_id, updated_at) VALUES
        ('${IDS.packRecorded}', '${IDS.tenantA}', '${IDS.foRecorded}', now(), 500, 20, 15, 10, '${IDS.opsUser}', now(), '${IDS.whSelectedStocked}', now()),
        ('${IDS.packSplit1}', '${IDS.tenantA}', '${IDS.foSplit1}', now(), 500, 20, 15, 10, '${IDS.opsUser}', now(), '${IDS.whSelectedStocked}', now()),
        ('${IDS.packSplit2}', '${IDS.tenantA}', '${IDS.foSplit2}', now(), 500, 20, 15, 10, '${IDS.opsUser}', now(), '${IDS.whSelectedStocked}', now())
      ON CONFLICT DO NOTHING`,
        `INSERT INTO shipments (id, tenant_id, fulfillment_order_id, warehouse_id, packing_record_id, carrier_id, service_id, carrier_account_id, chargeable_weight_g, shipping_fee, status, tracking_number, booking_ref, booking_state, active, cod_amount_vnd, rating_snapshot, dispatch_snapshot, purchase_expected_fee_vnd, seller_freight_snapshot_vnd, updated_at) VALUES
        ('00009970-0000-4000-8000-000000000001', '${IDS.tenantA}', '${IDS.foRecorded}', '${IDS.whSelectedStocked}', '${IDS.packRecorded}', '${ghnId}', '${ghnService.id}', '${IDS.accGhnHcm}', 500, 35000, 'DELIVERED', 'TRK-REC-01', 'ref-rec-01', 'CONFIRMED', true, 200000, '{"v":2}', '{"version":2,"sellerFeeVnd":"35000"}', 35000, 35000, now()),
        ('00009970-0000-4000-8000-000000000002', '${IDS.tenantA}', '${IDS.foSplit1}', '${IDS.whSelectedStocked}', '${IDS.packSplit1}', '${ghnId}', '${ghnService.id}', '${IDS.accGhnHcm}', 500, 20000, 'DELIVERED', 'TRK-SPL-01', 'ref-spl-01', 'CONFIRMED', true, 150000, '{"v":2}', '{"version":2,"sellerFeeVnd":"20000"}', 20000, 20000, now())
      ON CONFLICT DO NOTHING`,
        `INSERT INTO billable_events (id, tenant_id, fee_type, ref_type, ref_id, component_key, event_at, tariff_version_ref, quantity, unit, unit_price_vnd, amount_vnd, calculation_snapshot, freight_tariff_version_id) VALUES
        ('00009980-0000-4000-8000-000000000001', '${IDS.tenantA}', 'FREIGHT', 'PACKING_RECORD', '${IDS.packRecorded}', 'outbound-freight', '2026-11-28T01:00:00Z', '${IDS.frtTariff}', 1, 'PARCEL', 35000, 35000, '{}', '${IDS.frtTariff}'),
        ('00009980-0000-4000-8000-000000000002', '${IDS.tenantA}', 'FREIGHT', 'PACKING_RECORD', '${IDS.packSplit1}', 'outbound-freight', '2026-11-28T01:05:00Z', '${IDS.frtTariff}', 1, 'PARCEL', 20000, 20000, '{}', '${IDS.frtTariff}')
      ON CONFLICT DO NOTHING`,
      ];
      for (const stmt of seedStatements) {
        await prisma.$executeRawUnsafe(stmt);
      }

      const login = async (email: string) => {
        const res = await axios.post<{ data: { accessToken: string } }>(
          '/api/v1/auth/login',
          { email, password: 'OrcaE2ePass#1', rememberSession: false },
        );
        return res.data.data.accessToken;
      };

      ownerAToken = await login('owner-a-e2e@orca.test');
      staffAToken = await login('staff-a-e2e@orca.test');
      opsToken = await login('ops-e2e@orca.test');
    });

    afterAll(async () => {
      await prisma?.$disconnect();
    });

    it('publishes all 4 seller freight endpoints and bearer security in /docs-json', async () => {
      const res = await axios.get<{ paths: Record<string, unknown> }>(
        '/docs-json',
      );
      expect(res.status).toBe(200);
      expect(
        res.data.paths['/api/v1/seller/freight-estimates/origins'],
      ).toBeDefined();
      expect(res.data.paths['/api/v1/seller/freight-estimates']).toBeDefined();
      expect(
        res.data.paths['/api/v1/seller/freight-estimates/order-status'],
      ).toBeDefined();
      expect(
        res.data.paths['/api/v1/seller/freight-estimates/order-lookup'],
      ).toBeDefined();
    });

    it('A1/A2/A6: enforces D1/D2 live DB origin scope, quotes zero-stock warehouse with 0 mutations, and denies staff/platform/outside warehouse', async () => {
      const originsRes = await axios.get<{
        data: { items: Array<{ id: string }> };
      }>('/api/v1/seller/freight-estimates/origins', {
        headers: { Authorization: `Bearer ${ownerAToken}` },
      });
      expect(originsRes.status).toBe(200);
      expect(originsRes.data.data.items.map((o) => o.id).sort()).toEqual(
        [IDS.whSelectedStocked, IDS.whSelectedZeroStock].sort(),
      );

      const expectForbidden = async (token: string) => {
        try {
          await axios.get('/api/v1/seller/freight-estimates/origins', {
            headers: { Authorization: `Bearer ${token}` },
          });
          throw new Error('Expected 403');
        } catch (err) {
          expect((err as AxiosError).response?.status).toBe(403);
        }
      };
      await expectForbidden(staffAToken);
      await expectForbidden(opsToken);

      try {
        await axios.post(
          '/api/v1/seller/freight-estimates',
          {
            originWarehouseId: IDS.whOutsideStocked,
            toProvinceCode: '01',
            toWardCode: '01001',
            parcel: {
              weightG: 500,
              lengthCm: 20,
              widthCm: 15,
              heightCm: 10,
              itemCount: 1,
            },
            declaredValueVnd: '200000',
            codVnd: '200000',
          },
          { headers: { Authorization: `Bearer ${ownerAToken}` } },
        );
        throw new Error('Expected 404');
      } catch (err) {
        expect((err as AxiosError).response?.status).toBe(404);
      }

      const countsBefore = await prisma.$queryRawUnsafe<
        Array<{ o: number; fo: number; s: number; be: number; oe: number }>
      >(`SELECT
      (SELECT count(*)::int FROM orders) AS o,
      (SELECT count(*)::int FROM fulfillment_orders) AS fo,
      (SELECT count(*)::int FROM shipments) AS s,
      (SELECT count(*)::int FROM billable_events) AS be,
      (SELECT count(*)::int FROM outbox_events) AS oe`);

      const estRes = await axios.post<{
        data: { basis: string; tiers: Array<{ tier: string; status: string }> };
      }>(
        '/api/v1/seller/freight-estimates',
        {
          originWarehouseId: IDS.whSelectedZeroStock,
          toProvinceCode: '01',
          toWardCode: '01001',
          parcel: {
            weightG: 500,
            lengthCm: 20,
            widthCm: 15,
            heightCm: 10,
            itemCount: 1,
          },
          declaredValueVnd: '200000',
          codVnd: '200000',
        },
        { headers: { Authorization: `Bearer ${ownerAToken}` } },
      );
      expect(estRes.status).toBe(200);
      expect(estRes.data.data.basis).toBe('ONE_PARCEL_ASSUMPTION');
      expect(estRes.data.data.tiers.map((t) => t.tier)).toEqual([
        'ECONOMY',
        'BALANCED',
        'EXPRESS',
      ]);

      const countsAfter = await prisma.$queryRawUnsafe<
        Array<{ o: number; fo: number; s: number; be: number; oe: number }>
      >(`SELECT
      (SELECT count(*)::int FROM orders) AS o,
      (SELECT count(*)::int FROM fulfillment_orders) AS fo,
      (SELECT count(*)::int FROM shipments) AS s,
      (SELECT count(*)::int FROM billable_events) AS be,
      (SELECT count(*)::int FROM outbox_events) AS oe`);
      expect(countsAfter).toEqual(countsBefore);
    });

    it('A8/A9/A10: recorded outbound freight makes 0 mock3pl calls even when mock3pl fails, and 1/2 split quotes only parcel 2 without summing', async () => {
      await setMock3plMode('fail');
      const beforeStats = await mock3plStats();

      const recLookup = await axios.post<{
        data: {
          items: Array<{
            orderId: string;
            state: string;
            recorded: { count: number; subtotalVnd: string | null };
            estimated: { count: number; subtotalVnd: string | null };
          }>;
        };
      }>(
        '/api/v1/seller/freight-estimates/order-lookup',
        {
          items: [
            { orderId: IDS.orderRecorded },
            { orderId: IDS.orderForeignB },
          ],
        },
        { headers: { Authorization: `Bearer ${ownerAToken}` } },
      );
      expect(recLookup.status).toBe(200);
      expect(recLookup.data.data.items[0]).toMatchObject({
        orderId: IDS.orderRecorded,
        state: 'VISIBLE',
        recorded: { count: 1, subtotalVnd: '35000' },
        estimated: { count: 0, subtotalVnd: null },
      });
      expect(recLookup.data.data.items[1]).toEqual({
        orderId: IDS.orderForeignB,
        state: 'NOT_FOUND',
      });
      expect((await mock3plStats()).quoteCalls).toBe(beforeStats.quoteCalls);

      await setMock3plMode('ok');
      const splitLookup = await axios.post<{
        data: {
          items: Array<{
            parcelCount: number;
            recorded: { count: number; subtotalVnd: string | null };
            estimated: { count: number; subtotalVnd: string | null };
          }>;
        };
      }>(
        '/api/v1/seller/freight-estimates/order-lookup',
        { items: [{ orderId: IDS.orderSplit }] },
        { headers: { Authorization: `Bearer ${ownerAToken}` } },
      );
      expect(splitLookup.status).toBe(200);
      expect(splitLookup.data.data.items[0]).toMatchObject({
        parcelCount: 2,
        recorded: { count: 1, subtotalVnd: '20000' },
        estimated: { count: 1 },
      });
      expect(
        splitLookup.data.data.items[0]?.estimated.subtotalVnd,
      ).toBeTruthy();

      // Finding #4 live DB E2E: unallocated 8-item order with customer_shipping_fee = 32000 quotes cleanly
      await prisma.$executeRawUnsafe(
        `UPDATE orders SET cod_amount = 200000, customer_shipping_fee = 32000, shipping_fee_payer = 'RECIPIENT', collection_mode = NULL, total_amount = 232000 WHERE id = '${IDS.orderUnallocated}'`,
      );
      await prisma.$executeRawUnsafe(
        `UPDATE order_items SET qty = 8 WHERE order_id = '${IDS.orderUnallocated}'`,
      );
      const unallocLookup = await axios.post<{
        data: {
          items: Array<{
            orderId: string;
            estimated: { count: number; subtotalVnd: string | null };
            parcels: Array<{ freight: { state: string } }>;
          }>;
        };
      }>(
        '/api/v1/seller/freight-estimates/order-lookup',
        {
          items: [
            {
              orderId: IDS.orderUnallocated,
              assumptions: [
                {
                  fulfillmentOrderId: null,
                  originWarehouseId: IDS.whSelectedStocked,
                  parcel: {
                    weightG: 500,
                    lengthCm: 20,
                    widthCm: 15,
                    heightCm: 10,
                    itemCount: 1,
                  },
                },
              ],
            },
          ],
        },
        { headers: { Authorization: `Bearer ${ownerAToken}` } },
      );
      expect(unallocLookup.status).toBe(200);
      expect(unallocLookup.data.data.items[0]?.parcels[0]?.freight.state).toBe(
        'ESTIMATED',
      );
      expect(unallocLookup.data.data.items[0]?.estimated.count).toBe(1);

      // Rate limit (A7): trigger 429 + Retry-After before tenant suspension, ensuring 0 mock3pl calls on blocked request
      let rateLimited = false;
      let callsBeforeLimit = (await mock3plStats()).quoteCalls;
      for (let attempt = 0; attempt < 15; attempt++) {
        try {
          callsBeforeLimit = (await mock3plStats()).quoteCalls;
          await axios.post(
            '/api/v1/seller/freight-estimates',
            {
              originWarehouseId: IDS.whSelectedStocked,
              toProvinceCode: '01',
              toWardCode: '01001',
              parcel: {
                weightG: 500,
                lengthCm: 20,
                widthCm: 15,
                heightCm: 10,
                itemCount: 1,
              },
              declaredValueVnd: '200000',
              codVnd: '200000',
            },
            { headers: { Authorization: `Bearer ${ownerAToken}` } },
          );
        } catch (err) {
          const axiosErr = err as AxiosError;
          if (axiosErr.response?.status === 429) {
            rateLimited = true;
            const retryAfter = Number(axiosErr.response.headers['retry-after']);
            expect(Number.isFinite(retryAfter) && retryAfter >= 1).toBe(true);
            expect((await mock3plStats()).quoteCalls).toBe(callsBeforeLimit);
            break;
          }
          throw err;
        }
      }
      expect(rateLimited).toBe(true);

      // Suspended Owner cannot quote anymore (403), yet historical recorded status stays 200!
      await prisma.$executeRawUnsafe(
        `UPDATE tenants SET service_status = 'SUSPENDED' WHERE id = '${IDS.tenantA}'`,
      );
      try {
        await axios.get('/api/v1/seller/freight-estimates/origins', {
          headers: { Authorization: `Bearer ${ownerAToken}` },
        });
        throw new Error('Expected 403 when suspended');
      } catch (err) {
        expect((err as AxiosError).response?.status).toBe(403);
      }

      const suspStatus = await axios.post<{
        data: {
          items: Array<{
            recorded: { subtotalVnd: string | null };
            parcels: Array<{
              trackingNumber?: string | null;
              carrierCode?: string | null;
            }>;
          }>;
        };
      }>(
        '/api/v1/seller/freight-estimates/order-status',
        { orderIds: [IDS.orderRecorded, IDS.orderUnallocated] },
        { headers: { Authorization: `Bearer ${ownerAToken}` } },
      );
      expect(suspStatus.status).toBe(200);
      expect(suspStatus.data.data.items[0]?.recorded.subtotalVnd).toBe('35000');
      expect(suspStatus.data.data.items[0]?.parcels[0]?.trackingNumber).toBe(
        'TRK-REC-01',
      );
      expect(suspStatus.data.data.items[0]?.parcels[0]?.carrierCode).toBe(
        'GHN',
      );
      expect(
        suspStatus.data.data.items[1]?.parcels[0]?.trackingNumber,
      ).toBeUndefined();
    });

    P4_TEST(
      'P4 imports three policies and sends exact split COD to mock3pl',
      async () => {
        await prisma.tenant.update({
          where: { id: IDS.tenantA },
          data: { serviceStatus: 'ACTIVE' },
        });
        const scenario = process.env['DISPATCH_MOCK3PL_SCENARIO'];
        const mockToken = process.env['DISPATCH_MOCK3PL_TOKEN'];
        if (!P4_MOCK || !scenario || !mockToken)
          throw new Error('P4 mock3pl fixture is required.');
        const mock = axios.create({
          baseURL: `${P4_MOCK}/v1`,
          headers: { 'x-mock-token': mockToken },
          params: { scenarioId: scenario },
        });
        const splitProfile = {
          shippingFeeVnd: '12000',
          intraRegionFeeVnd: '12000',
          interRegionFeeVnd: '12000',
          includedWeightG: 700,
          weightStepG: 500,
          additionalWeightFeeVnd: '8000',
        };
        await mock.put('/carriers/GHN/profile', splitProfile);
        const warehouseIds = [IDS.whSelectedStocked, IDS.whSelectedZeroStock];
        const syntheticToken = 'p4-fixture-token';
        const key = process.env['CREDENTIAL_ENCRYPTION_KEY'];
        if (!key) throw new Error('P4 synthetic credential key is required.');
        const iv = randomBytes(12);
        const cipher = createCipheriv(
          'aes-256-gcm',
          Buffer.from(key, 'hex'),
          iv,
        );
        const encryptedCredentials = {
          iv: iv.toString('base64'),
          ciphertext: Buffer.concat([
            cipher.update(
              JSON.stringify({ apiToken: syntheticToken, shopId: '1234' }),
            ),
            cipher.final(),
          ]).toString('base64'),
          tag: cipher.getAuthTag().toString('base64'),
        };
        const pickupMapping = { shop_id: '1234' };
        await prisma.warehouse.updateMany({
          where: { id: { in: warehouseIds } },
          data: {
            contactName: 'P4 Warehouse',
            contactPhone: '0900000000',
          },
        });
        await prisma.carrierAccount.updateMany({
          where: {
            warehouseId: IDS.whSelectedZeroStock,
            carrierId: ghtkId,
          },
          data: { status: 'REVOKED' },
        });
        await prisma.carrierAccount.update({
          where: { id: IDS.accGhnHcm },
          data: { encryptedCredentials, pickupMapping },
        });
        await prisma.carrierAccount.create({
          data: {
            warehouseId: IDS.whSelectedZeroStock,
            carrierId: ghnId,
            environment: 'SANDBOX',
            authType: 'API_TOKEN',
            status: 'CONNECTED',
            encryptedCredentials,
            maskedPreview: 'p4-fixture',
            pickupMapping,
            keyVersion: 'E2E',
          },
        });
        const workerId = randomUUID();
        const role = await prisma.role.upsert({
          where: { code: 'WAREHOUSE_STAFF' },
          update: {},
          create: { code: 'WAREHOUSE_STAFF', name: 'Warehouse Staff' },
        });
        await prisma.platformUser.create({
          data: {
            id: workerId,
            email: 'packing-p4-e2e@orca.test',
            passwordHash: await argon2Hash('OrcaE2ePass#1'),
            fullName: 'Packing P4',
            status: 'ACTIVE',
          },
        });
        await prisma.platformUserRole.create({
          data: { platformUserId: workerId, roleId: role.id },
        });
        const lines = [
          {
            warehouseId: IDS.whSelectedStocked,
            sku: 'P4-SKU-120',
            price: 120000,
            weight: 1000,
          },
          {
            warehouseId: IDS.whSelectedZeroStock,
            sku: 'P4-SKU-80',
            price: 80000,
            weight: 500,
          },
        ];
        for (const line of lines) {
          await prisma.platformUserWarehouse.create({
            data: { platformUserId: workerId, warehouseId: line.warehouseId },
          });
          const product = await prisma.product.create({
            data: {
              tenantId: IDS.tenantA,
              sku: line.sku,
              name: line.sku,
              declaredValue: line.price,
              weightG: 100,
              lengthCm: 10,
              widthCm: 10,
              heightCm: 10,
            },
          });
          const zone = await prisma.warehouseZone.create({
            data: {
              warehouseId: line.warehouseId,
              code: 'P4-AREA',
              zoneType: 'STORAGE',
              isActive: true,
            },
          });
          const bin = await prisma.binLocation.create({
            data: {
              warehouseId: line.warehouseId,
              zoneId: zone.id,
              code: 'P4-BIN',
              barcode: randomUUID(),
              maxWeightG: 100000n,
              maxVolumeM3: '10',
              isActive: true,
            },
          });
          const lot = await prisma.productLot.create({
            data: {
              tenantId: IDS.tenantA,
              productId: product.id,
              lotCode: 'P4-LOT',
              firstReceivedAt: new Date(),
              status: 'SELLABLE',
            },
          });
          await prisma.inventoryStock.create({
            data: {
              tenantId: IDS.tenantA,
              warehouseId: line.warehouseId,
              productId: product.id,
              binId: bin.id,
              lotId: lot.id,
              onHandQty: 10,
              stockState: 'SELLABLE',
              unitWeightG: 100,
              unitVolumeM3: '0.001',
            },
          });
        }
        const packingLogin = await axios.post<{
          data: { accessToken: string };
        }>('/api/v1/auth/login', {
          email: 'packing-p4-e2e@orca.test',
          password: 'OrcaE2ePass#1',
          rememberSession: false,
        });
        const headers = { Authorization: `Bearer ${ownerAToken}` };
        const template = await axios.get<{ data: { contentBase64: string } }>(
          '/api/v1/orders/import-template?detailed=true',
          { headers },
        );
        const workbook = new Workbook();
        await workbook.xlsx.read(
          Readable.from([
            Buffer.from(template.data.data.contentBase64, 'base64'),
          ]),
        );
        const sheet = workbook.worksheets.find(
          (worksheet) => worksheet.getCell('J1').value === 'Giảm giá đơn (VND)',
        );
        if (!sheet)
          throw new Error('P4 detailed template worksheet is missing.');
        const modes = [
          {
            code: 'P4-SHOP',
            label: 'Shop bao ship',
            mode: 'SHOP_PAYS',
            fee: null,
            total: '200000',
          },
          {
            code: 'P4-FIXED',
            label: 'Khách trả mức shop đã báo',
            mode: 'CUSTOMER_FIXED',
            fee: 20000,
            total: '220000',
          },
          {
            code: 'P4-AUTO',
            label: 'Khách trả theo báo giá DVVC',
            mode: 'CUSTOMER_CARRIER_QUOTE',
            fee: null,
            total: null,
          },
        ];
        for (const [index, mode] of modes.entries()) {
          const row = 2 + index * 2;
          const [first, second] = lines;
          if (!first || !second)
            throw new Error('Both fixture SKUs are required.');
          sheet.getRow(row).values = [
            mode.code,
            'Khách P4',
            '0900000099',
            'Địa chỉ P4',
            'Thành phố Hà Nội',
            'Phường Phúc Xá',
            first.sku,
            1,
            first.price,
            0,
            0,
            mode.fee,
            mode.label,
          ];
          sheet.getRow(row + 1).values = [
            mode.code,
            null,
            null,
            null,
            null,
            null,
            second.sku,
            1,
            second.price,
          ];
        }
        const workbookBytes = new Uint8Array(await workbook.xlsx.writeBuffer());
        function upload(bytes = workbookBytes) {
          const form = new FormData();
          form.set('file', new Blob([bytes]), 'p4-orders.xlsx');
          return form;
        }
        type ImportItem = {
          status: string;
          orderId?: string;
          existing?: boolean;
          externalOrderCode: string;
        };
        const counters = async () =>
          (await mock.get<Record<string, string>>('/counters')).data;
        const before = await counters();
        const preview = await axios.post(
          '/api/v1/orders/import-preview',
          upload(),
          { headers },
        );
        expect(preview.data.data).toMatchObject({
          ready: 3,
          rejected: 0,
          items: modes.map((mode) => ({
            externalOrderCode: mode.code,
            excelShipPolicy: { mode: mode.mode },
            goodsDueVnd: '200000',
            finalOrderCodVnd: mode.total,
          })),
        });
        expect(await counters()).toEqual(before);
        const imported = await axios.post<{ data: { items: ImportItem[] } }>(
          '/api/v1/orders/import',
          upload(),
          { headers },
        );
        const auto = imported.data.data.items.find(
          (row) => row.externalOrderCode === 'P4-AUTO',
        )?.orderId;
        if (!auto) throw new Error('AUTO row was not imported.');
        const repeated = await axios.post<{ data: { items: ImportItem[] } }>(
          '/api/v1/orders/import',
          upload(),
          { headers },
        );
        expect(repeated.data.data.items).toEqual(
          imported.data.data.items.map((row) =>
            expect.objectContaining({ orderId: row.orderId, existing: true }),
          ),
        );
        const detail = async (orderId = auto, token = ownerAToken) =>
          (
            await axios.get(`/api/v1/orders/${orderId}`, {
              headers: { Authorization: `Bearer ${token}` },
            })
          ).data.data;
        expect((await detail()).autoCod).toMatchObject({
          state: 'PENDING',
          goodsDueVnd: '200000',
          finalOrderCodVnd: null,
        });
        expect(await detail(auto, staffAToken)).not.toHaveProperty('autoCod');

        async function until<T>(
          read: () => Promise<T>,
          ready: (value: T) => boolean,
          name: string,
        ) {
          const end = Date.now() + 45_000;
          do {
            const value = await read();
            if (ready(value)) return value;
            await delay(500);
          } while (Date.now() < end);
          throw new Error(`Timed out waiting for ${name}`);
        }
        async function approve(orderId: string, shipmentId: string) {
          const order = await detail(orderId);
          await axios.post(
            `/api/v1/orders/${orderId}/confirm-hold`,
            {
              expectedVersion: order.version,
              shipmentId,
            },
            { headers },
          );
        }
        async function pack(
          parcel: {
            id: string;
            warehouseId: string;
            version: number;
            items: { id: string; qty: number }[];
          },
          actualWeightG: number,
        ) {
          // Start the real packing endpoint from a fixture with a completed warehouse pick.
          for (const item of parcel.items)
            await prisma.fulfillmentItemLot.updateMany({
              where: { fulfillmentItemId: item.id },
              data: { pickedQty: item.qty },
            });
          await prisma.fulfillmentOrder.update({
            where: { id: parcel.id },
            data: { status: 'PICKED' },
          });
          await axios.post(
            `/api/v1/warehouse/fulfillment/parcels/${parcel.id}/pack`,
            {
              operationId: randomUUID(),
              expectedVersion: parcel.version,
              actualWeightG,
              actualLengthCm: '10',
              actualWidthCm: '10',
              actualHeightCm: '10',
              contents: parcel.items.map((item) => ({
                itemId: item.id,
                qty: item.qty,
              })),
              materials: [],
            },
            {
              params: { warehouseId: parcel.warehouseId },
              headers: {
                Authorization: `Bearer ${packingLogin.data.data.accessToken}`,
              },
            },
          );
        }
        for (const mode of modes) {
          const id = imported.data.data.items.find(
            (row) => row.externalOrderCode === mode.code,
          )?.orderId;
          if (!id) throw new Error(`Missing imported mode ${mode.code}`);
          const allocated = await until(
            () =>
              prisma.fulfillmentOrder.findMany({
                where: { parentOrderId: id },
                orderBy: { sequenceNo: 'asc' },
              }),
            (rows) => rows.length === 2,
            `${mode.code} allocation`,
          );
          const goodsShares = allocated.map<number>((row) =>
            row.warehouseId === IDS.whSelectedStocked ? 120000 : 80000,
          );
          if (mode.mode === 'CUSTOMER_FIXED')
            goodsShares[0] = (goodsShares[0] ?? 0) + 20000;
          expect(allocated.map((row) => row.codAmount.toNumber())).toEqual(
            goodsShares,
          );
        }
        const parcels = await prisma.fulfillmentOrder.findMany({
          where: { parentOrderId: auto },
          include: { items: true },
        });
        for (const parcel of [...parcels].sort(
          (a, b) => b.sequenceNo - a.sequenceNo,
        )) {
          const line = lines.find(
            (item) => item.warehouseId === parcel.warehouseId,
          );
          if (!line)
            throw new Error(`Missing fixture for ${parcel.warehouseId}`);
          const withTimeout = parcel.sequenceNo === 1;
          const expectedCod = line.price === 120000 ? '145000' : '97000';
          if (withTimeout)
            await axios.put(
              '/api/v1/orders/policy',
              {
                expectedVersion: 1,
                holdRiskyCod: true,
                holdCodMinAmount: expectedCod,
              },
              { headers },
            );
          await pack(parcel, line.weight);
          if (withTimeout) {
            const held = await until(
              () =>
                prisma.shipment.findFirst({
                  where: {
                    fulfillmentOrderId: parcel.id,
                    autoCodHeldAt: { not: null },
                  },
                }),
              (shipment) => shipment !== null,
              'seller approval for the exact parcel quote',
            );
            expect(held?.codAmountVnd?.toFixed(0)).toBe(expectedCod);
            expect(Number((await counters())['GHN:create'] ?? 0)).toBe(
              Number(before['GHN:create'] ?? 0) + 1,
            );
            // Inject the carrier fault once pricing is durable, so it affects the booking step.
            await mock.put('/carriers/GHN/profile', {
              ...splitProfile,
              timeoutRate: 1,
              timeoutStage: 'AFTER_COMMIT',
              timeoutMs: 10,
            });
            if (!held)
              throw new Error(
                'The shipment should be held for seller confirmation.',
              );
            await approve(auto, held.id);
          }
          const unknown = withTimeout
            ? await until(
                () =>
                  prisma.shipment.findFirst({
                    where: {
                      fulfillmentOrderId: parcel.id,
                      bookingState: 'UNKNOWN',
                    },
                  }),
                (shipment) => shipment !== null,
                'durable booking after the simulator committed and timed out',
              )
            : null;
          if (unknown) {
            expect(unknown.codAmountVnd?.toFixed(0)).toBe(expectedCod);
            // Advance only the disposable recovery clock. The live worker performs lookup.
            await prisma.shipment.update({
              where: { id: unknown.id },
              data: { nextAttemptAt: new Date() },
            });
          }
          const booked = await until(
            () =>
              prisma.shipment.findFirst({
                where: {
                  fulfillmentOrderId: parcel.id,
                  bookingState: 'CONFIRMED',
                },
              }),
            (shipment) => shipment !== null,
            `mock3pl booking for ${line.sku}`,
          );
          if (!booked?.packingRecordId)
            throw new Error(
              'The confirmed booking must identify the packing record.',
            );
          if (unknown) expect(booked?.bookingRef).toBe(unknown.bookingRef);
          expect(booked?.codAmountVnd?.toFixed(0)).toBe(expectedCod);
          expect(booked?.purchaseExpectedFeeVnd?.toFixed(0)).toBe(
            line.price === 120000 ? '20000' : '12000',
          );
          expect(
            await prisma.billableEvent.count({
              where: {
                tenantId: IDS.tenantA,
                refId: booked.packingRecordId,
                componentKey: 'outbound-freight',
              },
            }),
          ).toBe(1);
          const observed = await mock.get('/shipments');
          expect(observed.data).toContainEqual(
            expect.objectContaining({
              packageRef: booked?.bookingRef,
              codVnd: expectedCod,
            }),
          );
          if (!withTimeout)
            expect((await detail()).autoCod).toMatchObject({
              state: 'PARTIAL',
              fixedCodSubtotalVnd: expectedCod,
              fixedParcelCount: 1,
            });
        }
        expect((await detail()).autoCod).toMatchObject({
          state: 'FINAL',
          finalOrderCodVnd: '242000',
          fixedParcelCount: 2,
        });
        expect(
          Number((await counters())['GHN:create'] ?? 0) -
            Number(before['GHN:create'] ?? 0),
        ).toBe(2);

        // A manually approved order only books after the Seller accepts changed measured freight.
        const policyUrl = '/api/v1/orders/policy/dispatch';
        const dispatchPolicy = async () =>
          (await axios.get(policyUrl, { headers })).data.data;
        await axios.put(
          policyUrl,
          {
            autoConfirm: false,
            expectedVersion: (await dispatchPolicy()).version,
          },
          { headers },
        );
        await mock.put('/carriers/GHN/profile', splitProfile);
        sheet.getRow(8).values = [
          'D11-PRICE-REVIEW',
          'Khách D11',
          '0900000099',
          'Địa chỉ D11',
          'Thành phố Hà Nội',
          'Phường Phúc Xá',
          'P4-SKU-80',
          1,
          80000,
          0,
          0,
          null,
          'Shop bao ship',
        ];
        const manual = await axios.post<{ data: { items: ImportItem[] } }>(
          '/api/v1/orders/import',
          upload(new Uint8Array(await workbook.xlsx.writeBuffer())),
          { headers },
        );
        const manualOrder = manual.data.data.items.find(
          (row) => row.externalOrderCode === 'D11-PRICE-REVIEW',
        )?.orderId;
        if (!manualOrder) throw new Error('D11 manual order was not imported.');
        const manualParcel = await until(
          () =>
            prisma.fulfillmentOrder.findFirst({
              where: { parentOrderId: manualOrder, status: 'STOCK_RESERVED' },
              include: { items: true },
            }),
          (parcel) => parcel !== null,
          'D11 manual parcel allocation',
        );
        if (!manualParcel)
          throw new Error('D11 manual order was not allocated.');
        const reviewBase = '/api/v1/seller/dispatch-review';
        const packedPath = `${reviewBase}/orders/${manualOrder}`;
        expect((await detail(manualOrder)).dispatchReviewState).toBe(
          'AWAITING_INITIAL',
        );
        const suggested = await axios.post(
          `${reviewBase}/suggestions`,
          {
            deliveryTier: 'ECONOMY',
            items: [
              {
                orderId: manualOrder,
                assumptions: [
                  {
                    fulfillmentOrderId: manualParcel.id,
                    parcel: {
                      weightG: 500,
                      lengthCm: 10,
                      widthCm: 10,
                      heightCm: 10,
                      itemCount: 1,
                    },
                  },
                ],
              },
            ],
          },
          { headers },
        );
        const [manualOffer] = suggested.data.data.items;
        expect(manualOffer).toMatchObject({
          orderId: manualOrder,
          state: 'QUOTED',
          options: expect.arrayContaining([
            expect.objectContaining({ totalVnd: '17000' }),
          ]),
        });
        await axios.post(
          `${reviewBase}/confirm`,
          {
            items: [
              { orderId: manualOrder, optionRef: manualOffer.recommendedRef },
            ],
          },
          { headers: { ...headers, 'Idempotency-Key': randomUUID() } },
        );
        const beforeManual = Number((await counters())['GHN:create'] ?? 0);
        await pack(manualParcel, 1000);
        const review = await until(
          async () =>
            (await axios.get(packedPath, { headers })).data.data.parcels[0],
          (parcel) => Boolean(parcel),
          'D11 Seller approval of measured freight',
        );
        expect(review).toMatchObject({
          fulfillmentOrderId: manualParcel.id,
          reason: 'PRICE_CHANGED',
          previousAmountVnd: '17000',
          options: [{ amountVnd: '25000', codVnd: null }],
        });
        expect(new Date(review.expiresAt).toISOString()).toBe(review.expiresAt);
        expect(
          await prisma.outboxEvent.count({
            where: {
              tenantId: IDS.tenantA,
              aggregateType: 'shipment',
              type: 'shipment.seller_review_required',
              payload: { path: ['orderId'], equals: manualOrder },
            },
          }),
        ).toBe(1);
        expect(Number((await counters())['GHN:create'] ?? 0)).toBe(
          beforeManual,
        );
        await axios.post(
          `${packedPath}/packed-confirm`,
          {
            reviewRef: review.reviewRef,
            optionRef: review.options[0].optionRef,
          },
          { headers },
        );
        const manualBooking = await until(
          () =>
            prisma.shipment.findFirst({
              where: {
                fulfillmentOrderId: manualParcel.id,
                bookingState: 'CONFIRMED',
              },
            }),
          (booking) => booking !== null,
          'D11 approved booking',
        );
        expect(manualBooking?.sellerFreightSnapshotVnd?.toFixed(0)).toBe(
          '25000',
        );
        expect(Number((await counters())['GHN:create'] ?? 0)).toBe(
          beforeManual + 1,
        );
        await axios.put(
          policyUrl,
          {
            autoConfirm: true,
            expectedVersion: (await dispatchPolicy()).version,
          },
          { headers },
        );
        sheet.getRow(8).values = [];

        // Force the first carrier to refuse only after the seller sees its priced intent.
        const ghtkProfile = {
          shippingFeeVnd: '18000',
          intraRegionFeeVnd: '18000',
          interRegionFeeVnd: '18000',
        };
        await mock.put('/carriers/GHN/profile', splitProfile);
        await mock.put('/carriers/GHTK/profile', ghtkProfile);
        await prisma.carrierAccount.update({
          where: { id: IDS.accGhtkHn },
          data: {
            status: 'CONNECTED',
            encryptedCredentials,
            pickupMapping: { pick_address_id: '1234' },
          },
        });
        await axios.put(
          '/api/v1/orders/policy',
          {
            expectedVersion: 2,
            holdRiskyCod: true,
            holdCodMinAmount: '90000',
          },
          { headers },
        );
        sheet.getRow(8).values = [
          'P4-FALLBACK',
          'Khách P4',
          '0900000099',
          'Địa chỉ P4',
          'Thành phố Hà Nội',
          'Phường Phúc Xá',
          'P4-SKU-80',
          1,
          80000,
          0,
          0,
          null,
          'Khách trả theo báo giá DVVC',
        ];
        const more = await axios.post<{ data: { items: ImportItem[] } }>(
          '/api/v1/orders/import',
          upload(new Uint8Array(await workbook.xlsx.writeBuffer())),
          { headers },
        );
        const fallbackId = more.data.data.items.find(
          (row) => row.externalOrderCode === 'P4-FALLBACK',
        )?.orderId;
        if (!fallbackId) throw new Error('Fallback order was not imported.');
        const fallbackParcel = await until(
          () =>
            prisma.fulfillmentOrder.findFirst({
              where: { parentOrderId: fallbackId },
              include: { items: true },
            }),
          (row) => row !== null,
          'allocation for fallback order',
        );
        if (!fallbackParcel)
          throw new Error('Fallback parcel was not allocated.');
        await pack(fallbackParcel, 500);
        const heldBy = (carrierId: string) =>
          prisma.shipment.findFirst({
            where: {
              fulfillmentOrderId: fallbackParcel.id,
              active: true,
              carrierId,
              autoCodHeldAt: { not: null },
            },
          });
        const primary = await until(
          () => heldBy(ghnId),
          (row) => row !== null,
          'primary GHN quote',
        );
        if (!primary) throw new Error('Primary quote was not held.');
        expect(primary.codAmountVnd?.toFixed(0)).toBe('97000');
        await mock.put('/carriers/GHN/profile', {
          ...splitProfile,
          errorRate: 1,
        });
        await approve(fallbackId, primary.id);
        const fallback = await until(
          () => heldBy(ghtkId),
          (row) => row !== null,
          'fresh GHTK quote and approval',
        );
        if (!fallback) throw new Error('Fallback quote was not held.');
        expect(fallback.bookingRef).not.toBe(primary.bookingRef);
        expect(fallback.autoCodApprovedAt).toBeNull();
        expect(fallback.codAmountVnd?.toFixed(0)).toBe('103000');
        expect(
          await prisma.shipment.findUnique({ where: { id: primary.id } }),
        ).toMatchObject({ active: false, bookingState: 'FAILED' });
        await mock.put('/carriers/GHTK/profile', {
          ...ghtkProfile,
          shippingFeeVnd: '19000',
        });
        await approve(fallbackId, fallback.id);
        const confirmed = await until(
          () => prisma.shipment.findUnique({ where: { id: fallback.id } }),
          (row) => row?.bookingState === 'CONFIRMED',
          'confirmed GHTK fallback',
        );
        expect(confirmed?.codAmountVnd?.toFixed(0)).toBe('103000');
        expect(confirmed?.purchaseExpectedFeeVnd?.toFixed(0)).toBe('18000');
        expect(confirmed?.carrierChargedFeeVnd?.toFixed(0)).toBe('19000');
        if (!confirmed?.packingRecordId)
          throw new Error(
            'The fallback booking must identify the packing record.',
          );
        const freight = await prisma.billableEvent.findMany({
          where: {
            tenantId: IDS.tenantA,
            refId: confirmed.packingRecordId,
            componentKey: 'outbound-freight',
          },
        });
        expect(freight.map((event) => event.amountVnd.toFixed(0))).toEqual([
          '24000',
        ]);
        expect((await detail(fallbackId)).autoCod).toMatchObject({
          state: 'FINAL',
          finalOrderCodVnd: '103000',
        });
        const bookedByMock = (await mock.get('/shipments')).data;
        expect(bookedByMock).toContainEqual(
          expect.objectContaining({
            packageRef: fallback.bookingRef,
            codVnd: '103000',
          }),
        );
        expect(bookedByMock).not.toContainEqual(
          expect.objectContaining({ packageRef: primary.bookingRef }),
        );
      },
      150_000,
    );
  },
);
