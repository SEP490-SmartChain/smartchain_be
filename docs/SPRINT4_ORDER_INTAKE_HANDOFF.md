# Bàn giao Sprint 4 — đơn bán hàng và tích hợp n8n

Nhánh BE: `feat/SS-1168-manual-order-import`, tạo từ `origin/develop` đã cập nhật (`b99ac9e`).
Nhánh FE: `feat/SS-1171-seller-orders`, tạo từ `origin/develop` đã cập nhật (`a16e4bd`).

## Tài liệu tham khảo và phạm vi công việc

Các yêu cầu đã được đọc bằng profile Chrome hiện tại:

- [Sprint 4 / SS-1168](https://fpt-team-xpwchw4o.atlassian.net/browse/SS-1168): nhập đơn thủ công, import Excel, danh sách/chi tiết đơn của người bán và kiểm thử (SS-1170/1171/1172).
- [SS-1173](https://fpt-team-xpwchw4o.atlassian.net/browse/SS-1173): website đặt hàng mẫu, Google Sheets, xuất workflow JSON, tài liệu API và kiểm thử (SS-1174–1178).
- [SRS](https://docs.google.com/document/d/1qfLpKXolHMcxz-vMv64Yf-Cq5-bFVvfR/edit): UC-66–69; giữ nguyên mã tham chiếu khi thử lại, kiểm tra từng dòng và ghi mã tham chiếu xử lý trở lại nguồn dữ liệu.
- [SDD](https://docs.google.com/document/d/1XA0x9hvoaqkA6VvvXUZ9wq-3CLZZxBLG/edit): n8n làm nhiệm vụ kết nối hệ thống bên ngoài; phần xử lý đơn cốt lõi vẫn chạy khi không có n8n.

SS-1169 yêu cầu mockup trên Figma. Giao diện FE đã được triển khai, nhưng chưa đưa mockup lên Figma vì chưa có file đích. Để chạy demo WF-02 thật, người cấu hình cần kết nối Google OAuth và chọn bảng tính thử nghiệm. Các workflow được xuất ở trạng thái chưa kích hoạt; thông tin xác thực trong file chỉ là giá trị giữ chỗ, cần thay bằng cấu hình thật. Trạng thái task trên Jira chưa được thay đổi.

## API và phân quyền

Các đường dẫn dưới đây đều có tiền tố `/api` của ứng dụng. Ví dụ, đường dẫn đầy đủ của danh sách đơn là `/api/v1/orders`. Phản hồi dùng cấu trúc chung hiện có của hệ thống. Swagger mô tả cấu trúc dữ liệu đơn hàng, tham số lọc, cách tải file lên và các phản hồi lỗi.

| Phương thức/đường dẫn                 | Người được sử dụng                            | Chức năng                                                                                                                                                                                 |
| ------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/orders`                      | Seller Owner/Staff                            | Chỉ xem đơn thuộc người bán hiện tại. Tìm theo mã đơn q, lọc theo trạng thái, kênh bán và khoảng ngày `from`/`to` dạng ISO. Phân trang bằng `cursor` UUID; `limit` từ 1–100, mặc định 50. |
| `GET /v1/orders/:id`                  | Seller Owner/Staff                            | Xem sản phẩm, đơn con, thông tin tóm tắt kiện hàng, mã vận đơn/trạng thái và lịch sử trạng thái.                                                                                          |
| `POST /v1/orders`                     | Seller Owner                                  | Nhập đơn thủ công qua cùng cấu trúc dữ liệu và luồng lưu đơn của API tiếp nhận công khai. Bắt buộc có `X-Idempotency-Key`; trả HTTP 202 với `orderId` dạng UUID và trạng thái `RECEIVED`. |
| `GET /v1/orders/import-template`      | Seller Owner                                  | Tải mẫu Excel qua dữ liệu `{fileName: 'orca-orders.xlsx', contentBase64}`.                                                                                                                |
| `GET /v1/orders/locations`            | Seller Owner                                  | Danh mục tên tỉnh/phường để chọn.                                                                                                                                                         |
| `GET /v1/orders/sheet-template`       | Seller Owner                                  | Mẫu Google Sheets với danh mục riêng và mã đơn tự tạo.                                                                                                                                    |
| `POST /v1/orders/import-preview`      | Seller Owner                                  | Kiểm tra Excel, chưa tạo đơn.                                                                                                                                                             |
| `GET /v1/ingest/orders/entry-options` | API key orders:write                          | Tên sản phẩm/địa chỉ, không có giá/tồn kho hoặc credentials.                                                                                                                              |
| `POST /v1/ingest/orders/entry`        | API key orders:write                          | SKU/tên địa chỉ qua cùng pipeline lưu đơn.                                                                                                                                                |
| `POST /v1/orders/import`              | Seller Owner                                  | Gửi file bằng multipart, trường tên `file`. Trả mã đơn cho dòng được nhận, mã lỗi cho dòng bị từ chối và số lượng từng loại; HTTP 200 sau khi xử lý.                                      |
| `POST /v1/ingest/orders`              | API key của người bán có quyền `orders:write` | API công khai hiện có, dùng header `X-Api-Key` và `X-Idempotency-Key`; n8n gọi API này.                                                                                                   |

Hệ thống xác định người bán (`tenant`) từ thông tin đăng nhập đã xác thực và ngữ cảnh truy cập database, không lấy từ dữ liệu người dùng gửi lên. Phản hồi cho Staff không chứa thông tin cá nhân người nhận hoặc các trường tiền, kể cả đơn giá sản phẩm và COD của đơn con. Các vai trò vận hành nền tảng không được dùng nhóm API dành cho người bán này.

SKU phải thuộc đúng người bán, đang hoạt động và có trọng lượng/kích thước lớn hơn 0. Luồng tiếp nhận đơn cốt lõi vẫn là nơi kiểm tra trạng thái kích hoạt của người bán và tính hợp lệ của mã tỉnh/phường.

Ví dụ API dành cho người phát triển tích hợp. UI của seller tự dựng dữ liệu này từ tên được chọn; seller không phải nhập UUID/mã địa chỉ. Khi test API trực tiếp, dùng dữ liệu hợp lệ của seller đã xác thực:

```json
{
  "externalOrderCode": "web-0001",
  "sourceChannel": "mockchannel",
  "recipientName": "Demo receiver",
  "recipientPhone": "0900000000",
  "recipientAddress": "Demo address",
  "toProvinceCode": "01",
  "toWardCode": "00001",
  "codAmount": "100000",
  "declaredValue": "100000",
  "customerShippingFee": "0",
  "shippingFeePayer": "SENDER",
  "items": [{ "productId": "11111111-1111-4111-8111-111111111111", "qty": 1, "unitPrice": "100000" }]
}
```

Nếu chưa rõ hệ thống đã nhận đơn hay chưa, hãy gửi lại với cùng `X-Idempotency-Key` và giữ nguyên nội dung. Cơ chế này giúp thử lại mà không tạo đơn trùng. Nếu thay đổi nội dung nhưng giữ nguyên key, hệ thống trả lỗi xung đột; chỉ tạo key mới cho một đơn mới.

`RECEIVED` nghĩa là đơn đã được lưu chắc chắn và đang chờ xử lý chuẩn hóa ở bước nền tiếp theo; chưa có nghĩa là giao hàng thành công. Thành phần kiểm tra điều kiện nhận đơn liên quan đến billing vẫn giữ cách triển khai hiện tại của repository. Phần thay đổi này chưa triển khai nghiệp vụ quyết toán thanh toán.

## Cách dùng dành cho seller — cập nhật UX ngày 09/10/2026

Seller chỉ cần hiểu đơn của cửa hàng, người nhận, sản phẩm, số lượng và giá. Không cần rowId, UUID, mã tỉnh/phường hoặc JSON. Phạm vi rà soát là toàn bộ feature tiếp nhận/theo dõi đơn Sprint 4 (SS-1168–1178); các module vận hành kho, đối soát và quản trị khác giữ phạm vi riêng.

### Tạo đơn trên ORCA

1. Đăng nhập Seller Owner của seller đang hoạt động, mở Đơn bán hàng → Tạo đơn.
2. Điền người nhận và số điện thoại 10 chữ số bắt đầu bằng 0. Chọn tỉnh/thành phố rồi phường/xã; đổi tỉnh sẽ xóa lựa chọn phường cũ. Chỉ nhập số nhà/tên đường ở ô địa chỉ.
3. Tìm sản phẩm theo tên/SKU, chọn sản phẩm và nhập số lượng/đơn giá. Danh mục trống có hướng dẫn thêm sản phẩm; tải danh mục lỗi có nút thử lại.
4. Chọn thanh toán khi nhận hàng, đã thanh toán tiền hàng hoặc thu phần còn lại. Khi nhận hàng, tiền hàng tự cộng từ sản phẩm; đã thanh toán thì tiền hàng cần thu là 0; thu phần còn lại cho phép nhập số tiền sau đặt cọc/giảm giá. Chọn Shop miễn phí giao hàng hoặc Khách trả phí giao hàng; chỉ trường hợp khách trả mới hiện ô phí ship còn phải thu. Tổng người nhận phải trả khi giao luôn hiện rõ. Giá trị hàng bỏ trống tự tính từ các sản phẩm. Mã đơn của cửa hàng không bắt buộc: ORCA tự tạo mã đọc được. Không phải chọn kho/hãng vận chuyển.
5. Gửi đơn. Đã tiếp nhận nghĩa là đang chờ core xử lý, chưa đồng nghĩa giao thành công. Dùng Xem đơn để theo dõi; kết quả không bắt người dùng đọc UUID.

### Excel tiếng Việt

Tải mẫu mới trong ORCA. Workbook có Don hang, Huong dan, San pham, Dia chi; danh mục sản phẩm thuộc seller đang đăng nhập. Sheet Don hang có 14 cột người dùng điền:

Mã đơn (không bắt buộc); Tên người nhận; Số điện thoại; Số nhà, tên đường; Tỉnh/Thành phố; Phường/Xã; Sản phẩm; Số lượng; Đơn giá (VND); Tiền hàng còn phải thu (VND); Giá trị hàng (VND); Phí ship còn phải thu khách (VND); Người trả phí giao hàng; Kênh bán hàng.

- Chọn tên tỉnh/phường và sản phẩm từ danh sách trong ô. Sản phẩm hiển thị SKU — tên. Có thể dùng SKU thật trực tiếp, không phải nhập JSON.
- Mỗi dòng một sản phẩm. Nhiều sản phẩm cùng một đơn dùng cùng Mã đơn; điền người nhận/thông tin giao hàng ở dòng đầu, các dòng sau có thể để trống thông tin chung. Các giá trị được điền lại phải nhất quán. Cả đơn được nhận hoặc từ chối cùng nhau.
- Đơn một sản phẩm có thể để trống Mã đơn: tham chiếu ẩn đã tạo sẵn trong mẫu giữ định danh khi thử lại. Không sửa/xóa cột ẩn. Muốn đơn mới, dùng dòng trống mới; không sao chép cả dòng có tham chiếu ẩn.
- Số lượng và tiền là số nguyên không âm; số lượng tối thiểu 1. Điện thoại/mã đơn là văn bản. Trong mẫu mới, tiền hàng còn phải thu để trống sẽ tự cộng toàn bộ sản phẩm của đơn; nhập 0 nếu đã thanh toán tiền hàng. Phí ship trống là 0; giá trị hàng trống tự tính. Chỉ nhập tiền chung ở dòng đầu của đơn nhiều sản phẩm. Mẫu tiếng Việt cũ có tiêu đề Tiền thu hộ (VND) vẫn giữ quy tắc ô trống là 0 để tránh thay đổi đơn cũ.
- Bấm Kiểm tra dữ liệu trước: kết quả chỉ kiểm tra ô, tên địa chỉ, cấu trúc đơn và SKU, chưa ghi đơn. Xem số dòng Excel, mã đơn và hướng dẫn sửa; sau đó bấm Tạo đơn hợp lệ. Khi tạo, core kiểm tra lại dịch vụ seller và sản phẩm đang hoạt động. Đơn không hợp lệ không được tạo một phần.
- Tối đa 100 dòng sản phẩm, 1 MiB; không dùng công thức, hyperlink hoặc ô có đối tượng. Giới hạn ZIP sau giải nén vẫn được giữ. Danh mục mẫu tối đa 5.000 sản phẩm đang hoạt động.
- Nhập lại cùng file trả đơn đã tiếp nhận. Giữ mã/tham chiếu khi thử lại; sửa payload của đơn đã nhận sẽ báo xung đột. File kỹ thuật cũ một sheet Orders/13 cột vẫn được hỗ trợ cho tích hợp đã có, không còn là mẫu mặc định cho seller.

### Google Sheets và cửa hàng mẫu

Nút Tải mẫu Google Sheets cung cấp workbook riêng cho bảng đã kết nối ORCA: sheet Orders, mỗi dòng một đơn, tối đa ba sản phẩm với cột SKU/tên, số lượng, đơn giá tách riêng. Mã đơn được tạo sẵn; seller chuyển Gửi đơn từ Không sang Có khi nhập đủ. Workflow orca-wf02-seller-sheet dùng SKU/tên địa chỉ qua API /entry, tự tạo JSON và ghi Trạng thái ORCA/Thông báo; tham chiếu kỹ thuật được ẩn. API vẫn xác minh địa chỉ và SKU nếu Google không giữ dropdown phụ thuộc của Excel.

Quản trị viên cần gắn Google OAuth và seller API key trước. Không yêu cầu seller tự cấu hình credentials hoặc viết JSON. Workflow chỉ theo dõi cột Gửi đơn để các cột kết quả không tự kích hoạt lại. Khi chưa xác nhận hoặc cần sửa, giữ mã đơn, sửa dữ liệu rồi chuyển Không → Có. Không đổi mã khi kết quả tiếp nhận còn chưa rõ.

Mockchannel tải tên sản phẩm/địa chỉ từ /entry-options bằng API key lưu ở server; người dùng chọn tên, không điền mã. Server và n8n phải dùng key của cùng seller. Mã đơn/giá trị hàng tự tạo/tính khi trống. Thiếu danh mục thì form dừng và hướng dẫn người quản trị cấu hình.

### Tìm và theo dõi đơn

Danh sách có tìm theo mã đơn, trạng thái, nguồn đơn, khoảng ngày, xóa bộ lọc và phân trang. Chi tiết hiển thị tên sản phẩm/SKU, tên kho, số thứ tự đơn con/kiện, mã vận đơn và lịch sử bằng ngôn ngữ dễ hiểu. Dữ liệu kho chưa có hiển thị đang chờ, không đưa UUID thay tên. Owner thấy người nhận/số tiền; Staff chỉ xem phần được phép. Scope thay đổi sẽ xóa bản nháp/kết quả và hủy request cũ.

## Thay đổi database

Triển khai các migration theo quy trình hiện có. Nếu tạo role database mới cho ứng dụng, tiếp tục chạy bước khởi tạo RLS theo tài liệu. RLS là cơ chế giới hạn quyền truy cập từng dòng dữ liệu. Không cấp cho worker quyền truy cập các bảng kho hoặc danh mục sản phẩm.

- `20261008010000_restore_order_intake_scopes`: khôi phục các nhánh quyền giới hạn dành cho `CHANNEL` và worker chuẩn hóa đơn. Các nhánh này bị mất khi migration sau đó trên develop thay thế hàm kiểm tra quyền. Quy tắc quyền của kho vẫn được giữ lại.
- `20261008011000_outbox_warehouse_evidence_dependency`: chuyển phần kiểm tra bằng chứng của sự kiện kho sang hàm trả về đúng/sai có phạm vi kiểm soát, sử dụng `SECURITY DEFINER`. Nếu để truy vấn con trực tiếp trong policy, PostgreSQL vẫn kiểm tra quyền đọc bảng kho ngay cả với sự kiện đơn hàng không liên quan, khiến worker bị chặn. Quyền thực thi của `PUBLIC` đã bị thu hồi; chỉ các role ứng dụng được cho phép mới có quyền chạy hàm.

Tests chạy trên database PostgreSQL local riêng có tên kết thúc bằng `_test`, dùng hai kết nối app/worker với quyền hạn chế. Database thử nghiệm được tạo để kiểm tra rồi dọn đi. Chưa áp dụng migration vào database hiện có của dự án.

## Các bước kiểm tra và chạy demo

1. Áp dụng migration và bước khởi tạo quyền vào database phát triển đã chọn. Chạy API và worker như bình thường. Đăng nhập bằng Seller Owner đang hoạt động, chuẩn bị sản phẩm đang hoạt động và danh mục địa chỉ để chọn.
2. Mở màn hình Đơn bán hàng, tạo một đơn thủ công, mở chi tiết và kiểm tra lịch sử trạng thái ban đầu. Thử gửi lại một yêu cầu chưa rõ kết quả với cùng key.
3. Tải file mẫu, nhập các dòng sản phẩm bằng cột tiếng Việt, dùng SKU thật thuộc người bán hiện tại. Kiểm tra dữ liệu rồi xác nhận tạo đơn, lọc theo kênh và kiểm tra đủ các mã đơn. Import lại nguyên file; các mã đơn phải giống lần trước.
4. Thử số điện thoại sai, SKU của người bán khác, tham chiếu ẩn bị sao chép và ô chứa công thức. Kiểm tra mã lỗi từng dòng. Đăng nhập bằng Staff: được xem danh sách/chi tiết nhưng không có thao tác tạo/import, thông tin cá nhân người nhận hoặc số tiền.
5. Làm theo `infrastructure/n8n/README.md` và `infrastructure/mockchannel/README.md` để cấu hình WF-01/02. Chỉ ghi dữ liệu vào tài khoản người bán thử nghiệm và Google Sheet thử nghiệm đã chọn.
6. Dừng n8n rồi thử tạo đơn thủ công/import trực tiếp. Phần tiếp nhận đơn, danh sách và chi tiết vẫn phải hoạt động. Website mẫu phải báo lỗi kèm hướng dẫn thử lại khi n8n không chạy, không tự tạo mã tham chiếu giả.

Các tests tự động bao gồm: RLS và chống tạo trùng trên PostgreSQL thật; gửi lại đơn thủ công đồng thời; import rồi nhập lại 50 dòng; giới hạn quyền Staff, cách ly dữ liệu giữa người bán và chặn tài khoản bị khóa; phân quyền HTTP, tải file lên và cấu trúc Swagger; các Code node chuyển đổi dữ liệu bảng tính; việc gửi đơn từ mockchannel và xử lý khi n8n không hoạt động; cấu trúc API và phạm vi phiên đăng nhập trên FE.

Kiểm tra import workflow chỉ xác nhận file workflow có thể được n8n đọc. Việc này chưa chứng minh kết nối Google OAuth và chạy trên Google Sheet thật đã thành công.

Kết quả nền trước đợt tối ưu UX (kết quả mới xem tài liệu review liên kết cuối file):

- BE đã qua các bước tương đương `check:local` trên 19 projects. Các bước được chạy bằng Node trên Windows vì lệnh bash mặc định trỏ sang WSL chưa có Node.
- Đã áp dụng thành công migration và khởi tạo quyền trên database mới hoàn toàn. Cả hai script SQL kiểm tra hồi quy hiện có đều qua.
- Sau cập nhật nhập mã SKU, tests orders: **26/26**, bao gồm **9/9** tests PostgreSQL với role hạn chế; tests API: **420/420**; tests unit catalog: **92/92**; tests FE: **153/153** đều qua. Các tests tích hợp catalog riêng chưa bật; việc tra mã SKU đã được kiểm tra qua repository catalog thật trong bộ tests orders.
- Đã kiểm tra file 50 dòng dùng mã SKU và nhập lại không tạo thêm đơn; từ chối mã không tồn tại, mã thuộc seller khác, giả mạo phạm vi seller và mã không hoạt động khi tạo đơn mới. Sau cập nhật, lint/build của orders, catalog, API và format BE đều qua.
- FE đã qua kiểm tra kiểu dữ liệu (`typecheck`), quy tắc code (`lint`), định dạng (`format`) và tạo bản build production. Vẫn có các cảnh báo lint và kích thước bundle sẵn có.
- Ảnh giao diện kiểm tra bằng Chrome và mockup SVG có thể chỉnh sửa nằm trong `docs/sprint4` của repository FE. Dữ liệu giao diện này là dữ liệu giả lập để review, chưa thay thế bước nghiệm thu tích hợp Google OAuth thật.

Dependency `uuid` của ExcelJS được cố định ở phiên bản đã vá **11.1.1** bằng cấu hình override chỉ áp dụng cho ExcelJS ([thông báo lỗi bảo mật](https://github.com/advisories/GHSA-w5hq-g745-h8pq)). Tests đọc/ghi Excel và build API đã qua với phiên bản này. Kết quả npm audit cho dependency chạy ứng dụng không còn cảnh báo ExcelJS/uuid.

Vẫn còn ba cảnh báo mức cao đã có trên develop, thuộc chuỗi dependency `nestjs-i18n → chokidar → braces` ([thông báo lỗi bảo mật](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm)). Phần công việc này không dùng `audit fix --force` để hạ phiên bản thư viện i18n hiện có.

## Bằng chứng sau tối ưu UX

Kiểm thử mới bao gồm preview không ghi database, mẫu tiếng Việt/Google Sheets, nhiều dòng sản phẩm trong một đơn, mã đơn tự tạo, địa chỉ theo tên, tra SKU qua role app hạn chế, API key bị thu hồi/giả tenant và tìm theo mã đơn. Google OAuth/Sheet thật và upload Figma vẫn chưa được nghiệm thu; bản xem thử UI dùng dữ liệu giả. Kết quả kiểm thử cuối cùng được ghi trong docs/SPRINT4_SELLER_UX_REVIEW.md.

## Xác minh địa chỉ và thanh toán trên môi trường local — 09/10/2026

Database local `smartchain` đã có migration hiện hành nhưng `admin_divisions` trống. Đã bổ sung **34 tỉnh/thành và 3.321 phường/xã**, theo [danh mục hiện hành của Cục Thống kê](https://danhmuchanhchinh.nso.gov.vn/Default.aspx), truy vấn Cấp Xã đến 09/10/2026. Snapshot ở `scripts/data/vietnam-admin-divisions.json`; checksum phần divisions: `34c21479f6ce200ae54b5f1bd59d67f3a4f308899595eca066351ad178718373`. Tên theo danh mục tại ngày truy vấn, không dùng danh sách 2025 ghi nhớ. Các ID riêng của hãng vận chuyển không nằm trong danh mục này.

Để khởi tạo database phát triển khác, chạy tại BE root:

```bash
node scripts/bootstrap-order-locations.mjs
node scripts/bootstrap-order-locations.mjs --apply
```

Lệnh đầu chỉ báo thay đổi; lệnh sau ghi transaction, kiểm tra hash/count/cấu trúc, chỉ thêm mã thiếu hoặc cập nhật tên. Từ chối database ngoài localhost và NODE_ENV=production; không xóa địa chỉ hoặc thay đổi đơn/tài khoản. Chạy lại sau khi apply: 0 insert, 0 rename. Migrations trên DB local đã tồn tại trước lần kiểm tra này; không chạy reset dữ liệu.

Đối chiếu tên địa chỉ ưu tiên tên Unicode còn dấu, rồi mới so không dấu nếu duy nhất. Điều này tránh nhầm Sơn Hà/Sơn Hạ, Văn Lang/Văn Lăng, Cẩm Giang/Cẩm Giàng. Tên không dấu trùng nhiều địa chỉ bị từ chối để seller chọn đúng.

### Hai khoản tiền và cách dùng form

Theo contract hiện hành trong repo, `codAmount` là **tiền hàng còn phải thu**, `customerShippingFee` là **phí giao hàng còn phải thu khách** khi `shippingFeePayer=RECIPIENT`. Tổng thu người nhận = tiền hàng còn phải thu + phí ship còn phải thu khách. `totalAmount` là tổng giá trị sản phẩm, không phải tổng thu; cước ORCA tính cho seller là nghiệp vụ riêng. API vẫn cần tách hai thành phần để tránh nhầm đối soát; form không cần luôn bắt seller nhập hai ô.

| Tình huống                                            | Tiền hàng cần thu | Phí ship còn cần thu | Tổng khi giao |
| ----------------------------------------------------- | ----------------: | -------------------: | ------------: |
| Hai sản phẩm 100.000, khách chưa trả, trả ship 30.000 |           200.000 |               30.000 |       230.000 |
| Đã trả tiền hàng, còn trả ship                        |                 0 |               30.000 |        30.000 |
| Đặt cọc, còn 75.000 tiền hàng                         |            75.000 |               30.000 |       105.000 |
| Đã trả toàn bộ cả tiền hàng và ship                   |                 0 |                    0 |             0 |

Chọn miễn phí ship trên form xóa khoản phí khỏi payload kể cả trước đó đã nhập phí. Excel/connector từ chối SENDER nhưng phí khách khác 0 để người dùng sửa mâu thuẫn. Tổng vượt giới hạn 12 chữ số bị từ chối trước khi ghi đơn, cả ở preview và API. Mẫu Google Sheets mới tự tính khi ô tiền hàng trống hoặc bị Google bỏ khỏi row JSON; 0 luôn được giữ. Alias tiêu đề cũ vẫn được nhận; bảng cũ nên điền 0 tường minh nếu đã trả, vì Google có thể bỏ hoàn toàn ô trống và không đủ thông tin phân biệt phiên bản.

Đã kiểm tra trên FE `localhost:2324` nối API `localhost:3000` và DB local: đủ 34 tỉnh/thành; Hà Nội 126 phường/xã, Đà Nẵng 94; đổi tỉnh xóa phường cũ. Đã tạo một đơn dữ liệu mẫu `UX-VERIFY-20261009-PAYMENT`: sản phẩm DEMO-TEE × 2, tiền hàng 200.000, ship 30.000, tổng 230.000; API tiếp nhận và chi tiết đơn hiển thị đúng. Đơn này còn trong DB local với trạng thái RECEIVED; chưa chạy worker phân bổ/giao hàng. Ảnh thật ở FE `docs/sprint4/orders-address-verified.png`, `orders-payment-verified.png`, `orders-detail-payment-verified.png`; khác với các ảnh fixture cũ.

### Xung đột nguồn và giới hạn nghiệm thu

Report3 ở thư mục gốc hiện có hash `A612282049DC28B9C0E6244326768816BC7C33F8D8FE9F949C677D479DDC569B`, khác manifest repo. Bản ORCA v3.4 ở Claude outputs mô tả COD đã gồm phí ship và BR-47 không tự chia đơn COD; baseline/convention repo hiện áp dụng COD tiền hàng riêng và tự phân bổ theo BR-16/54. Không tự đổi public contract theo tài liệu ngoài repo. Nhóm cần chốt phiên bản nguồn trước khi hiện thực chia đơn COD và đối soát; build xanh không giải quyết xung đột này.

`AllocationService` còn TODO và `BillingFacade` còn stub. Đã kiểm tra tiếp nhận, validation, quyền, preview/import, retry và UI; chưa chứng minh end-to-end giữ tồn → chia đơn → booking hãng → giao hàng → đối soát. Google OAuth/writeback live và WF-01 qua n8n thật chưa nghiệm thu. Không coi trạng thái RECEIVED là đã phân bổ/giao. Thay đổi local chưa commit/push/deploy lên môi trường chung.

## Cập nhật 09/10: tách giảm giá và các khoản đã trả

[Bàn giao payment breakdown](SPRINT4_PAYMENT_BREAKDOWN_REVIEW.md) thay thế hướng dẫn nhập trực tiếp số còn thu ở form/mẫu mới. Đặt cọc ghi vào tiền hàng đã trả, giảm giá ghi riêng; hệ thống tính COD và phí ship còn thu. Mẫu/API cũ vẫn giữ nghĩa cũ và được phân biệt rõ.
