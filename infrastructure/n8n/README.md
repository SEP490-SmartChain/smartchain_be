# ORCA n8n setup

## WF-05 reviewed ASN receipt

For backend-triggered delivery, import `workflows/orca-wf05-webhook-asn-received.json`.
Bind **ORCA ASN Notification Edge** (HTTP Header Auth with `Authorization` and
`Bearer <integration key>`) to the webhook and API nodes. Use **ORCA SMTP** and a
verified From address. The backend worker sends signed ticket batches after Manager
approval and sweeps for pending notices every 30 seconds. The workflow uses the
integration key throughout and processes each ticket through claim, SMTP and outcome.
See the [cutover and canary instructions](../../docs/SS-1073-RECEIVING-NOTIFICATION.md#backend-triggered-wf-05).

### Legacy WF-05

`workflows/orca-wf05-asn-received.json` nhận `asn.received` đã ký, đối chiếu notice của đúng seller,
claim trước SMTP và ghi outcome độc lập. Recovery chỉ đọc PENDING; claim bị mất phản hồi hoặc
SMTP UNKNOWN không tự gửi lại. Import inactive, bind Crypto v2 **ORCA ASN Webhook HMAC**,
**ORCA Seller JWT** và **ORCA SMTP**, thay sender placeholder trước khi activate.
Xem [contract, deployment và tests SS-1073](../../docs/SS-1073-RECEIVING-NOTIFICATION.md).

```sh
node infrastructure/n8n/build-asn-notification-workflow.mjs
node --test infrastructure/n8n/asn-notification-workflow.test.mjs
```

Runtime synthetic: execute `node --test /fixture/tests/asn-notification.runtime.spec.mjs`
trong image n8n 2.38.7, network-none, copy thư mục này vào `/fixture`. Test không gửi email thật.

### SS-1100 public-API acceptance, local only

`tests/asn-notification.public-api.spec.mjs` runs the exported WF-05 claim,
SMTP and outcome nodes against a real, disposable SS-1099 API at
`http://host.docker.internal:33369`. It is opt-in; normal discovery skips it.
First prepare a fresh `--keep --site=DN` fixture and finish its 200-bag receipt
with 190 accepted / 10 quarantined. Run API/worker using the restricted local
connections, never the owner connection. The fixture must have exactly one
PENDING notice for `SS1099-RICE-200`.

Log in through this local API as `rice-owner@ss1099.example.test`. In a temporary
mode-0600 env file, put `SS1100_LOCAL_EDGE=1`, `SS1100_FIXTURE_TOKEN` (the short
lived fixture Owner token) and `SS1100_FIXTURE_EVENT_ID` (that pending notice).
Do not reuse project `.env`, pass database credentials to n8n, print tokens or
commit the env file. With the file path in `SS1100_ENV_FILE`:

```sh
docker create --name ss1100-local-edge --memory 768m --cpus 1 \
  --env-file "$SS1100_ENV_FILE" --entrypoint node \
  docker.n8n.io/n8nio/n8n:2.38.7 \
  --test /fixture/tests/asn-notification.public-api.spec.mjs
docker cp infrastructure/n8n ss1100-local-edge:/fixture
docker start -a ss1100-local-edge
docker rm -f ss1100-local-edge
```

Use a new unused container name if that name already exists; do not remove
someone else's container. The test changes only trigger, local API origin and
synthetic sender; delivery nodes/connections are taken from the export. It
checks fixture identity/quantities before claiming, accepts SMTP only at its
in-container loopback sink for the fixture recipient, requires DELIVERED, then
replays the poll and proves one email and unchanged stock. No SMTP port is
published. It needs host API networking, unlike the fake-API network-none test.
Remove the temporary env file, own container and disposable fixture afterwards.
Rerunning needs a new receipt/fixture, not resetting a delivered notice.
This verifies local SMTP acknowledgement, not external mailbox delivery.

n8n là integration edge: chỉ gọi public APIs hoặc nhận signed outbound events qua contract của P5.
Container không nhận DATABASE_URL, WORKER_DATABASE_URL hoặc credential PostgreSQL của ORCA;
không ghi stock/ledger trực tiếp. Core API/worker không có `depends_on: n8n`.

## WF-07 / WF-08 — trạng thái vận đơn và tồn khả dụng ra kênh bán (SS-1273, SS-1317)

`workflows/orca-wf07-shipment-status.json` nhận `shipment.status_changed`/`shipment.returned`;
`workflows/orca-wf08-available-stock.json` nhận `stock.available_changed` (UC-70). Cả hai:

1. Webhook nhận raw body → node Crypto tính HMAC-SHA256 trên đúng byte nhận được.
2. Code node so chữ ký `X-Orca-Signature` (so sánh độ dài cố định), `X-Orca-Event-Id` khớp body,
   `sentAt` trong cửa sổ 5 phút (chống replay), body đúng projection đóng (không PII/tiền).
3. POST cập nhật đã chiếu sang kênh (`/channel/shipment-events`, `/channel/stock-events`) với
   credential **ORCA Mockchannel Header** (`X-Mockchannel-Token`).
4. Chỉ trả 200 khi kênh trả 2xx kèm `applied`; lỗi/timeout của kênh trả 503 để fanout ORCA retry
   theo backoff. Kênh tự dedup theo `eventId` và giữ bản mới nhất theo `eventTime` / `version`.

Import inactive; bind Crypto **ORCA Shipment Webhook HMAC** / **ORCA Stock Webhook HMAC** bằng đúng
secret của webhook endpoint seller đăng ký trong ORCA (topic tương ứng) và **ORCA Mockchannel Header**.
URL kênh mặc định `http://host.docker.internal:2325/channel` cho demo local; đổi sang adapter kênh
thật trước khi bật. Fanout ORCA chỉ gửi HTTPS, nên endpoint n8n phải là URL HTTPS của môi trường demo.

n8n tắt: tracking/allocation vẫn commit; delivery ở trạng thái retry/EXHAUSTED và được gửi bù bằng
replay có chủ đích (`packages/fanout/README.md`). Kênh không bao giờ ghi ngược tồn kho ORCA.

```sh
node infrastructure/n8n/build-channel-sync-workflows.mjs
node --test infrastructure/n8n/channel-sync-workflows.test.mjs
```

Test bao phủ chữ ký giả/sai body/replay/khóa thừa, ACK chỉ khi kênh xác nhận, cấu trúc export và
receiver mockchannel (token, dedup, event cũ không ghi đè). Chưa chạy runtime n8n thật trong container.

## Local setup

```bash
docker compose -f infrastructure/docker/docker-compose.yml --profile demo up -d n8n
docker compose -f infrastructure/docker/docker-compose.yml exec -T n8n \
  n8n import:workflow --separate --input=/workflows
```

Editor ở `http://localhost:5678`; workflows được mount read-only từ thư mục này.
Thực hiện owner setup trong editor và tạo credential **HTTP Header Auth** tên `ORCA Seller JWT`,
header `Authorization`, value `Bearer <access-token Seller Owner/Staff>` bằng login public API.
Chọn credential này trong workflow seller sau import. JSON không chứa token thật; credential ID
là placeholder, phải rebind trên instance mới. Không dùng token platform admin hoặc DB credential.

Các workflow exports:

- `orca-core-health.json`: Manual Trigger → HTTP GET `/api/health`, timeout 5s, retry tối đa 3 lần.
- `orca-seller-inventory.json`: Manual Trigger → authenticated GET `/api/v1/inventory/stocks`,
  cùng timeout/retry; scoped authorization/RLS do ORCA thực thi.
- `orca-inventory-digest.json`: mỗi 5 phút đọc digest đang chờ bằng Seller Owner JWT, claim trước khi gửi,
  rồi ghi kết quả gửi. Một digest có đúng một channel mỗi seller/ngày. Nếu provider không xác nhận,
  workflow đánh dấu `UNKNOWN`; cần xem xét thủ công trước khi gửi lại.

WF06 không retry bước gửi tới provider khi kết quả không chắc chắn. Bước claim và ghi outcome
có thể retry vì API dùng claim reference và xử lý idempotent; lỗi provider đi vào nhánh `UNKNOWN`.

URL mặc định `https://api.orcaaxis.tech` theo môi trường n8n đã deploy. Với local Compose cùng network,
đổi base URL thành `http://api:3000`; nếu API chạy trên host macOS để đọc DB demo, đổi thành
`http://host.docker.internal:3000`, giữ nguyên path. Chỉ gửi seller JWT tới backend ORCA đúng môi trường. Workflows inactive
sau import, chạy bằng nút Execute workflow; không có webhook public chưa xác thực hoặc lịch tự chạy.
Nếu JWT hết hạn, login lại và cập nhật credential. Smoke read có thể retry vì không thay đổi nghiệp vụ.
WF06 đang inactive. Mỗi seller cần workflow riêng với credential Seller Owner, SMTP credential và Zalo
gateway credential. URL Zalo `https://zalo-adapter.example.invalid/messages` là placeholder có chủ ý;
đổi sang gateway đã được cấu hình trước khi bật. Workflow không kết nối PostgreSQL. Core expiry scan tạo
digest từ cảnh báo đã ghi; low-stock chưa phát sinh digest cho đến khi source P1 cung cấp ngưỡng
sellable-stock và vận tốc bán đã được duyệt.

Sprint 3 chưa bật Sheets intake/channel sync/weekly report; Sprint 4 bổ sung order intake bên dưới. Các integration khác triển khai theo endpoint/event/schema
được owner P4/P5/P1 chốt. Khi nhận event phải verify chữ ký và replay window theo contract thực tế,
dedup bằng event id, chỉ ACK sau khi đã nhận bền vững; retry edge không được đổi stock/finance.
Không thêm workflow nhận event unsigned để giả lập đã có integration hoàn chỉnh.

## Sprint 4 WF-01 / WF-02

### Luồng mặc định cho seller (UX 09/10/2026)

Import orca-wf01-storefront.json và orca-wf02-seller-sheet.json. WF-01 tự chọn /entry khi input dùng SKU/tên địa chỉ. Seller Sheet gọi /entry bằng cùng API key orders:write; không có kết nối privileged DB.

Mẫu mới: mỗi dòng một sản phẩm, cùng Mã đơn được gom thành một đơn (tối đa 100 SKU khác nhau). Đơn nhiều sản phẩm: sao chép mã dòng đầu xuống các dòng tiếp theo. Chỉ nhập người nhận, địa chỉ và các khoản thanh toán của toàn đơn ở dòng đầu; dòng tiếp theo chỉ nhập mã đơn, sản phẩm, số lượng, đơn giá. Không cộng giảm giá/đặt cọc/phí ship lặp theo sản phẩm. Marker ẩn `_orca_sheet_version=3` phân biệt cấu trúc gom dòng; `_orca_payment_version=2` giữ nghĩa thanh toán hiện hành. Mẫu cũ ba sản phẩm vẫn đọc được với một dòng mỗi mã, không âm thầm gom các dòng legacy trùng mã.

WF seller dùng Schedule Trigger mỗi phút → Google Sheets Get Row(s), đọc toàn bộ dòng trước khi gom theo Mã đơn. Không lọc `Gửi đơn = Có` ở node đọc vì sẽ bỏ mất sản phẩm tiếp theo giữ Không. Điền hết sản phẩm rồi chỉ chọn Có ở dòng đầu; cả nhóm được validate trước khi gửi một request. Một dòng lỗi hoặc thông tin đơn mâu thuẫn thì không gửi đơn. Bind cùng Google Sheets OAuth2 vào bước đọc và update; thay spreadsheet/sheet ID ở cả hai, cùng seller key với nguồn dữ liệu. Không cần Google Sheets Trigger credential. Mỗi seller chỉ bật một bản workflow cho một bảng.

Update từng dòng sản phẩm bằng `row_number` do node đọc cấp, ghi cùng tham chiếu/trạng thái/thông báo với RAW, không ghi đè mã đơn hoặc dữ liệu nhập. Không sắp xếp/di chuyển/xóa dòng khi đang gửi. Nhóm có dòng đã nhận tham chiếu được bỏ qua, tránh thêm sản phẩm vào đơn đã tiếp nhận. Lỗi mapping/API đặt `Gửi đơn = Không` ở cả nhóm; sửa lỗi rồi chọn Có ở dòng đầu, giữ nguyên mã. Idempotency key vẫn là `sheet.<Mã đơn>`; thứ tự SKU được chuẩn hóa để thử lại không đổi payload khi đảo các dòng sản phẩm tiếp theo. WF kỹ thuật cũ vẫn giữ Google Sheets Trigger riêng để tương thích.

Các dòng dưới đây mô tả workflow kỹ thuật cũ orca-wf02-google-sheets.json để tương thích với tích hợp trước; không dùng mẫu JSON đó làm hướng dẫn nhập liệu cho seller mới.

Exports mới, inactive và không chứa credential thật:

- `orca-wf01-storefront.json`: authenticated webhook → validate/map order → public ingest → trả kết quả API thực tế. Path `orca/mockchannel/orders`. Storefront dùng `/webhook/orca/mockchannel/orders` sau activate; khi editor đang listen test event dùng `/webhook-test/...`.
- `orca-wf02-google-sheets.json`: poll mỗi phút cho row mới → validate/map → ingest → update processing reference theo `rowId`.

Tạo và bind trên instance n8n của môi trường demo:

1. **HTTP Header Auth**, tên `ORCA Seller Order API Key`, header `X-Api-Key`, value là key `orders:write` của seller đang ACTIVE. Cả hai HTTP ingest nodes dùng credential này. Local Compose API URL: `http://api:3000/api/v1/ingest/orders`; host Windows API: `http://host.docker.internal:3000/api/v1/ingest/orders`.
2. **HTTP Header Auth**, tên `ORCA Mockchannel Header`, header `X-Mockchannel-Token`, value random 16+ ký tự, trùng server mockchannel. Bind vào webhook WF-01.
3. Google Sheets **Trigger OAuth2** và **Google Sheets OAuth2** credentials, có quyền trên cùng spreadsheet thử nghiệm. Bind trigger và update node WF-02. Thay `REPLACE_WITH_TEST_SPREADSHEET_ID` ở cả hai nodes; tab tên `Orders`.
4. Headers gồm 13 cột XLSX trong `docs/SPRINT4_ORDER_INTAKE_HANDOFF.md`, cộng `ready`, `orcaOrderId`, `orcaStatus`, `orcaError`. Định dạng input là Plain text trước khi nhập, đặc biệt điện thoại/mã vùng/tiền. `items` là text JSON, qty bên trong JSON là số nguyên. `ready` đúng `YES`, `orcaOrderId` trống. `rowId` duy nhất và không đổi qua retries.
5. Refresh column schema nếu editor yêu cầu; Update Row chỉ map `rowId`, `orcaOrderId`, `orcaStatus`, `orcaError`, match `rowId`, format RAW. Không append/ghi đè input.
6. Execute trên dữ liệu synthetic thuộc seller thử nghiệm rồi activate. Row Added xử lý row mới; rows phải đầy đủ và ready ngay khi thêm. Row edit không kích hoạt lại trigger này.

Chỉ API 202 với `RECEIVED` và UUID thật mới ghi `orcaOrderId`. Mapping lỗi ghi `REJECTED`; timeout/5xx/response bất thường ghi `RETRY_REQUIRED`, không giả reference. Transport retry tối đa 3 lần với cùng key; 4xx/5xx được map thành lỗi.

Nếu Sheets update thất bại sau core acceptance, retry failed execution với nguyên input/rowId; core trả reference cũ. Rows bị reject hoặc `RETRY_REQUIRED` phải execute lại mapping/ingest với input đã sửa bằng editor hoặc retry execution thích hợp. Row Added không tự bắt row edit. Không đổi reference khi kết quả nhận đơn chưa rõ; một order mới dùng rowId mới.

Workflow settings không lưu success/error/manual execution payload. Credential ở credential store n8n; Code nodes không log PII. Import exports không chứng minh Google OAuth/writeback đã chạy.

Regenerate và kiểm tra:

```bash
node infrastructure/n8n/build-order-workflows.mjs
node --test infrastructure/n8n/order-workflows.test.mjs
node --test infrastructure/n8n/seller-sheet-grouping.test.mjs
```

Generator dùng mapping functions chung với tests và Prettier cho output ổn định. Workflows chỉ gọi public APIs, không nhận DB credential; core không phụ thuộc n8n. Storefront setup ở `../mockchannel/README.md`.

## Import validation và outage

Import trong container dùng một lần, không có mạng:

```bash
docker run --rm --network none -v "$PWD/infrastructure/n8n/workflows:/workflows:ro" \
  --entrypoint n8n docker.n8n.io/n8nio/n8n:2.38.7 \
  import:workflow --separate --input=/workflows
```

Import chứng minh JSON hợp lệ trên runtime, không chứng minh HTTP execution. Để smoke end-to-end,
chạy API, login seller, bind credential và execute hai workflows. Dừng n8n:

```bash
docker compose -f infrastructure/docker/docker-compose.yml stop n8n
```

API vẫn login/đọc tồn bình thường; repository integration tests cũng chạy mà không có n8n.
Flow intake → handover phụ thuộc các story core khác; không lấy smoke đọc tồn làm bằng chứng
acceptance toàn bộ NFR-15.

## WF06 runtime regression tests

Chạy runtime n8n thật trong container dùng một lần, không có mạng ngoài. Fixture chỉ thay schedule
bằng manual trigger và đổi URLs sang loopback; các business nodes, expressions, credentials references
và connections lấy trực tiếp từ workflow export. HTTP API, Zalo gateway và SMTP đều dùng dữ liệu giả.

```bash
docker run --rm --network none -v "$PWD/infrastructure/n8n:/fixture:ro" \
  --entrypoint node docker.n8n.io/n8nio/n8n:2.38.7 \
  --test /fixture/tests/inventory-digest.runtime.spec.mjs
```

Suite execute cả ba exports, kiểm tra health/read credentials, nhiều digest EMAIL/ZALO không lẫn item,
replay không gửi lại, mất response claim, provider nhận rồi mất response, SMTP từ chối recipient,
retry ghi outcome và authentication/empty list.
Test không gửi email/Zalo thật và không dùng backend database credentials. Kết quả này xác minh
workflow orchestration; cần credentials/gateway đúng môi trường để xác minh delivery ngoài hệ thống.

Nguồn runtime: [n8n import/export](https://docs.n8n.io/workflows/export-import/),
[HTTP credentials](https://docs.n8n.io/integrations/builtin/credentials/httprequest/),
[Docker setup](https://docs.n8n.io/hosting/installation/docker/).

### Payment update — 09/10/2026

Current ORCA intake contract separates outstanding goods COD from outstanding buyer shipping. The recipient collection total is their sum when the buyer pays shipping; seller-paid shipping must have zero customer fee. This is not the carrier tariff charged to the seller. New seller templates auto-total goods when the COD cell is blank (Google may omit blank cells altogether); explicit 0 means goods already paid. Old named COD headers are accepted; for older Google sheets, enter 0 explicitly for prepaid orders because omitted empty cells do not identify a template version. The legacy technical workflow mapping remains unchanged.

The storefront offers COD, prepaid goods and partial payment; buyer shipping is conditional. Full allocation/carrier booking/reconciliation is not implemented by the intake feature. Re-import regenerated workflow exports before running updated mappings; importing JSON alone does not verify live OAuth or writeback.

## Payment breakdown — mẫu seller v2

Mẫu mới có bốn cột Giảm giá đơn, Tiền hàng khách đã trả, Phí giao hàng thu khách, Phí giao hàng khách đã trả (VND), cùng marker ẩn `_orca_payment_version=2`. Bỏ trống khoản tiền = 0; ORCA tự tính số còn thu. Khoản đã trả là khai báo seller, chưa phải chứng từ ngân hàng. Workflow nhận object `paymentBreakdown` với đủ bốn decimal string, không loại bỏ snapshot ở mapper storefront. Mẫu seller mới phải đi cùng workflow mới; chạy `node infrastructure/n8n/build-order-workflows.mjs` và import lại JSON khi triển khai. Dòng legacy không có marker vẫn dùng nghĩa COD/phí còn thu cũ; không được tự suy ra đặt cọc. [Quy tắc và kiểm thử](../../docs/SPRINT4_PAYMENT_BREAKDOWN_REVIEW.md).

### Mẫu thu hộ trực tiếp v4 và nâng cấp managed sheet

Mẫu v4 dùng Tổng thu hộ (bắt buộc, nhập 0 nếu đã thanh toán), Giá trị khai báo và Ghi chú giao hàng tùy chọn; không cần đơn giá hay người trả ship. Các mẫu v2/v3 ở trên vẫn được đọc theo nghĩa cũ. Không thay tiêu đề hoặc tự chuyển dữ liệu tiền của bảng cũ sang v4. Owner dùng Cập nhật mẫu nhập đơn trong ORCA để tạo bảng mới và chuyển feed duy nhất của kết nối sang bảng mới. Tài liệu cũ giữ nguyên, ngừng lịch đồng bộ sau chuyển đổi; các lượt xử lý đã bắt đầu trước đó có thể hoàn tất.

Generator đồng thời tạo `packages/orders/src/lib/adapters/seller-sheet-feed.generated.ts`. API-managed setup dùng artifact này, không phụ thuộc `ORCA_N8N_SELLER_WORKFLOW_ID` để chọn mapping. Không cần import lại template trung gian cho managed setup; các feed do operator quản lý riêng vẫn cần triển khai export mới.

## SS-1035 — WF-11 and WF-13

For system-wide delivery, import `orca-wf11-shared-seller-notifications.json`
and `orca-wf13-shared-seller-notifications.json` from `workflows/`. Bind the same
**ORCA Seller Notification Edge** credential to both and configure SMTP once.
The shared schedules discover eligible seller notifications each minute.
See the [shared workflow release and canary steps](../../docs/SS-1035-SELLER-NOTIFICATIONS.md#shared-wf-11-and-wf-13-without-seller-owner-credentials).

Exports: `workflows/orca-wf11-seller-notifications.json` and
`workflows/orca-wf13-seller-notifications.json`. Regenerate with
`node infrastructure/n8n/build-seller-notification-workflows.mjs`.

WF-11 emails scoped invoice/statement PDFs and authenticated review/payment
links; WF-13 emails held/backordered order notices and a still-current 24-hour
follow-up. Both are inactive, use separate webhook HMAC credentials, Owner-only
API credentials and durable single-claim delivery receipts. No Zalo gateway is
claimed. SMTP uncertainty never triggers a blind resend or a financial decision.

Read the [SS-1035 contract, migration-first release order and credential binding](../../docs/SS-1035-SELLER-NOTIFICATIONS.md)
before activation. Unit/contract tests:
`node --test infrastructure/n8n/seller-notification-workflows.test.mjs`.
Actual n8n runtime fixture: `tests/seller-notifications.runtime.spec.mjs`, using
only a loopback API and SMTP sink inside a disposable network-disabled container.
Backend acceptance: `node scripts/run-service-billing-tests.mjs --notifications`.
