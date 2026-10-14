# Bàn giao và tự review: giảm giá, đặt cọc và số còn phải thu

Ngày 09/10/2026. Phạm vi bổ sung được người dùng yêu cầu trực tiếp: tách các khoản tiền khi tiếp nhận đơn, xuyên suốt form seller, Excel, API và payload tích hợp. Đây là snapshot do seller khai báo, không phải xác minh giao dịch ngân hàng hoặc posting sổ tiền.

## Quy tắc và cách sử dụng

- Đơn giá là giá bán trước khoản giảm giá riêng của đơn. Không trừ đặt cọc vào đơn giá. Nếu giá nhập đã giảm thì không nhập cùng khoản giảm đó lần nữa.
- Tổng tiền hàng (`totalAmount`) = tổng số lượng × đơn giá. Giữ nghĩa của field cũ.
- Tiền hàng sau giảm = tổng tiền hàng − `discountAmount`.
- Tiền hàng còn thu (`codAmount`) = tiền hàng sau giảm − `goodsPaidAmount`.
- Phí ship còn thu (`customerShippingFee`) = `shippingChargeAmount` − `shippingPaidAmount`.
- Tổng thu khi giao = tiền hàng còn thu + phí ship còn thu. Đây không phải giá cước ORCA bán cho seller hay tiền carrier đã chuyển về.
- Giảm giá và các khoản đã trả mặc định 0; không chấp nhận số âm, phần lẻ VND, giảm vượt tổng tiền hàng hay trả vượt giá trị tương ứng. Shop miễn phí giao hàng thì cả phí thu khách và phí đã trả phải bằng 0. Không chuyển tiền hàng trả thừa thành tiền ship.
- Form: chọn chưa trả/đã trả đủ/trả một phần tiền hàng. Với trả một phần, nhập **số đã trả**. Đã trả đủ tự bám theo tiền hàng sau giảm khi đổi số lượng/giảm giá. Bảng tổng hợp luôn hiện tiền hàng và phí ship còn thu riêng. Chuyển miễn phí ship xóa các giá trị phí cũ.
- Excel mới: giảm giá, tiền hàng đã trả, tổng phí ship và phí ship đã trả là bốn cột riêng. Đơn nhiều sản phẩm: điền khoản tiền của cả đơn ở dòng đầu, các dòng sau để trống; không cộng lặp khoản giảm/đặt cọc trên từng sản phẩm. Preview không ghi dữ liệu; cả nhóm được nhận hoặc từ chối cùng nhau. Các cột phí ship nằm cạnh nhau; tham chiếu kỹ thuật được ẩn ở cuối.
- Google Sheets mới có marker ẩn `_orca_payment_version=2`; không xóa marker. Giữ workflow mới đồng bộ với mẫu mới; xuất lại JSON bằng `node infrastructure/n8n/build-order-workflows.mjs` và import workflow khi triển khai môi trường tích hợp.

## API, dữ liệu cũ và bảo mật

`paymentBreakdown` là object tùy chọn để giữ tương thích API cũ. Khi có, bắt buộc đủ bốn decimal string `discountAmount`, `goodsPaidAmount`, `shippingChargeAmount`, `shippingPaidAmount`. Backend kiểm tra COD/phí còn thu khớp phép tính; không tin các tổng client gửi. UUID/SKU, quyền seller, RLS, transaction và outbox vẫn theo pipeline chung.

Migration `20261009010000_order_payment_breakdown` thêm bốn cột nullable `NUMERIC(20,0)` và CHECK chặn snapshot một phần hoặc các khoản mâu thuẫn. Không backfill tiền cọc/giảm giá giả cho đơn cũ. Đơn cũ trả `paymentBreakdown: null` cho Owner và có thông báo chưa lưu chi tiết. Payload/hash cũ giữ nguyên; snapshot mới tham gia hash để gửi lại khác nội dung bị conflict, kể cả khi tổng COD giống nhau. Staff không được select/serialize các khoản tiền mới.

Giới hạn hiện hành 999.999.999.999 VND giữ nguyên do các cột tiền cũ Decimal(14,2). Tính bằng BigInt/Prisma Decimal; không làm tròn qua Number. Khoản đã trả do seller khai báo tại thời điểm tạo đơn; muốn ghi nhận thu thêm/hoàn tiền sau đó cần luồng chứng từ và đối soát riêng.

## Đối chiếu nguồn và phạm vi review

Đã liệt kê lại Report 1/2/3 ở thư mục dự án và các bản ORCA trong `Claude outputs`; đọc lại phần intake, seller, COD, payment, RLS, DoD liên quan. Bản gốc còn SmartChain; bản ORCA mới chưa có bằng chứng phê duyệt độc lập. Giữ contract merchandise COD của repo (`CODE-CONVENTIONS.md` §18.1, `ORCA-SRS-CHANGE-ANALYSIS.md` §3.5) và bổ sung breakdown theo yêu cầu hiện tại. Không đổi COD thành tổng gồm ship hoặc tự triển khai quy tắc phân bổ đang mâu thuẫn nguồn. Không có Report 4/diagram mới đã được xác nhận trong workspace; thay đổi giữ nguyên package orders/catalog và chiều phụ thuộc hiện hành, không thêm package/service edge.

Đã review payload DTO/null/unknown field, công thức tiền, snapshot DB, idempotency, phân quyền đọc, grouping Excel, mẫu legacy, mapper Google Sheets/storefront, nhập số phân cách hàng nghìn, chuyển phương thức thanh toán và giá trị khi đổi tổng hàng. Test riêng PostgreSQL chạy với restricted API/worker roles. Không có P0/P1 còn mở trong phạm vi intake/payment snapshot sau các sửa ở đợt này.

## Bằng chứng kiểm thử

- PostgreSQL riêng: toàn bộ migration + RLS replay; orders 51/51 test, gồm 12 test tích hợp thực. Kiểm tra CHECK ở DB, rollback dữ liệu không hợp lệ, retry và snapshot Owner/Staff/legacy.
- Backend gate tương đương `check:local`: lint/test/build/runtime-check cho 19 projects, 57 tasks. Chạy lệnh trực tiếp bằng PowerShell vì Bash của máy trỏ WSL không có Node. Log `E:/FinalFPT_Project/outputs/payment-be-gate.log`.
- Frontend: 162/162 test; TypeScript, lint, format và build. Lint còn 41 warning hiện hữu ngoài thay đổi này, 0 error. Log prefix `outputs/payment-fe-*`.
- n8n/mockchannel: 9/9 test; không giả lập API thành công khi upstream lỗi. Log `outputs/payment-integrations-tests.log`.
- Trên giao diện local: `UX-VERIFY-20261009-BREAKDOWN`, 2 MUG × 200.000đ; giảm 50.000đ, tiền hàng đã trả 100.000đ, ship 30.000đ/đã trả 10.000đ. Sau gửi và đọc lại, COD 250.000đ, ship còn thu 20.000đ, tổng 270.000đ; đơn giá vẫn 200.000đ. Ảnh `smartchain_fe/docs/sprint4/orders-payment-breakdown-verified.png`.
- Migration đã apply database phát triển localhost `smartchain`; không deploy production, không thay đổi tiền của đơn cũ. Không khởi động worker phân bổ/giao vận.

Allocation/booking/ledger vốn còn phần chưa triển khai; trạng thái RECEIVED chỉ chứng minh intake bền, không chứng minh carrier đã giao hàng hay tiền đã được đối soát. Kết nối OAuth Google Sheets và import workflow vào từng môi trường vẫn là cấu hình triển khai tương ứng.
