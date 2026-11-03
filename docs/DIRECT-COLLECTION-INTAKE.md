# Nhập đơn bằng tổng thu hộ

Ngày 19/10/2026. Thay đổi được người dùng yêu cầu sau khi trao đổi góp ý mentor.
Phạm vi UC-66/67/69: seller khai báo hàng cần giao, người nhận và tổng cần thu;
ORCA quản lý giá mua carrier, giá bán freight và dịch vụ theo gói riêng.
Đây là cập nhật nghiệp vụ cho intake, không phải xác nhận lại toàn bộ Report 1–3
đang còn mô hình SmartChain cũ tại workspace.

## Hai cách khai báo tiền

API tạo đơn hiện có và friendly channel entry hỗ trợ `collectionAmount`:

```json
{
  "externalOrderCode": "SHOP-001",
  "sourceChannel": "manual",
  "recipientName": "Test receiver",
  "recipientPhone": "0900000000",
  "recipientAddress": "Test address",
  "toProvinceCode": "01",
  "toWardCode": "00001",
  "collectionAmount": "220000",
  "items": [{ "productId": "00000000-0000-4000-8000-000000000001", "qty": 2 }]
}
```

Friendly channel dùng SKU và tên tỉnh/phường như trước. `collectionAmount` là toàn bộ
số tiền yêu cầu hãng thu từ người nhận, gồm tiền giao hàng còn thu khách nếu có.
Nhập `"0"` nếu không thu; thiếu/trống/âm/lẻ VND/vượt giới hạn bị từ chối.
Không kết hợp với `codAmount`, `customerShippingFee`, `shippingFeePayer`,
`paymentBreakdown` hoặc `items.unitPrice`; không âm thầm cộng hoặc bỏ qua tiền.
`declaredValue` và `deliveryNote` là tùy chọn. Các khoản tiền dùng decimal string,
giới hạn hiện hành 999999999999 VND. Ghi chú tối đa 500 ký tự.

Đơn chi tiết/legacy giữ nguyên ý nghĩa merchandise COD, buyer freight và breakdown.
Không đổi hoặc backfill đơn cũ. Form mặc định DIRECT; lựa chọn tính chi tiết giữ giá bán,
giảm giá và các khoản đã trả. Chính sách buyer freight trong cách tính chi tiết được
suy từ khoản thu khách, không phải lựa chọn bên thanh toán cước cho carrier.

## Snapshot và phân bổ khi tách kiện

Trong cùng transaction tiếp nhận, backend đọc SKU active đúng seller và chụp
giá trị khai báo của từng SKU vào `order_items.unit_price` làm trọng số phân bổ.
Giá trị phải nguyên VND, lớn hơn 0; chưa hợp lệ thì báo cập nhật danh mục, không
thay bằng giá 0 hoặc giá bán giả. `total_amount` của DIRECT là tổng trọng số này,
không là doanh thu. Tổng khai giá mặc định bằng tổng này; seller có thể khai báo
tổng giá trị riêng theo chính sách.

`orders.collection_mode = DIRECT` phân biệt ý nghĩa với giá bán legacy. API Owner
trả marker; màn hình chi tiết ghi rõ giá trị phân bổ không phải giá bán và không
suy ra giảm giá/tiền trả trước. Staff không nhận marker hay các field tiền.

DIRECT lưu tổng thu hộ vào `cod_amount`, buyer freight riêng bằng 0 và payer SENDER.
Do đó booking hiện có chuyển đúng tổng một lần, không cộng tiền ship lần hai.
Khi tách đơn, tổng thu hộ được phân bổ theo trọng số SKU đã chụp bằng quy tắc bảo toàn
tổng hiện có. DIRECT không biết phần nào là buyer freight để dồn riêng vào kiện đầu
như breakdown legacy. Đây là khác biệt được ghi nhận với BR-54; không tự đoán phần ship.
Chưa tuyên bố kiểm thử đầu cuối allocation/packing/carrier từ kiểm thử intake.

Hash idempotency gồm collection và ghi chú, không gồm giá trị catalog thay đổi sau này.
Retry cùng nội dung trả đơn đã lưu trước khi đọc catalog; không reprice đơn đã nhận.
Migration bổ sung CHECK để DIRECT không có buyer freight hoặc breakdown trộn lẫn.

## Excel và Google Sheets

Download Excel mặc định là tab `Nhap don`; Google Sheets mới là `Orders`, version 4.
Mỗi dòng một sản phẩm, cùng mã thành một đơn. Tổng thu hộ, khai giá, ghi chú và người nhận
ở dòng đầu. Mẫu tạo sẵn mã riêng; giữ mã khi thử lại. Tối đa 100 dòng sản phẩm cho Excel.
Ô công thức không được dùng làm input tiền. Các ô trạng thái/tham chiếu chỉ là kết quả,
không được tin khi upload XLSX. Chọn Gửi đơn ở dòng đầu sau khi hoàn tất nhóm.

Excel chi tiết tùy chọn: `GET /api/v1/orders/import-template?detailed=true`.
Mẫu cũ và Google Sheets v3 giữ đường parse/mapping riêng để tương thích.
Không tự sửa bảng Google đang dùng hoặc workflow active trên instance.

## Giá và gói

Seller không chọn bên trả cước carrier khi tạo đơn. Adapter hiện có duy trì sender-paid;
ORCA tính cước bán theo hợp đồng và số đo sau PACKED. Giá mua carrier, giá bán seller,
tiền thu hộ và lượt gói là các khoản riêng. UI nhập đơn và quota có giải thích.
Không thay bảng giá, quyền lợi hợp đồng, thời điểm ghi nhận lượt hay tự nối producer
billing còn thiếu như side effect. Các hành vi quota/cancel chưa hoàn thiện vẫn theo
phạm vi và giới hạn trong SS-999-SERVICE-BILLING.md.

## Triển khai

1. Review và triển khai migration `20261019100000_direct_order_collection` theo quy trình dự án.
   Không chạy migration/query vào database dự án trong phiên phát triển này.
2. Generate Prisma, triển khai BE trước FE. Đơn cũ giữ marker NULL và nghĩa cũ.
3. Tạo lại exports bằng `node infrastructure/n8n/build-order-workflows.mjs`, reimport
   workflow template/feed theo quy trình vận hành để nhận v4. Không đổi credential.
4. Bảng Google đã kết nối tiếp tục dùng phiên bản hiện có. Nếu chuyển mẫu, phải quản lý
   riêng việc thay cấu trúc và feed, giữ mã/tham chiếu lịch sử; không bấm tạo bảng để
   giả định connection cũ được migrate.
5. Nghiệm thu một đơn thu hộ, một đơn 0đ, nhiều SKU, retry và tách kiện trên môi trường
   triển khai. Test thành phần/disposable DB không chứng minh feed live đã cập nhật.
