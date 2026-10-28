# SS-1041 — Diễn tập màn 6: bảng kê, sổ tiền, hóa đơn, thanh toán, dashboard

## Nguồn và phạm vi

Task List `ORCA_Task_List (1).xlsx`, sheet 2 dòng 22 (S20), SS-1042–1045.
Baseline nghiệp vụ: Report 3 SRS (5), SHA-256
`f2aa4c924072ceda478529730ce7b4a76ef201bb0662121288e4d5f4c25b6abb`,
đối chiếu Report 1/2; UC-121–126, UC-130–134, UC-147/151;
BR-34–36/39/40/41/44/52/59/60. Đây là nguồn làm việc, không xác nhận độc lập
trạng thái phê duyệt report.

SS-1041 là diễn tập các luồng hiện có. Không thêm endpoint production, migration,
quyền tài chính, đường tắt PAID hay cờ bỏ qua lịch thanh toán. Không phụ thuộc
SS-1035 đang ở nhánh khác: PDF hóa đơn hiện có được sử dụng; PDF bảng kê/n8n mới
không được ngầm đưa vào nhánh diễn tập.

## Mẫu cuối tháng SS-1042

| Thành phần                     |             VND | Cách xử lý                                              |
| ------------------------------ | --------------: | ------------------------------------------------------- |
| COD đã ghi nhận từ lịch sử mẫu |     210.000.000 | OPERATING credit, nguồn ghi rõ synthetic historical COD |
| Cước bán cho seller            |     -34.000.000 | Snapshot cước lịch sử và FEE liên kết billable event    |
| Phí hoàn                       |      -1.300.000 | RETURN_HANDLING qua durable intent và billing worker    |
| Phí dịch vụ                    |      -2.700.000 | COMBO qua durable intent và billing worker              |
| Số tiền đủ điều kiện chi       | **172.000.000** | Không cộng tiền cọc                                     |
| Tiền cọc riêng                 |       3.000.000 | DEPOSIT, không phải số tiền được rút hàng tuần          |

Hóa đơn SERVICE tổng hợp ba nhóm phí là **38.000.000 VND**, không phải
172.000.000 VND. Phí đã ghi FEE khi phát sinh; phát hành hóa đơn không trừ lần nữa
và không tạo thêm nghĩa vụ thu tiền cho cùng các khoản phí.

Gói mẫu có phí tháng 500.000 VND. Hóa đơn PLAN/SUBSCRIPTION được phát hành và
thanh toán bằng BankReceiptService với chứng từ mô phỏng, tạo cặp FEE/PAYMENT
triệt tiêu nhau. Số tiền chi vẫn là 172.000.000 VND. Nghĩa vụ phí ban đầu và cọc
đã có đủ allocation từ giao dịch BANK/SANDBOX trước khi kích hoạt seller.

COD và cước ban đầu là **dữ liệu lịch sử tổng hợp mô phỏng**, không phải bằng
chứng đối soát carrier thật, hoàn tất giao hàng hoặc chuyển tiền thật.

## Chạy lại tự động

Từ root backend, sau khi cài dependency, generate Prisma client và có Docker:

```sh
node scripts/run-service-billing-tests.mjs --rehearsal
```

Runner tự tạo PostgreSQL 16 mới trên cổng loopback ngẫu nhiên, replay migration,
provision app/worker restricted roles, rồi chạy đúng
`api:test --testPathPatterns=finance-rehearsal.integration --runInBand`.
Container được xóa trong `finally`, kể cả khi test lỗi. Không dùng URL DB trong
`.env`, không chạy seed lên DB dự án. App và worker không có superuser/BYPASSRLS.
Không tắt trigger, RLS hoặc immutable guards để dựng dữ liệu.

Kỳ hóa đơn là tháng chạy diễn tập. Lịch Monday/Tuesday/Wednesday tiếp theo được
tính sau khi tháng đó kết thúc, bảo đảm nguồn đã post trước cutoff. Clock được
inject vào service trong fixture; không có header hay flag đổi giờ production.

Bằng chứng sinh vào `.nx/ss1041-rehearsal/` (ignored):

- `financial-evidence.json`: số tiền, trạng thái, hóa đơn, dashboard và biên công nợ.
- `service-invoice.pdf`: PDF hóa đơn SERVICE thật do renderer hiện có xuất.

Chỉ exit code 0 của runner mới chứng minh lượt chạy pass. File còn lại sau lượt
lỗi có thể là bằng chứng từng phần và không được dùng để tuyên bố hoàn tất.

## Luồng diễn tập SS-1043

1. Worker xử lý hai intent phí hoàn/dịch vụ; delivery lặp không tạo phí lần hai.
2. Owner xem hóa đơn PLAN và hướng dẫn thanh toán. Accountant ghi nhận BANK/SANDBOX
   bằng private artifact giả lập; replay không tạo receipt thứ hai.
3. Accountant đóng tháng qua HTTP. Owner xem header, dòng truy nguồn và PDF SERVICE.
   Ledger trước/sau phát hành vẫn 172 triệu; SERVICE có paymentStatus LEDGER.
4. Monday worker tạo DRAFT; Accountant gửi SENT. Owner xác nhận vào Tuesday.
   Request xác nhận lặp trả cùng business result, request metadata vẫn độc lập.
5. Duyệt vào Tuesday bị từ chối. Wednesday Accountant duyệt APPROVED; chưa có
   payout transfer hoặc debit PAYOUT ở bước này.
6. Accountant ghi nhận transfer có đúng amount, bank reference và evidence mô phỏng:
   chuyển PAID. Replay giữ một transfer và một PAYOUT debit.
7. OPERATING còn 0; DEPOSIT vẫn 3 triệu. API không trả private evidence key.
8. Dashboard phí tháng vẫn 38 triệu theo billable events; không cộng thêm invoice,
   ledger mirror hoặc tiền COD vào chỉ số phí.
9. Thử sửa header hóa đơn ISSUED bằng app role bị DB từ chối, nội dung không đổi.

HTTP dùng controller, DTO, validation, AuthGuard, action guard và service thật.
Session authentication được thay bằng tập principal tổng hợp chỉ trong test;
RLS kiểm grant thật trong PostgreSQL. Storage là map evidence trong bộ nhớ, không
phải kiểm thử S3, ngân hàng, carrier hoặc đăng nhập production.

## Shop bán sỉ SS-1044

Hợp đồng custom có CREDIT_LIMIT **20 triệu**. Nợ hiện tại **12 triệu**, chưa quá
DEBT_DUE_DAYS: hiển thị nợ rõ ràng, không debt-block. Scoped order-admission debt
function trả true; statement nợ không có số tiền chi dương và không tạo transfer.
Ca đúng 20 triệu vẫn cho phép; thêm 1 VND vượt hạn mức thì gate trả false. Dữ liệu biên nằm ở seller riêng, không thay đổi nợ 12 triệu của shop dùng demo. Đây là kiểm tra debt gate, không
phải khẳng định đơn đã vượt qua toàn bộ điều kiện intake/stock/allocation.

Seller Staff bị chặn ledger; report của Staff không có phần fees. Owner khác
không đọc được ledger hoặc hóa đơn của seller mẫu.

## Checklist màn hình

Dùng môi trường diễn tập cách ly đã được người vận hành cấu hình, không chạy
các script seed chưa review trên DB chung:

| Actor           | Đường dẫn               | Nội dung cần đối chiếu                                                                                              |
| --------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Seller Owner X  | `/statements`           | Ledger OPERATING/DEPOSIT, bảng kê 172 triệu, nguồn từng dòng, trạng thái và bank reference đã ghi nhận              |
| Accountant      | `/billing`              | Chọn đúng seller, gửi/duyệt bảng kê và ghi nhận transfer theo từng trạng thái; không có thao tác trực tiếp set PAID |
| Seller Owner X  | `/billing`              | SERVICE 38 triệu/LEDGER; PLAN 500 nghìn/PAID; xem dòng và tải PDF                                                   |
| Seller Owner X  | `/dashboard`            | Đúng khoảng ngày; tổng phí 38 triệu, không gọi đó là tiền mặt đã thu                                                |
| Wholesale Owner | `/statements`           | Nợ 12 triệu, hạn mức 20 triệu, chưa quá hạn và chưa bị debt-block                                                   |
| Seller Staff    | Các đường dẫn tài chính | Không nhận dữ liệu tài chính; dashboard chỉ có phần được phép                                                       |

Kịch bản backend/HTTP tự động không tự chứng minh đã tổng duyệt React trong trình
duyệt hay chạy các provider thật. Ghi riêng kết quả UI và giới hạn thực tế khi bàn giao.

## SS-1045 và hồi quy

Fixture phải đáp ứng đủ initial PLAN_FEE + DEPOSIT; controller đóng kỳ dùng app
connection, scheduler dùng worker connection. Không sửa quyền worker để chữa
wiring test. API replay so sánh business payload, không buộc requestId/timestamp
của hai request trùng nhau.

Chạy thêm hồi quy payout, billing cycles, API permissions và quality gate theo
scope thay đổi. Không coi integration suite bị skip trong unit gate là đã kiểm
thử PostgreSQL. Kết quả chạy thực tế được ghi ở phần bàn giao sau khi xác minh.

## Preview React cách ly

```sh
node scripts/run-service-billing-tests.mjs --rehearsal --preview
```

Sau khi hai scenario pass, đọc `.nx/ss1041-rehearsal/preview-ready.json` để lấy
`apiUrl`. Chạy frontend với `VITE_API_URL` và `VITE_PUBLIC_API_URL` đều bằng URL
đó, Vite bind `127.0.0.1:2325` (`--strictPort`). Dùng các alias
`seller-x@ss1041.example.test`, `wholesale@ss1041.example.test`,
`staff@ss1041.example.test`; mật khẩu dummy `SS1041-preview-only` chỉ có hiệu lực
trong test server. Nó không phải credential tài khoản dự án.

Auth preview chỉ được đăng ký trong Nest testing module khi có cả marker
`ORCA_DISPOSABLE_DB=1` và `SS1041_PREVIEW=1`; application module không import nó.
Cookie HttpOnly chỉ dùng cho phiên loopback này. Không dùng endpoint preview để
kiểm chứng đăng nhập/IAM production. Sau tối đa 12 phút server và DB tự đóng.
Có thể dừng sớm bằng cách ghi đúng `runId` vào
`.nx/ss1041-rehearsal/preview.stop`. `run-status.json` ghi PASS/FAIL sau cleanup.
Hai kho placeholder có UUID không hợp lệ từ SQL invariant bootstrap chỉ được
soft-delete trong fixture disposable; kho demo dùng UUID thật mới sinh. Không
sửa warehouse query hoặc làm lỏng schema frontend để chấp nhận placeholder.

SS-1045 UI: dùng thông tin `isDebtBlocked` từ API để hiện nợ trong hạn mức/chưa
quá hạn cùng CREDIT_LIMIT và DEBT_DUE_DAYS. Không tính lại quyết định nợ trên
trình duyệt. Nhãn FREIGHT được dịch Việt/Anh trong chi tiết hóa đơn. Các gate
khác và trạng thái đình chỉ vẫn độc lập với debt gate.

## Kết quả diễn tập ngày 28/10/2026

Base BE `517b230` và FE `ff3e04a` từ `origin/develop`; hai repo dùng nhánh
`feat/SS-1041-finance-demo-rehearsal`.

- Disposable PostgreSQL + HTTP rehearsal: **2/2 pass**.
- Hồi quy `--payout`: **15/15 pass**; `--cycles`: **19/19 pass**.
- React trên Vite loopback: mở bảng kê PAID 172 triệu và từng dòng nguồn;
  hóa đơn SERVICE 38 triệu/LEDGER, PLAN 500 nghìn/PAID và tải PDF qua UI;
  dashboard đúng kỳ trả tổng phí 38 triệu; shop bán sỉ hiển thị nợ 12 triệu,
  hạn mức 20 triệu, chưa quá hạn. Preview server và container đã được đóng.
- FE: TypeScript, ESLint (không error), format bốn file thuộc scope,
  **1.187/1.187 test**, production build đều pass. `npm run format:check`
  toàn repo còn báo **49 file baseline không đổi so với HEAD**, ngoài phạm vi;
  giữ nguyên theo yêu cầu không reformat code task khác. Không mô tả gate
  format toàn frontend là xanh.

Log hiện hữu trong `.nx/ss1041-{rehearsal,payout,cycles}.log` và
`.nx/ss1041-fe-*.log` là artifact local, không commit. Bộ test tạo lại dữ liệu
mẫu và bằng chứng mỗi lần chạy. Ảnh UI là bằng chứng kiểm tra thủ công tại thời
điểm diễn tập, không thay thế kiểm tra provider hoặc remote CI. Remote CI của
nhánh mới chưa được xác nhận.

Kiểm tra khóa dịch API sau khi dùng lại `common.unauthenticated`: **4/4 pass**.
Bundle API production không chứa các marker/session/login của preview SS-1041;
controller demo không được đăng ký trong application module production.

Quality gate backend `npm run check:local`: **PASS** sau bản sửa i18n.
Nhóm test chạy cho 19 project; riêng API **1.816 pass**, billing **435 pass**.
Các suite integration không có URL trong unit gate vẫn được ghi là skipped;
bằng chứng PostgreSQL thực tế nằm ở ba lượt disposable riêng nêu trên.
