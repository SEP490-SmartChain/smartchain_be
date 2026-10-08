# Sprint 3 — Orders / outbound (hunglcbde180535)

Nguồn: Jira Sprint 3, SS-1154 và SS-1159 (12 subtasks SS-1155–1158,
SS-1160–1167), SRS trên Google Drive đọc ngày 2026-10-07, và schema ORCA hiện tại.
Jira tham chiếu SRS v1.2 §6.3–6.4; bản Drive hiện tại và migration ORCA đã đổi một
số tên. Giữ schema hiện hành và composite FK, không thêm bảng song song.

## Bàn giao schema cho P3 (SS-1155/1156)

| Khái niệm trong Jira | Model hiện hành                                              | Ràng buộc / trách nhiệm                                                                     |
| -------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Order                | Order                                                        | Unique tenant/externalOrderCode; tenant từ API key; money Decimal(14,2); version            |
| OrderItem            | OrderItem                                                    | Composite FK seller/order/product; unique order/product; quantity dương                     |
| FulfillmentOrder     | FulfillmentOrder                                             | Cùng seller/order/warehouse; operational actor là PlatformUser                              |
| FulfillmentItemLot   | FulfillmentItemLot                                           | Lot, reservation và fulfillment cùng seller/warehouse; source allocation                    |
| PickWave             | PickWave                                                     | Warehouse scope; fulfillment assignments; actor PlatformUser                                |
| PickList / PickLine  | PickWave assignments + FulfillmentItemLot + PickConfirmation | PickConfirmation là bằng chứng append-only, không tạo thêm bảng PickList/PickLine           |
| Package              | PackingRecord                                                | Một packing record/fulfillment; kích thước và khối lượng thực; packageId = PackingRecord.id |
| Handover             | Manifest + ManifestShipment                                  | Manifest nhóm shipment theo warehouse/carrier, không tạo thêm bảng Handover                 |

Enums lấy từ `packages/db/prisma/schema.prisma`, không khai báo bản sao:

- OrderStatus: RECEIVED, MANUAL_REVIEW, ALLOCATING, ALLOCATED, DISPATCHED,
  IN_TRANSIT, PARTIALLY_DELIVERED, DELIVERED, RETURNED, CANCELLED, FAILED,
  VALIDATING, VALIDATED, ON_HOLD, BACKORDER.
- FulfillmentOrderStatus: CREATED, STOCK_RESERVED, RATED, DISPATCHED,
  ALLOCATION_FAILED, DISPATCH_FAILED, CANCELLED, PICK_ASSIGNED, PICKING, PICKED,
  PACKED, LABEL_VERIFYING, LABEL_CREATED, HANDED_OVER, RETURN_PENDING.
- Intake này chỉ chuyển RECEIVED → VALIDATED hoặc FAILED (holdReason
  VALIDATION_FAILED). Allocation, pick, pack, handover thuộc use case tiếp theo.

Migration mới `20261007000000_order_intake_context` bổ sung CHANNEL cho API key
và SYSTEM job `order_normalize`. Không đổi migration nền. API phải dùng
`app_user`; worker phải dùng `orca_worker_app` và WORKER_DATABASE_URL. Không
dùng owner/superuser cho request hoặc worker.

## Contract package.packed (SS-1157)

Public export `PackagePackedEventV1` / `PackagePackedPayloadV1` trong
`@smartchain/shared`. Producer packing phát sau commit bằng transactional outbox;
Sprint này công bố contract, chưa triển khai thao tác packing.

```json
{
  "version": 1,
  "packageId": "00000000-0000-4000-8000-000000000001",
  "fulfillmentOrderId": "00000000-0000-4000-8000-000000000002",
  "warehouseId": "00000000-0000-4000-8000-000000000003",
  "weightGram": 500,
  "dims": { "lengthCm": "20.00", "widthCm": "10.00", "heightCm": "5.00" },
  "codAmount": "100000"
}
```

Envelope public dùng DomainEvent hiện hành (eventId, eventType, tenantId,
occurredAt, payload), eventType=package.packed; tenantId lấy từ fulfillment.
Outbox lưu riêng id/type/aggregateType/aggregateId với aggregateType=package và
aggregateId=packageId. Consumer dedup bằng eventId.
Dimensions là centimet decimal string, weightGram integer dương, codAmount
integer VND string. Không đưa API key, PII địa chỉ/điện thoại vào event. COD chỉ
đến consumer có quyền finance/rating; warehouse UI không được lộ tiền COD.

## Intake (SS-1161–1164/1166)

`POST /api/v1/ingest/orders`, headers `X-Api-Key` và `X-Idempotency-Key`.
Key tạo mới `orca_<16hex>_<43base64url>`; key sck\_ cũ còn dùng được. Cần scope
`orders:write` (catalog:write không tự cấp quyền order).

```json
{
  "externalOrderCode": "ERP-2026-001",
  "sourceChannel": "ERP",
  "recipientName": "Nguyen Van A",
  "recipientPhone": "0900000000",
  "recipientAddress": "123 Duong A",
  "toProvinceCode": "79",
  "toWardCode": "26734",
  "codAmount": "100000",
  "declaredValue": "100000",
  "customerShippingFee": "0",
  "shippingFeePayer": "SENDER",
  "items": [{ "productId": "00000000-0000-4000-8000-000000000004", "qty": 1, "unitPrice": "100000" }]
}
```

Product phải tồn tại, active, cùng seller. ShippingFeePayer dùng SENDER/RECIPIENT.
Số tiền là integer VND string, tối đa 999999999999; tối đa 100 sản phẩm riêng biệt.
Không nhận tenantId/userId từ payload. Phone Việt Nam 10 chữ số bắt đầu 0;
name/address/code bắt buộc, không chỉ khoảng trắng.

202 trả envelope `{success:true,data:{orderId,status:"RECEIVED"},meta:...}` sau
commit order/items/idempotency/outbox. Cùng key và cùng payload trả tham chiếu
ban đầu; khác payload 409. Header key 1–128 chữ/số ASCII, dấu chấm/gạch dưới/gạch
ngang. JSON field ordering không làm thay đổi hash; item array ordering có ý nghĩa.
Key được lưu bền trong IdempotencyKey scope orders:ingest:v1, không dùng TTL Redis
để mất dedup. Unique seller/externalOrderCode ngăn retry bằng key khác tạo đơn trùng.

400: validation/product/money/key; 401: key không hợp lệ/hết hạn/thu hồi; 403:
thiếu scope/seller không active; 402: BillingFacade từ chối; 409: dedup conflict;
413: JSON quá lớn. Swagger tại cấu hình API hiện hành công bố schema/envelope/status.
BillingFacade trả true theo stub SS-1164 trước tuần 7; chưa kiểm nợ thực. Khi nối
billing, cổng này phải trả false cho nợ quá hạn/vượt hạn mức, kèm đường dẫn thanh toán
thực của sản phẩm. 402 hiện cung cấp stable code ORDERS.PAYMENT_REQUIRED và details.paymentPath=/billing.

Worker relay đọc order.received PENDING, add q.order.normalize bằng event id ổn
định rồi mới đánh dấu PUBLISHED. Redis lỗi giữ outbox PENDING để thử lại. Job retry
5 lần exponential; failed jobs giữ lại. Row lock/status guard khiến duplicate job
không tạo history/event trùng. Normalize chỉ chấp nhận PROVINCE + WARD có parent
province tương ứng, không đoán địa chỉ hoặc dùng district cũ. Unknown code ghi
FAILED/VALIDATION_FAILED. Event tiếp theo order.validated/order.validation_failed.

## FE / thiết kế (SS-1160/1165)

Settings → API Keys cho SELLER_OWNER theo policy hiện hành. Mặc định key mới chỉ
orders:write; người dùng chọn catalog:write nếu cần. List chỉ prefix + trạng thái,
expiry, last used, scope; raw key hiển thị một lần, giữ trong memory, không lưu browser
storage. Scope/tenant/user đổi sẽ remount màn hình và xóa secret đang hiển thị.
Hướng dẫn endpoint, authentication, retry và 202 có cả vi/en. Có loading/empty/error,
create/expiry/revoke, confirm thu hồi và one-time reveal theo design system có sẵn.

Mockup Figma cần file đích từ chủ task; không có link đích trong Jira. Tài liệu này
và UI thực là cơ sở review; chưa ghi nhận đã đưa lên Figma.

## Kiểm thử / nghiệm thu (SS-1158/1167)

Tests HTTP kiểm guard, validation, envelope 202, 401/403/402/409 và Swagger.
E2E HTTP + PostgreSQL kiểm hai request cùng key tạo một order/outbox; khác payload
409; billing blocked không tạo order. Auth service được stub trong E2E HTTP để tách
khỏi session/IAM; riêng IAM suite kiểm hash/expiry/revoke/scope. Repository integration
dùng app_user và worker thực, FORCE RLS, kiểm concurrent retry, rollback, context/key
giả, normalize hai cấp, duplicate job, invalid address và API giả SYSTEM.

Chạy trên database riêng tên kết thúc `_test`, env ORDERS_TEST_OWNER_URL,
ORDERS_TEST_APP_URL, ORDERS_TEST_WORKER_URL; áp migrations rồi RLS bootstrap. Owner
chỉ seed/cleanup. Fixture tenant active bỏ activation trigger trong transaction seed
riêng; mọi request/job thực bật trigger/RLS. Không chạy các test này trên production.

Gate bắt buộc: BE `npm run check:local`; FE tsc, lint, format:check, test, build.
Windows Nx cần NX_SKIP_NATIVE_FILE_CACHE=true và NX_DAEMON=false ở phiên kiểm thử.
Xem báo cáo kiểm thử kèm branch để biết kết quả cuối, không suy ra Done chỉ từ code.
SS-1156 gửi P3 và SS-1158 merge develop là bước phối hợp bên ngoài chưa thực hiện;
file này đã chuẩn bị nội dung bàn giao để review trước khi gửi/merge.
