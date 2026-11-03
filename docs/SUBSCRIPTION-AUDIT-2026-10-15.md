# Subscription audit — 15/10/2026

## Kết luận

Subscription chưa đủ để coi là hoàn tất end-to-end. Đợt này sửa việc bỏ qua trạng
thái dịch vụ ở ASN, thiếu cảnh báo seller, thiếu lịch sử/chống gửi thêm yêu cầu
custom và chọn sai gói có hiệu lực khi lịch sử dài. Kiểm tra công nợ, phí định kỳ,
phí vượt mức và chuyển sự kiện thành thông báo giao được vẫn là phần còn thiếu.

## Nguồn và phạm vi

- Đã đọc chat `Fix failing BE commit cases 2`. Chat đó đã báo hoàn tất công bố
  Basic/Standard và tải PDF trên DB local. Đây là kết quả của chat được tham chiếu;
  đợt audit này không query, seed hoặc migrate DB dự án.
- Đã liệt kê lại bộ report tại thư mục `SEP490_SmartChain/01-WIP/Document` và đọc
  phần liên quan của Report 1–5; Report 6/7 còn nội dung template, chưa có bằng
  chứng phê duyệt. Report 4 vẫn có phần BYOA cũ. Không tạo package hay dependency
  mới trong đợt này.
- Baseline nghiệp vụ: Report 3, UC-08–13, UC-31/34, BR-40/51/52/59 và quy tắc
  timezone trong mục 5.2. Trạng thái phê duyệt độc lập của báo cáo chưa xác minh.
  Một số report đã thay đổi so với hash trong manifest cũ; không coi manifest là
  bằng chứng nguồn hiện tại đã được phê duyệt.
- Report 1 còn Basic 4 triệu; chat được tham chiếu có xác nhận của người dùng về
  demo Basic 7 triệu, Standard 12 triệu, cọc 3 triệu, hạn mức nợ 5 triệu. Dung tích
  1/3 m³ và trần bồi thường 1 triệu là thông số demo được xác nhận, không phải số
  được suy ra từ SRS. Không sửa giá hoặc tài liệu nguồn trong đợt này.

## Đã sửa và kiểm tra

| Vấn đề                               | Nguyên nhân                                                         | Hành vi sau sửa                                                                                                                                                                                                       |
| ------------------------------------ | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ASN tạo/gửi được khi chưa kích hoạt  | `assertIntake` chỉ đọc account `status`                             | Account phải ACTIVE và `serviceStatus` phải ACTIVE; tenant row được share-lock trong transaction. PENDING/SUSPENDED/CLOSED trả 403 có vi/en. Read, cancel hợp lệ và replay đã tiếp nhận vẫn được giữ.                 |
| Không thấy cảnh báo ở seller         | Profile/UI chưa dùng trạng thái dịch vụ ngoài trang hợp đồng        | Profile allowlist thêm đúng trạng thái dịch vụ cho Owner/Staff, không thêm tài chính. Seller shell có cảnh báo và hướng dẫn; Owner tới hợp đồng, Staff liên hệ Owner. Nút tạo/nhập đơn và tạo/gửi ASN yêu cầu ACTIVE. |
| Seller tải lại là mất yêu cầu custom | Chỉ có API lịch sử cho Admin; component chỉ giữ `sent` trong bộ nhớ | Owner có GET own-seller, lịch sử tải từ server, hiển thị nội dung và giờ Việt Nam; vẫn có thể xem lịch sử sau khi có hợp đồng.                                                                                        |
| Có thể gửi custom liên tục           | Idempotency chỉ áp dụng cho cùng operation UUID                     | Seller-row lock + kiểm yêu cầu đã có chặn fresh UUID bằng 409. Replay gốc không thêm row/event. UI thay form bằng lịch sử khi đang chờ. Giữ nguyên các yêu cầu cũ, không xóa dữ liệu trùng.                           |
| Màn định mức có thể quay về gói cũ   | Tìm APPLIED trong 20 history entries hiển thị                       | Query riêng APPLIED mới nhất của current contract; trang lịch sử không quyết định gói có hiệu lực.                                                                                                                    |

Tạo đơn hàng đã có kiểm tra `serviceStatus` trong persistence trước đợt sửa này.
Việc vẫn mở trang xem dữ liệu, hồ sơ, SKU hoặc hợp đồng không chứng minh có thể
tiếp nhận đơn/ASN mới; các phần chuẩn bị onboarding cần tiếp tục truy cập được.

## Phần còn thiếu / cần xử lý tiếp

### P1 — Công nợ chưa thực sự chặn intake đơn hàng

Nguồn: `packages/orders/src/lib/ports/billing-facade.ts:6` và caller
`packages/orders/src/lib/services/orders.service.ts:42`.

`canAcceptOrder` trả `true` cố định. Seller đã ACTIVE nhưng vượt credit limit hoặc
nợ quá hạn vẫn có thể đi qua nhánh billing tới repository; repository chỉ kiểm
account/service state. Nhánh `ORDERS.PAYMENT_REQUIRED` hiện được kiểm bằng mock,
không chứng minh có kiểm tra ledger thật. BR-52 yêu cầu dùng khoản nợ được ghi sổ,
tuổi nợ và credit limit hiện hành; nối implementation billing và kiểm lại ở
transaction tiếp nhận, giữ nguyên replay đã được tiếp nhận.

### P1 — Có định mức hiển thị chưa đồng nghĩa đã ghi phí

Nguồn: `packages/billing/src/lib/services/commercial-usage.service.ts`,
`packages/billing/src/lib/services/onboarding-invoice.service.ts` và
`docs/SS-990-IMPLEMENTATION-STATUS.md` mục Dependencies / limits, S17/S32.

Usage hiện đếm SALES đã tạo và occupancy để hiển thị; SS-990 có hóa đơn INITIAL.
Consumer của phí định kỳ, lưu kho và vượt định mức còn tách riêng/chưa nối đủ.
500/1.500 là số parent orders trong gói; tài liệu có phí vượt mức. Không tự chặn
đơn thứ 501/1.501 để thay thế phần ghi phí còn thiếu. Cần effective-plan consumer,
billable-event/ledger dedup và test parent/parcel, withdrawal, replay, đổi gói.

### P2 — Sự kiện chưa chứng minh đã có thông báo giao tới người nhận

Nguồn: các producer `commercial.service_activated`,
`commercial.custom_inquiry_submitted`, `commercial.service_status_changed` và
handoff S19/S52. Tìm consumer hiện có chưa thấy luồng giao thông báo cho các event
này. Cảnh báo trên seller UI đã được bổ sung; không coi đó là hoàn tất email,
notification center hoặc xác nhận mailbox delivery.

### P2 — Kỳ dịch vụ/usage đang dùng UTC, khác business calendar trong SRS

Nguồn: `packages/billing/src/lib/domain/commercial.rules.ts:60`,
`packages/billing/src/lib/services/commercial-usage.service.ts:121` và
`packages/billing/src/lib/services/plan-change-worker.service.ts`.

`nextCycleDate` và tháng đếm đơn dùng UTC. Ví dụ yêu cầu lúc 00:30 ngày 01/11 ở
Việt Nam vẫn là 31/10 UTC: next-cycle hiện trả 01/11 UTC thay vì tháng kế tiếp theo
calendar Việt Nam. Kỳ đếm đơn cũng đổi lúc 07:00 giờ Việt Nam. Cần thống nhất
calendar, date-only lưu DB và thời điểm worker áp dụng, rồi kiểm ranh giới
00:00–07:00 ngày đầu tháng. Đợt này ghi nhận, chưa thay cutoff hợp đồng/tính phí.

SePay, thanh toán thực, chữ ký thực, thu phí định kỳ và thông báo bên ngoài không
được tuyên bố đã xác minh bằng các test dùng dữ liệu giả.

## Bằng chứng kiểm tra

- Backend: `npm run check:local` qua format, lint/build/runtime và test Nx toàn
  repo. Những suite integration cần URL riêng vẫn skip trong gate mặc định; không
  tính skip là đã kiểm thử.
- PostgreSQL 16 dùng một lần, migration/RLS hiện hành, app role không superuser
  và không BYPASSRLS: custom inquiry concurrency/isolation/replay qua; ASN 29 test
  qua, gồm cả account ACTIVE nhưng service PENDING/SUSPENDED/CLOSED, cancel/read
  và replay. Container tự xóa; không dùng `.env` hoặc DB dự án.
- Billing regression gói APPLIED ngoài 20 history entries qua. Các suite activation
  kiểm fee/deposit tách biệt, bỏ qua payment chưa VERIFIED và không tự gỡ suspension
  do Admin cũng qua.
- Frontend: TypeScript, lint (0 errors, 21 warnings sẵn có ở phần khác), format,
  918 tests và production build qua. Build còn cảnh báo kích thước chunk.
- Chromium với transport giả, component thật: gửi custom lần đầu, lịch sử sau
  reload, ẩn gửi thêm, mobile 390 px sau khi layout ổn định; Staff không có link
  hợp đồng và không tạo ASN khi pending; Owner không tạo/nhập đơn khi pending,
  có thể thao tác khi ACTIVE. Không có uncaught browser errors.

Logs kiểm thử của phiên audit nằm trong `/tmp/orca-subscription-*.log`.
Screenshot fixture: `/tmp/orca-subscription-history.png` và
`/tmp/orca-subscription-mobile.png`; đây là UI dữ liệu giả, không phải snapshot
danh mục gói hoặc tài khoản thật của người dùng.
