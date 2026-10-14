# Rà soát trải nghiệm seller — Sprint 4, 09/10/2026

## Góc nhìn người trả tiền mua ORCA

Tôi cần tạo đơn, tìm lại đơn và biết đơn đang giao đến đâu. Tôi không nên phải đọc Swagger, mở F12, tra UUID, nhớ mã hành chính hoặc viết JSON để nhập dữ liệu của cửa hàng. Phần mềm phải dùng danh mục của tôi, báo lỗi bằng ngôn ngữ dễ hiểu và tránh tạo trùng khi mạng chậm.

Phạm vi review: toàn bộ feature tiếp nhận/theo dõi đơn và các kênh kết nối của Sprint 4 (SS-1168–1178). Không coi đây là nghiệm thu toàn bộ các module ORCA ngoài Sprint 4.

| Điểm trong hành trình   | Vấn đề trước                                       | Cách sử dụng sau thay đổi                                                                                                           |
| ----------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Tạo đơn                 | Phải nhập mã tỉnh/phường và mã đơn                 | Chọn tên tỉnh → phường; đổi tỉnh xóa phường cũ. Mã đơn tự tạo nếu trống.                                                            |
| Chọn sản phẩm           | Dễ nhầm ID kỹ thuật; khó tìm danh mục dài          | Tìm tên/SKU, chọn sản phẩm đang hoạt động; giữ lựa chọn khi đổi từ khóa, có tải thêm.                                               |
| Thu hộ/giá trị hàng     | Ý nghĩa tiền chưa rõ                               | Chọn COD/đã trả/thu phần còn lại; tự cộng tiền hàng, chỉ hiện phí ship khi khách trả; luôn thấy tổng cần thu.                       |
| Excel                   | rowId, mã hành chính, JSON items                   | Cột tiếng Việt, danh sách chọn địa chỉ/sản phẩm, số lượng/đơn giá riêng; tham chiếu nội bộ ẩn.                                      |
| Đơn nhiều sản phẩm      | Mỗi dòng dễ thành một đơn hoặc nhận thiếu sản phẩm | Các dòng cùng mã là một đơn; lỗi một dòng từ chối cả đơn, kết quả liệt kê các dòng Excel liên quan.                                 |
| Kiểm tra trước khi nhập | Chỉ biết lỗi sau khi gửi                           | Kiểm tra dữ liệu chưa ghi đơn, xem dòng cần sửa; xác nhận riêng để tạo các đơn hợp lệ.                                              |
| Thử lại                 | Lo tạo đơn trùng sau timeout                       | Cùng file/mã/tham chiếu và payload trả đơn cũ; payload đã nhận bị thay đổi báo xung đột.                                            |
| Kết quả tiếp nhận       | UUID và trạng thái kỹ thuật khó hiểu               | Mã đơn đọc được, giải thích đang chờ xử lý, nút Xem đơn.                                                                            |
| Tìm đơn                 | Thiếu tìm theo mã                                  | Tìm mã đơn, lọc trạng thái/nguồn/ngày, xóa bộ lọc và phân trang.                                                                    |
| Chi tiết đơn            | ID sản phẩm/kho/kiện và lỗi thô                    | Tên sản phẩm/SKU, tên kho, số thứ tự đơn con/kiện, trạng thái và lý do có bản dịch.                                                 |
| Staff/đổi seller        | Nguy cơ dữ liệu phiên cũ hoặc tài chính            | Staff không có create/import, tiền hoặc PII người nhận; đổi scope xóa bản nháp/kết quả và hủy request cũ.                           |
| Cửa hàng mẫu            | Nhập ID/mã hành chính                              | Danh mục cùng seller tải ở server, chọn tên trên UI; key không ra browser.                                                          |
| Google Sheets           | Seller phải dựng JSON và rowId                     | Mẫu có mã đơn sẵn, ba nhóm sản phẩm với cột thông thường, Gửi đơn Không/Có; connector dựng API payload và ghi trạng thái/hướng dẫn. |
| Lỗi/cấu hình thiếu      | Thông báo kỹ thuật hoặc thành công giả             | Hướng dẫn chọn lại/tải lại/liên hệ cấu hình; chỉ phản hồi thực sự accepted mới ghi tham chiếu.                                      |

## Cách test bằng tài khoản seller

1. Chuẩn bị Seller Owner đang hoạt động, sản phẩm đang hoạt động có cân nặng/kích thước hợp lệ, danh mục tỉnh/phường đúng quan hệ. Dữ liệu phụ thuộc database phát triển đã chọn; tests disposable không tự tạo tài khoản trên database đó.
2. Đơn bán hàng → Tạo đơn: bỏ trống mã đơn/giá trị hàng; chọn địa chỉ và sản phẩm, nhập số lượng/giá, gửi. Kiểm tra mã ORCA và Xem đơn. Đổi tỉnh trước khi gửi: phường cũ phải bị xóa.
3. Nhập Excel → Tải file mẫu: dùng danh mục trong file. Một đơn một sản phẩm để trống mã; đơn nhiều sản phẩm dùng cùng mã ở nhiều dòng, chỉ điền thông tin chung ở dòng đầu. Giữ số điện thoại ở định dạng văn bản.
4. Kiểm tra dữ liệu: chưa có đơn mới. Thử sai điện thoại, địa chỉ không thuộc tỉnh, SKU ngoài seller, số lượng 0, công thức Excel và thông tin nhận hàng mâu thuẫn trong cùng mã. Xem các dòng/ô cần sửa; xác nhận chỉ các đơn hợp lệ.
5. Nhập lại nguyên file: kết quả trả các đơn cũ, không thêm bản ghi/outbox. Không đổi mã khi kết quả gửi còn chưa rõ. Không sao chép cả dòng kèm tham chiếu ẩn; dùng dòng trống mới cho đơn mới.
6. Tìm theo mã vừa tạo, lọc/xóa lọc và mở chi tiết. Tên sản phẩm/kho hiển thị khi có metadata; dữ liệu kho chưa có hiển thị đang chờ. Tiếp nhận chưa đồng nghĩa đã giao/đã phân bổ.
7. Đăng nhập Seller Staff: được xem đơn cùng seller, không có tạo/import, thông tin người nhận hoặc số tiền. Đổi seller/logout khi đang mở form: không giữ dữ liệu cũ.
8. Google Sheets: quản trị viên gắn OAuth và key seller thử nghiệm theo infrastructure/n8n/README.md, dùng mẫu Google Sheets tải trong ORCA; không dùng mẫu Excel nhập trực tiếp làm schema Google. Mỗi dòng một đơn, tối đa 3 sản phẩm. Chuyển Gửi đơn Không → Có; xem cột kết quả. Thử khi n8n/API dừng: không có tham chiếu accepted giả.

## Bằng chứng lượt kiểm tra trước khi sửa địa chỉ và tiền

- Orders: **33/33**, gồm **11 tests PostgreSQL** dùng app/worker role hạn chế. Kiểm tra nhóm sản phẩm, mẫu tiếng Việt/Google Sheets, preview không ghi đơn, retry, tìm mã, catalog thật, tên địa chỉ và key bị thu hồi/giả seller. Bộ 50 dòng và nhập lại không tạo trùng vẫn qua.
- API: **421/421** với database integration bật; HTTP envelope, guard, upload, kiểu dữ liệu, Swagger và i18n đều qua. Endpoint mẫu Google Sheets được kiểm tra phân quyền với bảy role.
- FE: **155/155**, typecheck, lint, format và build qua; còn 41 cảnh báo lint sẵn có và cảnh báo bundle. Tests mới kiểm tra mã/giá trị tự tính, explicit 0, giới hạn tiền và endpoint preview.
- N8n/mockchannel: **7/7** mapping/transport tests; import thành công **5 exports** (ba workflow Sprint 4 và hai exports đã có) trong n8n 2.38.7, không có mạng.
- Toàn BE: cổng lint/test/build/runtime-check trên 19 projects qua trước bổ sung mẫu Google Sheets; các project bị thay đổi sau đó được lint/build và tests lại. Format toàn BE qua. Một số bộ integration khác chưa bật; không coi test unit là bằng chứng nghiệp vụ các module đó.
- Migrations và bootstrap qua trên PostgreSQL dùng riêng, không apply vào database hiện có của dự án. Chạy kiểm thử DB/HTTP tuần tự với timeout 30 giây; chạy song song trước đó có timeout do tài nguyên. Không bỏ kiểm tra tính đúng hoặc quyền truy cập.
- Workbook minh họa được tạo bằng artifact tool và đọc bằng parser production: 5 dòng/4 đơn, giữ số 0 ở số điện thoại. AO-001/AO-002 chỉ là dữ liệu giả, cần thay bằng SKU thật hoặc dùng mẫu cá nhân hóa tải trong ORCA.
- Giao diện được kiểm tra ở bản xem thử riêng: địa chỉ theo tên, tạo mã tự động, xem chi tiết và preview lỗi có hướng dẫn. Ảnh trong FE docs/sprint4/orders-\*-friendly.png dùng dữ liệu giả, không thay cho nghiệm thu production.

## Phần cần nghiệm thu khi tích hợp thật

Google OAuth, đọc/ghi bảng tính đích và chạy WF-01 qua API/n8n thật chưa được nghiệm thu. Việc import JSON chỉ xác nhận runtime đọc được workflow. Dropdown phụ thuộc của Excel có thể cần cấu hình lại khi mở bằng Google Sheets; API vẫn kiểm tra quan hệ địa chỉ. File đích Figma chưa có, mockup chưa upload. Các đơn con/booking/kiện hàng phụ thuộc story core tương ứng; UI chỉ đọc dữ liệu đã có.

Toàn bộ thay đổi đang ở các nhánh local đã tạo, chưa commit/push/deploy môi trường chung. Database local đã bổ sung danh mục công khai và có một đơn dữ liệu mẫu kiểm tra UX.

## Lượt kiểm tra mới: địa chỉ, thanh toán và tính nhất quán

Đã sửa nguyên nhân dropdown trống: database local có 0 địa chỉ, nay đủ 34 tỉnh/thành và 3.321 phường/xã chính thức đến 09/10/2026. Script bootstrap mặc định dry-run, chỉ cho localhost; chạy lại không phát sinh thay đổi. Sửa thêm đối chiếu tên còn dấu để các phường Sơn Hà/Sơn Hạ không bị nhập nhầm.

Form, danh sách và chi tiết Owner đều dùng tổng người nhận cần trả = tiền hàng còn lại + phí ship khách còn trả. Người dùng chọn COD/đã trả/thu phần còn lại; phí ship chỉ xuất hiện khi khách trả. Staff tiếp tục không thấy tài chính/PII. Mẫu Excel mới: ô tiền hàng trống tự cộng cả nhóm sản phẩm, 0 là đã thanh toán; mẫu cũ giữ hành vi legacy. Google Sheets xử lý cả trường hợp Google bỏ key ô trống; thử lại giữ mã đơn. Mockchannel dùng cùng cách tính, khóa vẫn ở server.

Đã kiểm tra UI trên API/DB thật với đơn `UX-VERIFY-20261009-PAYMENT` (200.000 + 30.000 = 230.000), đổi tỉnh reset phường, COD/trả trước/thu phần còn lại/miễn ship. Đây là bằng chứng tiếp nhận đơn local, không phải giao hàng thành công.

Kết quả cuối: Orders **38/38** (gồm 11 PostgreSQL integration tests), API **421/421**, catalog **94** tests qua (39 integration tests của các feature khác chưa bật), FE **157/157**, n8n/mockchannel **7/7**. Toàn BE lint/test/build/runtime-check trên 19 projects qua; FE typecheck/lint/format/build qua, còn 41 cảnh báo lint sẵn có và cảnh báo bundle. Test nhập 50 đơn dùng timeout 30 giây để chờ transaction thật hoàn tất dưới tải Nx, không bỏ assertion hoặc quyền hạn chế. File mẫu tải từ UI thật có 3 sản phẩm của seller, đủ danh mục địa chỉ và tiêu đề tiền mới; đã đọc lại bằng ExcelJS. Các workflow mới được regenerate và mapper tests qua; lần import n8n offline ở phần trên là lượt trước, không chứng minh OAuth/writeback hiện hành.

Chi tiết nguồn, cách bootstrap, trường hợp tài chính và xung đột SRS ở [bàn giao](SPRINT4_ORDER_INTAKE_HANDOFF.md#xác-minh-địa-chỉ-và-thanh-toán-trên-môi-trường-local--09102026). Allocation còn TODO, billing còn stub; các điểm này và Google OAuth/live workflow cần nghiệm thu tiếp với story core tương ứng. Bản v3.4 ngoài repo định nghĩa COD khác contract hiện hành; chưa tự thay API/chia đơn theo tài liệu chưa được nhóm chốt.
