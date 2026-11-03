# @orca/orders

Current intake (19 October 2026): direct total collection is the default for manual,
Excel and new Google Sheets v4. Detailed payment entry and legacy workbooks remain
supported. See [contract, allocation semantics and rollout](../../docs/DIRECT-COLLECTION-INTAKE.md).
Descriptions below of mandatory sale prices and Sheets v3 describe the earlier formats.

Nx tags: `type:feature`, `scope:orders`

Tiếp nhận đơn bất đồng bộ qua API, nhập hàng loạt bằng Excel, kiểm tra payload, chuẩn hoá địa chỉ, cưỡng chế idempotency. Ánh xạ FE-22 → FE-24.

Sprint 3 triển khai API key order intake, dedup bền, outbox → q.order.normalize và
địa chỉ PROVINCE/WARD. Manual/Excel/Google Sheets chưa triển khai trong sprint này.
Contract/schema và hướng dẫn kiểm thử: [bàn giao Sprint 3](../../docs/SPRINT-3-ORDERS-HANDOFF.md).

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

## Sprint 4: seller intake và payment breakdown

Manual/Excel/Google Sheets/storefront dùng chung pipeline và RLS. Snapshot giảm giá, tiền hàng đã trả và phí ship đã trả được tách riêng; xem [bàn giao thanh toán](../../docs/SPRINT4_PAYMENT_BREAKDOWN_REVIEW.md). Payload cũ được hỗ trợ với breakdown chưa biết, không backfill tiền cọc giả.

Đơn mới lưu snapshot tên/SKU bất biến; Excel hiển thị mức tiền cần sửa và nhận diện đơn đã tồn tại ở preview/confirm. Migration, kiểm thử và giới hạn đơn cũ: [bàn giao snapshot và Excel](../../docs/SPRINT4_IDENTITY_IMPORT_REVIEW.md).

Mẫu Excel hiện sẵn 12 cột A–L, dùng nhãn “Mã đơn của shop”. Ba cột nâng cao M/O/P được thu gọn bằng outline; N (chính sách phí ship tự suy ra) và Q (tham chiếu chống trùng) luôn ẩn khi mở nhóm. Không xóa các cột này khỏi file. Giá theo SKU được shop khai báo trong sheet San pham, không ghi vào danh mục. Tiêu đề của các phiên bản mẫu cũ vẫn được hỗ trợ.

Ba cột kết quả R–T tự tính tổng khách phải thanh toán, đã trả (gồm phí ship đã trả) và còn thu khi giao. Chỉ dòng đầu mỗi mã đơn hiện kết quả; mã trống là đơn một sản phẩm độc lập. Công thức hỗ trợ giá theo SKU và báo kiểm tra khi thiếu giá hoặc thanh toán không hợp lệ. U–W là helper ẩn. Importer chỉ chấp nhận đúng tiêu đề phần kết quả/helper, bỏ qua toàn bộ giá trị/công thức của chúng và tính lại bằng dữ liệu đầu vào; mẫu 17 cột cũ vẫn được hỗ trợ.

Mẫu Google Sheets v3 cũng dùng một dòng một sản phẩm, cùng mã thành một đơn. Thông tin người nhận và thanh toán chỉ nhập ở dòng đầu, các dòng sau giữ trống. Chọn Gửi đơn = Có ở dòng đầu sau khi hoàn tất nhóm; n8n đọc toàn bộ nhóm trước khi gửi một request và ghi kết quả lên từng dòng. Marker cấu trúc `_orca_sheet_version=3` tách biệt marker thanh toán `_orca_payment_version=2`. Mẫu Google Sheets cũ ba sản phẩm còn được mapper hỗ trợ; file Excel nhập trực tiếp không đổi contract.

File `.xlsx` xuất từ mẫu Google Sheets v3 có thể nhập qua upload → preview → xác nhận Excel. Parser chỉ đọc tab Orders và các cột dữ liệu đầu vào; bỏ qua Gửi đơn, trạng thái, thông báo và tham chiếu ORCA. Các tab danh mục/hướng dẫn/lưu trữ không được nhập. Tối đa 100 dòng sản phẩm đã điền (không tính dòng chỉ có mã/marker chuẩn bị sẵn), giữ số dòng gốc trong lỗi preview. Tiền được tính lại từ số lượng, đơn giá, giảm giá và các khoản đã trả bằng parser thanh toán chung; không tin kết quả cũ. Đây không phải cập nhật đơn đã tiếp nhận: mã đã tồn tại vẫn chịu kiểm tra chống trùng của backend.

UC-69: GET `/v1/orders/sheet-connection` và POST cùng route chỉ Seller Owner, tenant/email lấy từ session, action `orders.create`. Khi ORCA bật managed setup, POST tạo bảng riêng bằng mẫu của shop, chia sẻ writer với email Owner, tự cấp key `orders:write` và kích hoạt feed n8n. Dùng IntegrationConnection hiện có, mã hóa key bằng CredentialCrypto; khóa advisory + unique index chống tạo đồng thời. Retry tái sử dụng connection ID/key và tìm Google file theo appProperties; kết quả chưa rõ có cooldown trước khi thử lại. Không nhận URL/tenant/credential từ seller. Binding `ORDER_GOOGLE_SHEETS_BINDINGS` cũ vẫn được ưu tiên để giữ bảng đã kết nối. CONFIGURED xác nhận cấu hình đã lưu, không phải health check liên tục. `lastOrderReceivedAt` là đơn Google Sheets gần nhất trong own tenant qua RLS. Hướng dẫn cấu hình nền tảng một lần: [MANAGED_GOOGLE_SHEETS_SETUP.md](../../docs/MANAGED_GOOGLE_SHEETS_SETUP.md).

### Nâng cấp bảng Google Sheets đã kết nối

`GET sheet-connection` trả `upgradeAvailable` cho kết nối managed chưa có `templateVersion=4`. Owner gọi lại `POST sheet-connection` (không nhận URL/email/tenant từ client) để tạo bảng mới bằng catalog hiện hành. Bảng cũ và lịch sử đơn được giữ nguyên; dòng chưa gửi không tự chuyển vì nghĩa số tiền đã đổi. Metadata mã hóa lưu `documentKey` trước khi gọi ngoài, cùng liên kết bảng trước; thử lại dùng cùng thế hệ và channel key. Chỉ đánh dấu CONNECTED/v4 sau khi feed ổn định theo connection ID đã đổi sang bảng mới và kích hoạt thành công. Không nâng cấp tự động các binding do operator cấu hình qua env.

Managed feeds dùng `seller-sheet-feed.generated.ts` được sinh cùng export JSON bằng `node infrastructure/n8n/build-order-workflows.mjs`, không sao chép template cũ còn trên n8n. Retry cập nhật lại feed hiện có, không tạo thêm feed đang hoạt động. Nếu chuyển feed thất bại, trạng thái không được báo CONFIGURED; chờ cooldown rồi thử lại cùng yêu cầu.

## Sprint 5 admission and seller withdrawal

Order admission now checks the billing verdict inside the intake transaction after durable replay, including CHANNEL authentication. The former permissive billing adapter is removed. Owner withdrawal intake registers a versioned return address and accepts a named warehouse/product/lot request with a stable clientRequestId. The server owns the address snapshot, zero COD, eligibility checks and transactional outbox. Retry after an unknown response returns the committed order without consuming stock twice. See [Sprint 5 contracts and verification](../../docs/SPRINT5-ALLOCATION-PICKING.md).

## Sprint 6 withdrawal options performance

The additive `20261024093000` migration installs a bounded withdrawal stock projection. It verifies a live Seller Owner grant and matching seller/action inside the function, returns at most 201 choices for cursor pagination, and excludes recalled, expired, quarantined and pick-short-count-blocked positions. Apply this migration before deploying the service call. The projection exposes operational SKU/lot/warehouse fields only; order creation still rechecks eligibility and uses InventoryFacade for stock effects.

## Sprint 6 correction and terminal rollup

Correction accepts only validation-failed orders without fulfillment work. Name and address are trimmed before validation; blank names and addresses shorter than five characters are rejected without persistence. Redispatch preserves the original order identity.

UC-102 closes all-terminal mixed parcel outcomes as `COMPLETED_WITH_EXCEPTION`; all delivered and all returned retain their dedicated statuses. Current committed child shipment state is authoritative, with durable event deduplication and terminal parent protection. Deploy the additive enum migration `20261024091000` before the rollup migration `20261024091100`, and release the FE status label/schema with it.

## SS-1035 seller notifications

Owner-scoped delivery intents and WF-11/WF-13 use the existing fanout and scoped
public APIs. Business eligibility remains in Billing/Orders; no notification
posts money or changes orders/stock. Contract, release order, recovery and tests:
[SS-1035](../../docs/SS-1035-SELLER-NOTIFICATIONS.md).
