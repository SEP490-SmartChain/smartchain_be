# @orca/fanout

Nx tags: `type:feature`, `scope:fanout`

Phát event đã commit từ PostgreSQL outbox ra endpoint HTTPS của seller. Contract nằm trong shared,
publisher nằm trong db, consumer/processor ở fanout; không import tracking/dispatch.

## Contract shipment v1

Consumer này độc quyền topic `shipment.status_changed` và `shipment.returned` có ownerScope TENANT.
Stock alert topics và `asn.received` cũng dùng cùng fanout đã được cho phép qua RLS.
Contract WF-05 và timestamp ký mới chỉ cho ASN nằm ở
[SS-1073 receiving notification](../../docs/SS-1073-RECEIVING-NOTIFICATION.md).
Topic cũ `carrier.status_update` và các topic IAM vẫn giữ nguyên; không bị claim bởi fanout shipment.
Endpoint PLATFORM đa seller và multi-consumer receipt được DEFER.

HTTP body: `{eventId, topic, schemaVersion:1, occurredAt, tenantId, data}`. Data là projection đóng
ShipmentEventPayloadV1, không có PII, giá mua/bán hoặc credential. Header ID `X-Orca-Event-Id` bằng
OutboxEvent.id; `X-orca-Signature: sha256=<hex>` ký HMAC-SHA256 trên raw UTF-8 body với secret endpoint.
Receiver verify raw bytes trước parse, so sánh digest bằng constant-time comparison, dedup eventId
trước effect. ASN, shipment và `stock.available_changed` có thêm `sentAt` (thời điểm gửi, được ký) để
receiver loại replay ngoài cửa sổ; không coi signature là exactly-once transport.

## Tồn khả dụng ra kênh (SS-1317 / UC-70)

`ChannelStockPublisher` (worker, bật bằng `CHANNEL_STOCK_SYNC_ENABLED=true`) gọi
`orca_channel_stock_publish` dưới job `channel_stock_sync`: chỉ seller có endpoint đăng ký topic mới
được tính; mỗi seller × SKU có `version` tăng cùng transaction với outbox (unique theo version).
Khả dụng = SELLABLE chưa giữ chỗ ở bin STORAGE hợp lệ, lot SELLABLE/NEAR_EXPIRY, kho ACTIVE ngoài
downtime và đủ hạn xuất tối thiểu; không publish on-hand/quarantine. Event không gắn kho
(`warehouseId: null`). Không ghi stock, nên outage của kênh/n8n không ảnh hưởng core.

Producer gọi `publishOutboxEvent(tx, input)` qua `@orca/db` trong cùng transaction với
mutation shipment; tenant/warehouse lấy từ RLS context. `shouldPublishShipmentChange` chặn
duplicate external event, event cũ/bằng timestamp và status không đổi. Tracking phải duy trì
checkpoint/dedup trong domain transaction. Contract/guard không triển khai booking engine,
tracking ingest hay restock. Hai topic shipment mới cần BA/PO xác nhận theo DEC-08 của spec.

## Worker và config

API import FanoutModule để quản lý endpoint; worker import FanoutWorkerModule để poll/deliver.
Worker connection phải dùng `orca_worker_app`, SYSTEM job `fanout_webhook`. Không dùng owner/BYPASSRLS.
Claim SKIP LOCKED tối đa 50, lease 120s; unique tenant×endpoint×event ở DB. Queue `q.webhook.delivery`,
concurrency 10, UUID delivery làm jobId. Queue payload chỉ deliveryId, tenantId, correlationId.
Không giữ DB transaction khi POST. Disabled/deleted/unsubscribed endpoint không nhận POST.

| Biến                             | Default | Giới hạn |
| -------------------------------- | ------- | -------- |
| WEBHOOK_DELIVERY_ATTEMPTS        | 6       | 1–20     |
| WEBHOOK_DELIVERY_BACKOFF_MS      | 5000    | 1–600000 |
| WEBHOOK_DELIVERY_TIMEOUT_MS      | 10000   | 1–60000  |
| FANOUT_POLL_INTERVAL_MS          | 5000    | 1–60000  |
| FANOUT_OUTBOX_MAX_ATTEMPTS       | 6       | 1–100    |
| WEBHOOK_HEALTH_FAILURE_THRESHOLD | 5       | 1–100    |

Exponential backoff với jitter 0.5 chỉ do BullMQ quản lý. nextAttemptAt trong DB là thời điểm dự kiến
tối đa trước jitter, phục vụ quan sát; không có DB scheduler gửi lại song song. 2xx DELIVERED;
429/5xx/network/timeout retry rồi EXHAUSTED; redirect/4xx/guard/decrypt fail FAILED, không retry.
HTTPS-only, private IP guard, không redirect; cancel response body ngay, không lưu response hoặc secret.
attempts trong DB đếm POST đã bắt đầu; lỗi preflight không tăng. Reason code an toàn <=500 ký tự.
5 delivery terminal thất bại liên tiếp đổi health FAILED, một ACK đổi HEALTHY. Endpoint FAILED còn active
vẫn được thử cho event mới hoặc replay có chủ đích. n8n tắt không ngăn business transaction commit.

## Replay có chủ đích

Build `npm run ops:build`; script không đọc `.env`. Cấp WORKER_DATABASE_URL (role worker), REDIS_URL,
ALLOW_WEBHOOK_REPLAY=1, REPLAY_TENANT_ID và REPLAY_OLDER_THAN (ISO date không ở tương lai).
`npm run webhooks:replay` enqueue tối đa 50 PENDING cũ hơn cutoff của đúng seller. Chạy lại để xử lý batch kế.
Không tạo delivery mới. Job mất được add lại; job failed còn giữ được retry/reset budget; job đang chạy/delayed
không nhân bản. Quá trình dừng sau SQL insert trước Redis add được phục hồi bằng lệnh này.

Demo endpoint phục hồi sau EXHAUSTED/FAILED: thêm ALLOW_TERMINAL_WEBHOOK_REPLAY=1 và
REPLAY_TERMINAL_DELIVERY_ID=<UUID>, rồi chạy cùng lệnh. Chỉ cho endpoint active/subscribed và event shipment;
không reset DELIVERED. Xóa job Redis terminal, chuyển đúng delivery về PENDING, enqueue lại cùng UUID/eventId.
DB giữ tổng số POST qua các lần replay; Redis bắt đầu budget mới. Nếu Redis add lỗi sau reset, dùng replay PENDING.
Operator phải xác nhận receiver đã phục hồi; tuyệt đối không bật vòng replay tự động vô hạn.

## Kiểm thử

Unit covers validators, HMAC, phân loại HTTP/timeout, secret/preflight, skip terminal và request headers.
Repository integration dùng PostgreSQL thật/app_user/orca_worker_app; Redis thật và receiver HTTPS tạm:
tenant isolation, concurrent claim/dedup, mất job/replay, raw signature/body tamper, 503/timeout→ACK,
6 attempts→EXHAUSTED, 5 failures→FAILED, terminal replay→HEALTHY cùng eventId.
Các biến acceptance và hướng dẫn TLS nằm ở `../../scripts/README-packed-order-fixture.md`.
Suite integration skip khi thiếu explicit test connections/certificate; mock Prisma không chứng minh RLS.

## Điều kiện triển khai và giới hạn

- Worker and API require CREDENTIAL_ENCRYPTION_KEY in production (API also CREDENTIAL_ENCRYPTION_KEY_VERSION) and reject malformed keys everywhere. Local may leave it empty; a missing local key must not update delivery or seller health; tests supply their own keys explicitly.
- FANOUT_POLLER_ENABLED defaults to true. Set false explicitly in tests or an operator-disabled poller; there is no NODE_ENV/JEST branch in production orchestration.
- Scheduling attempts are separate from HTTP POST attempts. At FANOUT_OUTBOX_MAX_ATTEMPTS, release or recovery of an expired lease marks the outbox FAILED with FANOUT.SCHEDULING_EXHAUSTED and an operator log. Malformed/unknown-status events fail permanently before creating deliveries. Existing deliveries/events are retained for intervention; they are not recreated or retried indefinitely.
- Before migration 20261007010000, run scripts/sql/00-rls-bootstrap.sql against the baseline schema. Both webhook tables need permissive ALL tenant_isolation policies with USING/WITH CHECK. Migration preflight aborts transactionally if either is absent. Do not deploy by merely applying FORCE RLS without these API policies. Disposable bootstrap installs these policies at the required point.
- **Open security debt: DNS rebinding.** Validation and HTTP connection currently resolve independently; IP pinning with hostname/TLS verification or controlled egress is still required. HTTPS/private-IP checks do not close this gap. This review does not claim production security approval for arbitrary seller URLs.
  FO-08 outage orchestration SHOULD; FO-15…18/20…23, sweeper, secret rotation, exactly-once receive DEFER.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

## Sprint 6 P3 notifications

Return lifecycle notices, lot.recalled and recall.customer_notification now use
the signed seller fanout. A scoped Ops command chooses delivered parcels and
queues one lot × parcel notice; payloads contain IDs/quantities without customer
contacts. The configured seller channel sends the customer message. Queueing,
HTTP ACK and customer delivery remain distinct. No subscribed endpoint means a
bounded scheduling failure, never delivered success. P3 bodies include signed sentAt.
WarehouseReturnNotifier separately uses the existing SMTP transport and current
origin-warehouse contactEmail. Durable internal receipts retain UNKNOWN outcomes
for verification, rather than resend after a lost SMTP ACK.
Run `node scripts/run-service-billing-tests.mjs --returns --completion` for real
local PostgreSQL/Redis/HTTP/SMTP acceptance. See [P3 contract](../../docs/SPRINT6-P3-RETURNS-RECALL.md).

## SS-1035 seller notifications

Owner-scoped delivery intents and WF-11/WF-13 use the existing fanout and scoped
public APIs. Business eligibility remains in Billing/Orders; no notification
posts money or changes orders/stock. Contract, release order, recovery and tests:
[SS-1035](../../docs/SS-1035-SELLER-NOTIFICATIONS.md).
