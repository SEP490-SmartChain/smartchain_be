# Fixture PACKED và acceptance Sprint 3

Chỉ dùng DB test/demo disposable. Script không đọc `.env`, không gọi booking hãng, không tạo tracking/label,
không thay inventory/reservation/ledger/payment. Dữ liệu đơn và đo đạc có nhãn synthetic-only.

## Chạy fixture

1. Chuẩn bị warehouse PLATFORM active, packer active có WH_STAFF/WH_MANAGER và assignment kho.
2. Tạo CarrierAccount SANDBOX CONNECTED qua API platform (ping-before-save), chọn CarrierService active.
3. Sau khi pull/schema thay đổi, chạy `npm run db:generate`; build scripts bằng `npm run ops:build`.
4. Cấp biến môi trường và chạy `npm run fixture:packed-orders`:

```powershell
$env:NODE_ENV='test'
$env:ALLOW_PACKED_FIXTURE='1'
$env:PACKED_FIXTURE_DATABASE_URL='<owner connection tới loopback/orca_demo hoặc orca_*_test>'
$env:PACKED_FIXTURE_WAREHOUSE_ID='<UUID kho>'
$env:PACKED_FIXTURE_PACKER_ID='<UUID packer>'
$env:PACKED_FIXTURE_CARRIER_ACCOUNT_ID='<UUID account SANDBOX CONNECTED>'
$env:PACKED_FIXTURE_NAMESPACE='p5-packed-v1'
npm run fixture:packed-orders
```

Kết quả là IDs seller/orders/children/account/warehouse, không có credential. Seed 1 đơn một child,
1 đơn ba child (COD 33/33/35 = 101), 1 child PACKED cố ý thiếu PackingRecord để test reject.
Các child hợp lệ có PackingRecord 500g, 20×10×5cm, content verified, packer và thời gian xác nhận.
ID hash ổn định theo namespace và advisory lock bảo vệ chạy đồng thời. Chạy lại giữ nguyên IDs/count.
Namespace mặc định giữ giá trị cũ để cleanup tìm đúng dữ liệu đã seed; có thể chọn namespace khác
qua PACKED_FIXTURE_NAMESPACE. Giữ cùng namespace khi seed lại hoặc cleanup.
Test sai tenant/warehouse/account dùng INSERT bị từ chối; không lưu fixture phá FK.

`npm run fixture:packed-orders -- --cleanup` chỉ dọn dữ liệu chưa chốt trong namespace này.
Nếu đã có shipment, script từ chối với `PACKED_FIXTURE.BOOKING_HISTORY_EXISTS`;
nếu đã có xác nhận đóng gói, từ chối với `PACKED_FIXTURE.PACKING_EVIDENCE_EXISTS`.
Bằng chứng đóng gói và các tham chiếu actor/kho được giữ nguyên. Fixture hoàn chỉnh có bằng chứng
đã chốt nên chạy lại cùng namespace để tái sử dụng, hoặc dùng DB disposable mới cho lần test mới.
Integration suite chỉ đóng kết nối khi teardown; runner hủy cả DB/container test riêng khi kết thúc.
Không tắt trigger, không xóa bằng chứng và không dùng cleanup trên DB làm việc chung.

## Dựng acceptance riêng

PostgreSQL 16 và Redis 7; bind loopback cổng 15436/16379, DB trống tên `orca_sprint3_test`.
Trên DB đó: `npx prisma migrate deploy --schema=packages/db/prisma/schema.prisma`, chạy
`scripts/sql/00-rls-bootstrap.sql` bằng psql, rồi `ALTER ROLE app_user` và `orca_worker_app`
`WITH LOGIN PASSWORD 'change_me_local_only'`. Không làm các bước này trên database có dữ liệu dự án.

```powershell
$env:AUTH_TEST_OWNER_URL='postgresql://postgres:orca_test_only@127.0.0.1:15436/orca_sprint3_test'
$env:AUTH_TEST_APP_URL='postgresql://app_user:change_me_local_only@127.0.0.1:15436/orca_sprint3_test'
$env:AUTH_TEST_WORKER_URL='postgresql://orca_worker_app:change_me_local_only@127.0.0.1:15436/orca_sprint3_test'
$env:FANOUT_TEST_REDIS_URL='redis://127.0.0.1:16379'
$env:NX_NATIVE_FILE_CACHE_DIRECTORY="$PWD/.nx/native"
$env:NX_DAEMON='false'
$env:FANOUT_POLLER_ENABLED='false'
```

Tạo self-signed certificate ngắn hạn có SAN `IP:127.0.0.1,DNS:localhost` bằng OpenSSL trong
`.nx/cache/https/`. Không commit key. Trước khởi động Node/Jest:

```powershell
$env:FANOUT_TEST_TLS_CERT="$PWD/.nx/cache/https/cert.pem"
$env:FANOUT_TEST_TLS_KEY="$PWD/.nx/cache/https/key.pem"
$env:NODE_EXTRA_CA_CERTS=$env:FANOUT_TEST_TLS_CERT
npm exec nx -- run-many -t test -p shared fanout catalog api --runInBand --parallel=2
npm run check:local
npm run ops:build
```

Không tắt TLS verification. Test inject URL guard cho local receiver ở `*.spec.ts`;
production transport vẫn dùng guard chuẩn. HTTPS test kiểm chữ ký raw body, header ID, body tamper,
503 → timeout → ACK, mất job và replay với cùng delivery/event. Test DB dùng role worker thật.
Gates không có biến acceptance sẽ skip integration; phải cấp đủ các biến trên để nghiệm thu DB/Redis/HTTPS.
Trên Windows cần Git Bash trên PATH cho check:local. Dừng/xóa đúng container disposable sau acceptance.
