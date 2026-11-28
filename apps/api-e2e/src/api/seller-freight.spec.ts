import 'dotenv/config';
import { hash as argon2Hash } from 'argon2';
import axios, { type AxiosError } from 'axios';
import { PrismaClient } from '@prisma/client';

const RUN_E2E =
  process.env['ORCA_DISPOSABLE_DB'] === '1' &&
  Boolean(process.env['DIRECT_DATABASE_URL']);
const describeE2E = RUN_E2E ? describe : describe.skip;

const MOCK3PL_CONTROL_URL = process.env['E2E_MOCK3PL_CONTROL_URL'] ?? '';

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
  carrierGhn: '00009920-0000-4000-8000-000000000001',
  carrierGhtk: '00009920-0000-4000-8000-000000000002',
  svcGhn2: '00009921-0000-4000-8000-000000000001',
  svcGhtkRoad: '00009921-0000-4000-8000-000000000002',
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
        `INSERT INTO carriers (id, code, name, is_active, updated_at) VALUES
        ('${IDS.carrierGhn}', 'GHN', 'GHN E2E', true, now()),
        ('${IDS.carrierGhtk}', 'GHTK', 'GHTK E2E', true, now())
      ON CONFLICT DO NOTHING`,
        `INSERT INTO carrier_services (id, carrier_id, code, name, volumetric_divisor, transport_mode, is_active, updated_at) VALUES
        ('${IDS.svcGhn2}', '${IDS.carrierGhn}', '2', 'Standard', 5000, 'ROAD', true, now()),
        ('${IDS.svcGhtkRoad}', '${IDS.carrierGhtk}', 'ROAD', 'Road', 6000, 'ROAD', true, now())
      ON CONFLICT DO NOTHING`,
        `INSERT INTO carrier_accounts (id, warehouse_id, carrier_id, environment, auth_type, status, encrypted_credentials, masked_preview, pickup_mapping, key_version, updated_at) VALUES
        ('${IDS.accGhnHcm}', '${IDS.whSelectedStocked}', '${IDS.carrierGhn}', 'SANDBOX', 'API_TOKEN', 'CONNECTED', '{}', 'e2e-ghn', '{}', 'E2E', now()),
        ('${IDS.accGhtkHn}', '${IDS.whSelectedZeroStock}', '${IDS.carrierGhtk}', 'SANDBOX', 'API_TOKEN', 'CONNECTED', '{}', 'e2e-ghtk', '{}', 'E2E', now())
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
        ('00009970-0000-4000-8000-000000000001', '${IDS.tenantA}', '${IDS.foRecorded}', '${IDS.whSelectedStocked}', '${IDS.packRecorded}', '${IDS.carrierGhn}', '${IDS.svcGhn2}', '${IDS.accGhnHcm}', 500, 35000, 'DELIVERED', 'TRK-REC-01', 'ref-rec-01', 'CONFIRMED', true, 200000, '{"v":2}', '{"version":2,"sellerFeeVnd":"35000"}', 35000, 35000, now()),
        ('00009970-0000-4000-8000-000000000002', '${IDS.tenantA}', '${IDS.foSplit1}', '${IDS.whSelectedStocked}', '${IDS.packSplit1}', '${IDS.carrierGhn}', '${IDS.svcGhn2}', '${IDS.accGhnHcm}', 500, 20000, 'DELIVERED', 'TRK-SPL-01', 'ref-spl-01', 'CONFIRMED', true, 150000, '{"v":2}', '{"version":2,"sellerFeeVnd":"20000"}', 20000, 20000, now())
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
  },
);
