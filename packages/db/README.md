# @orca/db

`20261125084000_failed_return_session_principal` authenticates failed-delivery
return creation using the restricted `orca_worker_app` session, exact
`returns_ingest` job and `returns.create` action. SECURITY DEFINER owners can
have any database role name; they are not authenticated worker identities.
`failed-return-session-principal.sql` runs the actual lifecycle trigger under
a different current role, permits the scoped worker and denies unrelated jobs.

SS-1012 adds immutable weekly review operations and approved closeout obligation offsets with scoped RLS. See [ledger/payout contract](../../docs/SS-1012-PAYOUT-REVIEW.md); run `node scripts/run-service-billing-tests.mjs --payout` against its automatically created disposable database.

SS-1094 adds the strict `ai_inference_logs` Mongo schema and lazy append-only
store. No PostgreSQL migration. See [optional AI gateway](../../docs/SS-1094-AI-GATEWAY.md)
and run `node scripts/run-ai-gateway-tests.mjs` for disposable Mongo/Redis checks.

SS-1073 adds immutable physical carton confirmations and a source-bound worker
outbox gate. Run `node scripts/run-receipt-carton-tests.mjs` for disposable
receipt/billing/RLS regression; see [physical carton contract](../../docs/SS-1073-RECEIVING-BILLING.md).

SS-999 adds `service_usage_meters` with seller/period/fee uniqueness and a scoped
billing worker policy. The additive migration also protects source intents and
service tariff windows. Run `node scripts/run-service-billing-tests.mjs` for
isolated migration/RLS/concurrency tests; see [billing contract](../../docs/SS-999-SERVICE-BILLING.md).

Nx tags: `type:infra`, `scope:db`

Interactive transactions have a finite 10-second execution budget and a 2-second
connection-acquisition budget. Explicit Prisma transaction options still override
these defaults. This accommodates the authorization, stock locks, ledger and outbox
steps that exceeded Prisma's five-second default during local UAT; it is not a latency
SLO. Keep network calls outside transactions. Context helpers classify expired or
unavailable transactions as retryable `DATABASE.TRANSACTION_UNAVAILABLE` (HTTP 503),
preserve the original cause and never replay transaction callbacks automatically.
Clients must check the result and retain the same operation reference when retrying.

Toàn bộ hạ tầng lưu trữ. PostgreSQL: Prisma client, schema, migration, Row-Level Security, transaction helper, transactional outbox. MongoDB: Mongoose connection và collection cho audit trail và log JSON của mọi lời gọi 3PL. Không chứa quyết định nghiệp vụ.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

## Schema và migration

The disposable `db:rls` replay separates the historical pre-October seed from
the ORCA expansion using a timestamp boundary, then applies every subsequent
migration in order, including later months/years. Historical intake upgrade
scenarios likewise replay all migrations after their October 20 boundary.
Do not use an October-only glob: it applies November expansions before their
tables exist and omits them from the completed historical upgrade scenarios.

- Prisma schema: `packages/db/prisma/schema.prisma`
- Migration khởi tạo: `packages/db/prisma/migrations/20260829000000_initial_schema`
- Migration auth sessions: `packages/db/prisma/migrations/20260906000000_auth_sessions`
- Migration unique active email: `packages/db/prisma/migrations/20260908000000_unique_active_user_email`
- Migration user profile fields: `packages/db/prisma/migrations/20260916000000_user_profile_fields`
- Migration API key prefix lookup (SS-473): `packages/db/prisma/migrations/20260924000000_api_key_prefix_lookup` — RLS policy `api_key_prefix_lookup` cho lần đọc `tenant_api_keys` trước xác thực.
- Password reset request: chỉ dùng bảng `user_tokens` (type `PASSWORD_RESET`, lưu `token_hash`); độ tin cậy khi gửi mail do queue BullMQ `password-reset` đảm nhiệm (`attempts: 3`, `jobId = deliveryId`), không có bảng `password_reset_deliveries` và không ghi `outbox_events`.
- MongoDB schemas: `packages/db/src/lib/mongo`
- Kiểm tra schema: `npm run db:validate`
- Sinh Prisma Client: `npm run db:generate`
- Kiểm tra native engine từ bundle API/worker: `npm exec nx -- run-many -t runtime-check`

API và worker phải khai báo `@prisma/client` trong runtime dependencies và giữ Prisma external
trong tsdown. Engine được generate cho hệ điều hành hiện tại trong `node_modules/.prisma/client`;
không bundle generated client vào `main.cjs`, không chia sẻ `node_modules` giữa các hệ điều hành.

## ORCA schema và migration

Schema hiện có 111 models/75 enums; snapshot trước ORCA là 65/28. Đợt sửa DB chưa thay business
service/API/UI. Đọc [bàn giao DB](../../docs/ORCA-DB-IMPLEMENTATION-HANDOFF.md) trước khi dùng client mới:
warehouse ownership nullable, stock lot/bin, nullable assigned-reservation expiry, booking history,
financial evidence và RLS context đều ảnh hưởng consumer.

Bốn migration theo thứ tự:

1. `20261002090000_orca_enum_expansion`: mở enum cũ trong transaction riêng.
2. `20261002090100_orca_schema_expansion`: bảng/field/FK/index và backfill có nguồn.
3. `20261002090200_orca_integrity`: CHECK/partial unique/lock/provenance/immutable evidence.
4. `20261002090300_orca_resource_rls`: 69 bảng với policy resource/action/role/seller/kho.

Kho/rule/batch legacy giữ ownership cũ; tồn chưa map giữ quantity nhưng không được coi sellable.
Không sinh lot/hạn dùng hoặc actor giả. Migration mới chưa chạy lên DB thật.

`scripts/sql/00-rls-bootstrap.sql` tạo application role và giữ các policy auth/legacy cần thiết.
Trên database mới, tạo trước principal `app_user` bằng owner trước khi replay migration:
`CREATE ROLE app_user NOLOGIN NOSUPERUSER NOBYPASSRLS;` (chỉ khi role chưa tồn tại).
Migration `20261020101000_order_admission` cấp quyền function cho principal này.
CI tạo role trước `prisma migrate deploy`, vẫn dùng `orca_app` cho integration tests;
việc cấp quyền bảng và bật RLS tiếp tục chạy sau migration. Với runtime dùng `app_user`,
người vận hành cần cấu hình LOGIN và mật khẩu riêng sau bootstrap, không dùng owner.
Migration `20261022120000_allocation_application_grants` cấp EXECUTE cho sáu helper
allocation/picking có kiểm tra context cho cả `app_user` và `orca_app` đã tồn tại.
RLS bootstrap cấp lại đúng allowlist này cho role được tạo sau migration (như CI),
không cấp PUBLIC EXECUTE hoặc quyền gọi các queue/relay helper chỉ dành cho worker.
Cycle-count bootstrap cũng cấp lại đúng hai helper `orca_count_warehouse_staff` và
`orca_count_movement_valid` cho application role được tạo sau migration; PUBLIC
không được gọi hai helper này. Worker chỉ được EXECUTE predicate movement trong
policy chung, không được gọi staff directory hoặc ghi count. `db:rls` kiểm tra
thứ tự tạo role và các ranh giới quyền này.
SS-985 không tái tạo policy tenant/admin/worker kiểu cũ trên resource đã có ORCA guards;
resource/action/seller/warehouse policy thuộc migration. Runtime connection không dùng owner
hoặc BYPASSRLS. Dùng `withOrcaContext/withOrcaActor`; helper legacy không đáp ứng ORCA.
SYSTEM chỉ dùng worker role và job allowlist hiện hành, không phải quyền toàn hệ thống.
Chi tiết và giới hạn: [SS-985](../../docs/SS-985-TWO-SCOPE-RLS.md).

## Kiểm thử DB dùng một lần

For physical backup/WAL recovery followed by real inventory HTTP read/write and replay checks,
run `node scripts/run-pitr-drill.mjs` from the repository root. Each chain has a unique output
directory. See [the local recovery drill](../../docs/PITR-RECOVERY-DRILL.md) for commands and limits.

`packages/db/prisma/tests/run-context-postgres.sh` creates its own loopback-only
`orca_test` database, provisions restricted roles and runs Prisma/authorization
integration suites sequentially. It sets `ORCA_DISPOSABLE_DB=1` only after creating
that test database; current inbound suites require this explicit safety marker.
The PostgreSQL container is capped at 768 MiB with no additional swap. Worker TTL
acceptance uses its scoped worker URL and a separate 128 MiB Redis on loopback
port 16379; an occupied port fails rather than reusing another instance. Both
containers are removed on exit. No `.env` or existing database URL is used.

Target SS-985 chạy PostgreSQL 15, không mạng/không publish port, không đọc DB URL hiện có:

```sh
npm exec nx -- run db:rls
```

```sh
docker run --rm --network none -e ORCA_DISPOSABLE_DB=1 \
  -v "$PWD:/repo:ro" --entrypoint sh postgres:16-alpine \
  /repo/packages/db/prisma/tests/run-postgres.sh
```

Chạy từ root BE; đổi image sang `postgres:15-alpine` để kiểm phiên bản infra. Container không mở
port, repo read-only, toàn bộ DB nằm trong container rồi tự xóa. Script replay cả lịch sử migration
trên DB mới và DB có legacy fixtures, kiểm FK/CHECK/RLS/financial/booking/provenance và concurrency.
Không dùng URL trong `.env`. Kết quả và giới hạn ở [verification](../../docs/ORCA-SRS-VERIFICATION.md).

## SS-1035 seller notifications

Owner-scoped delivery intents and WF-11/WF-13 use the existing fanout and scoped
public APIs. Business eligibility remains in Billing/Orders; no notification
posts money or changes orders/stock. Contract, release order, recovery and tests:
[SS-1035](../../docs/SS-1035-SELLER-NOTIFICATIONS.md).
