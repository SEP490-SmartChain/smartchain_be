# Chạy một đơn Mock3PL xuyên suốt tới chi trả

`scripts/run-mock3pl-cash-cycle.mjs` chạy một kiện COD qua đủ 8 bước chỉ bằng HTTP API công khai,
đúng role thật, không SQL, không tắt trigger, không đổi đồng hồ. Bằng chứng là kết quả API và
state file, không phải dữ liệu seed. Nguồn: UC-88/89/90, UC-125/127/137/140/141, UC-130–134/143,
BR-39, BR-60.

| Bước | Actor                       | API                                                                                         | Kiểm tra                                                                    |
| ---- | --------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 0    | Seller, Manager, Staff      | `POST /v1/orders` (COD) → phân bổ → `waves` → `pick-lines/:id/confirm` → `parcels/:id/pack` | Tùy chọn (`--product`, `--ward`): worker tự book Mock3PL, kiện chưa rời kho |
| 1    | Warehouse Staff             | `handover` → `manifests` → ảnh bàn giao (presign/PUT/confirm) → `manifests/:id/sign`        | Chỉ chọn waybill Mock3PL biết; manifest ký                                  |
| 2    | Mock3PL control             | `POST /mock3pl/v1/shipments/:waybill/fast-forward`                                          | Simulator `DELIVERED` (kịch bản HAPPY)                                      |
| 3    | ORCA webhook (đọc bằng Ops) | `GET /v1/shipments/:id`, `/timeline`                                                        | Shipment `DELIVERED` qua webhook ký HMAC, có carrier event                  |
| 4    | Accountant                  | CSV v1 từ `/mock3pl/v1/carriers/:carrier/settlement` → `POST settlement-batches`            | Worker xử lý xong, dòng `AUTO_MATCHED`, không lệch                          |
| 5    | Accountant                  | `complete` (phải bị từ chối) → `remittances`                                                | `REMITTANCE_NOT_VERIFIED` khi chưa có tiền về                               |
| 6    | Accountant                  | `complete`                                                                                  | Đúng 1 `COD_CREDIT` = COD; khóa lại lần hai bị từ chối                      |
| 7    | Worker + Seller Owner       | `payout-monday` (T2 06:00) → `statements` → `confirm` hoặc tự xác nhận T4 00:00             | Bảng kê có dòng trỏ đúng ledger entry COD                                   |
| 8    | Accountant                  | `approve` → `transfer-evidence` → `transfers`                                               | Bảng kê `PAID`, transfer khớp số tiền, có bút toán `PAYOUT`                 |

CSV của simulator chứa mọi kiện đã giao trong scenario; script chỉ upload dòng của waybill vừa
chạy để số tiền chứng từ ngân hàng đúng bằng `net_vnd` của kiện đó. Chứng từ ngân hàng và PDF
chuyển khoản là dữ liệu tổng hợp có nhãn `SYN-` cho môi trường local, không phải giao dịch thật.

## Vì sao chạy ba pha

Lịch tuần do PostgreSQL thực thi: COD ghi có tại `now()` của DB, bảng kê chỉ sinh lúc T2 06:00
(Asia/Ho_Chi_Minh) cho bút toán trước cutoff, duyệt và chuyển khoản từ T4 00:00 và
`confirmed_at <= now()`. Không có cách hợp lệ dồn cả chu kỳ vào một lần chạy, nên script lưu
state ở `.nx/cash-cycle/<runId>.json` (chỉ ID và số tiền, không token) và chạy tiếp theo pha.
Chạy lại cùng pha bỏ qua bước đã xong.

## Điều kiện

- Chỉ chạy trên stack local: URL API và Mock3PL phải là loopback, script từ chối URL khác.
- DB của API đã có toàn bộ migration trong repo, gồm `20261122090000_recon_verified_weekly_payout`
  và các migration `recon_*` sau đó.
- `DISPATCH_CARRIER_TRANSPORT=MOCK3PL` (xem `docs/MOCK3PL-SIMULATION.md`).
- `api`, `worker` và `mock3pl` đang chạy cùng cấu hình `MOCK_CALLBACK_*`; worker phải chạy liên tục
  tới T2 06:00 để sinh bảng kê.
- `mock3pl` chạy với `MOCK_AUTO_TRACKING=false`. Nếu bật, simulator tự chuyển kiện tới `DELIVERED`
  vài giây sau khi book, trước khi kho bàn giao; script dừng với `CASH_CYCLE.MOVED_BEFORE_HANDOVER`.
- `mock3pl` lấy cổng từ `PORT` (mặc định 3100). Khi `.env` có `PORT=3000` cho API, chạy mock3pl với
  `$env:PORT='3100'` để không trùng cổng.
- S3 local (MinIO) cho ảnh bàn giao và PDF chuyển khoản.
- Có kiện COD chờ bàn giao, hoặc dùng bước 0 với một sản phẩm còn hàng trong kho và mã tỉnh/xã nhận.
  Seller phải được nhận đơn mới (không bị khóa nợ, `ORDERS.PAYMENT_REQUIRED`). COD lớn hơn cước.
  Profile Mock3PL của hãng dùng kịch bản giao thành công.
- Seller có hợp đồng (cần cho chứng từ chuyển khoản).

## Chạy

```powershell
$env:CASH_CYCLE_PASSWORD='<mật khẩu tài khoản demo>'
$env:MOCK_CONTROL_TOKEN='<cùng giá trị Mock3PL đang dùng>'
$env:DISPATCH_MOCK3PL_SCENARIO='<scenario API dùng khi book Mock3PL>'
# Tạo kiện COD mới rồi chạy bước 1-6:
node scripts/run-mock3pl-cash-cycle.mjs --phase=settle --warehouse=<warehouseId> --product=<productId> --ward=<provinceCode>:<wardCode>
# Hoặc dùng waybill Mock3PL đang chờ bàn giao:
node scripts/run-mock3pl-cash-cycle.mjs --phase=settle --warehouse=<warehouseId> [--shipment=<shipmentId>]
# Chạy tiếp một lần pha 1 bị dừng (bỏ qua bước đã xong):
node scripts/run-mock3pl-cash-cycle.mjs --phase=settle --run=<runId>
```

Pha 1 in `runId` và thời điểm sinh bảng kê. Sau T2 06:00:

```powershell
node scripts/run-mock3pl-cash-cycle.mjs --phase=statement --run=<runId>
```

Đặt thêm `CASH_CYCLE_OWNER_EMAIL` để Seller Owner xác nhận ngay; không đặt thì bảng kê tự xác nhận
lúc T4 00:00. Từ T4 00:00 tới trước T2 tuần sau:

```powershell
node scripts/run-mock3pl-cash-cycle.mjs --phase=payout --run=<runId>
```

Biến tùy chọn: `CASH_CYCLE_API_URL` (mặc định `http://localhost:3000/api`), `CASH_CYCLE_MOCK3PL_URL`
(`http://localhost:3100/mock3pl`), `CASH_CYCLE_WAREHOUSE_EMAIL` (`whstaff@orca.test`),
`CASH_CYCLE_ACCOUNTANT_EMAIL` (`accountant@orca.test`), `CASH_CYCLE_OPS_EMAIL` (`ops@orca.test`),
`CASH_CYCLE_MANAGER_EMAIL` (`manager@orca.test`), `CASH_CYCLE_SELLER_EMAIL` (`owner@orca.test`),
`CASH_CYCLE_COD_VND` (`150000`). Lỗi in mã `CASH_CYCLE.*` hoặc mã lỗi API,
không in token, mật khẩu hay response đầy đủ.
