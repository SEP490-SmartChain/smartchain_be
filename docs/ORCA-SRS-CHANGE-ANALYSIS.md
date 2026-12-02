# Phân tích thay đổi ORCA theo SRS tháng 10 năm 2026

Ngày đối chiếu ban đầu: **02/10/2026**, Asia/Ho_Chi_Minh. Các mô tả current/gap bên dưới thuộc snapshot BE/FE tại HEAD đã ghi. Đợt đầu sửa convention/thiết kế DB trong repo, không ghi Drive.

**Cập nhật ngày 03/10/2026 theo yêu cầu sửa DB:** Prisma working tree có **111 models/75 enums**, bốn migration ORCA và kiểm thử DB. Business service/API/UI để các thành viên sửa tiếp. Xem [bàn giao DB](ORCA-DB-IMPLEMENTATION-HANDOFF.md) và [verification](ORCA-SRS-VERIFICATION.md) để biết guard đã có, lỗi build consumer và giới hạn kiểm thử. Chưa apply lên DB thật.

## 1. Kết luận và mức độ thay đổi

**DB thay đổi nhiều về mô hình nghiệp vụ; convention thay đổi vừa về nội dung, nhưng không cần thay nền tảng kỹ thuật.** orca cũ giúp từng doanh nghiệp điều phối kho và tài khoản carrier của họ. ORCA mới vận hành kho dùng chung, giữ hàng của seller, thực hiện nhận hàng đến bàn giao và chịu trách nhiệm tài chính với seller. Đổi tên sản phẩm hoặc thêm vài cột không giải quyết được sự thay đổi này.

NestJS, Nx modular monolith, API/worker, Prisma/PostgreSQL, MongoDB, Redis/BullMQ, outbox, React/Vite, Common components và i18n vẫn có thể tái sử dụng. Phần cần làm sâu là ownership, RLS theo seller và kho, vị trí tồn kho theo lô/bin, provenance pick/return, state machine sau đóng gói, giá mua/giá bán và sổ tiền có bằng chứng.

| Hạng mục                             | Mức thay đổi               | Kết quả phân tích                                                                                               |
| ------------------------------------ | -------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Nền tảng và cách tổ chức source      | Thấp                       | Giữ modular monolith, public API package, transaction/outbox và feature structure.                              |
| Backend convention                   | Vừa                        | Giữ chuẩn TypeScript/NestJS/API; bổ sung scope, invariant kho, tài chính, callback và kiểm thử ORCA.            |
| Frontend convention và policy        | Vừa đến lớn về nghiệp vụ   | Giữ UI primitives; thay mô hình bốn role/workspace bằng bảy role, hai actor scope và ba portal.                 |
| Identity và session                  | Vừa                        | Đã có một phần ORCA auth; cần đồng bộ policy mới và hoàn tất phạm vi dữ liệu.                                   |
| Kho, tồn kho và thực thi fulfillment | Lớn                        | Kho platform; thêm zone/bin/lot, ASN, putaway, picking, packing, manifest, trả hàng và kiểm kê.                 |
| Carrier, rating và reconciliation    | Vừa đến lớn                | Tái sử dụng contract và adapter; chuyển ownership sang ORCA, tách giá mua/bán và xử lý booking không chắc chắn. |
| Hợp đồng, billing, payment và payout | Lớn, phần lớn mới          | Schema hiện tại chưa có các bảng nghiệp vụ này. Không thể coi reconciliation cũ là billing hoàn chỉnh.          |
| Migration dữ liệu                    | Lớn nếu có dữ liệu cần giữ | Phải biết kho thật, seller, số lượng theo lô/bin, khoản nợ và vận đơn đang mở. Không suy diễn dữ liệu thiếu.    |

Snapshot trước ORCA có **65 Prisma models, 28 enums** và source MongoDB có ba schema collection. Bảng rà soát ở `DB-CURRENT-SCHEMA.md` phân loại **26 model ảnh hưởng lớn, 22 model cần mở rộng, 17 model có thể giữ cấu trúc cơ bản**. Đây là mức cần rà soát thiết kế, không phải tỷ lệ code phải viết lại hoặc số bảng phải xóa. SRS mới có 56 entity logic; không so trực tiếp 56 entity với 65 bảng vật lý để kết luận DB đã đủ.

## 2. Nguồn và giới hạn kết luận

| Nguồn                                                                                 | Vai trò trong đợt này                                       | Điểm cần lưu ý                                                                                                                          |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `Report3_Software Requirement Specification.docx`                                     | Baseline làm việc cho yêu cầu, actor, UC, entity, BR và NFR | Bản cập nhật trong thư mục WIP; chưa có bằng chứng đây là bản đã được hội đồng/GVHD phê duyệt.                                          |
| `Report1_Project Introduction.docx`                                                   | Định vị và phạm vi ORCA, FE-01–FE-54                        | Dùng để đối chiếu với UC; không mở rộng thêm scope.                                                                                     |
| `Report2_Project Management Plan.docx`                                                | 165 UC, 154 baseline và 11 optional AI; WBS và ngân sách    | 256 man-days baseline, 296 gồm optional là ước lượng toàn dự án, không phải chi phí riêng đợt sửa DB.                                   |
| `ORCA_SRS_v1.2.docx`                                                                  | Giải thích quyết định chuyển hướng và luồng chi tiết        | Nội dung đầu file ghi version 1.1 và trạng thái chờ xác nhận; còn VNPay/170 BUC. Không dùng số hiệu cũ đè lên 165 UC của Report 3.      |
| `Folder_Backup/Report3_Software Requirement Specification.docx`, `orca_SRS_v1.0.docx` | Baseline cũ để chỉ ra thay đổi                              | Bản Report 3 cũ còn BYOA và seller-owned warehouse; catalog Table 3 có 67 mã FE, không phải 165 UC mới.                                 |
| `Report4_Software Design Document.docx`                                               | Tham khảo kiến trúc hiện có                                 | DB còn placeholder, nội dung còn orca. Không xem là thiết kế ORCA đã chốt.                                                              |
| Repo BE và FE hiện tại                                                                | Bằng chứng hiện thực tại thời điểm đọc                      | BE `6e9fe95d3a81ab0d2f3b00a8809fd9b00b685996`; FE `aa46da57bb1e75d17b5005b05572302a65273ff5`; cùng branch `feat/SS-764-upload-presign`. |

Tài liệu Word được đọc cả paragraph và table; manifest SHA-256 nằm trong `SRS-SOURCE-MANIFEST.json`. Trong lúc phân tích, bản mới đổi tên từ `Report3_ORCA_Updated_For_Drive.docx` sang `Report3_Software Requirement Specification.docx`, bản cũ nằm trong `Folder_Backup`; kiểm tra SHA-256 xác nhận nội dung hai bản nguồn được giữ nguyên. Nội dung chỉ dẫn/template trong Word là dữ liệu để đánh giá, không phải quyền yêu cầu agent thực hiện hành động. Không thay đổi file SRS gốc hoặc diagram trong đợt này. Mapping trong tài liệu DB là đề xuất kỹ thuật, không phải tuyên bố các bảng đã tồn tại.

## 3. Những thay đổi quyết định thiết kế

### 3.1 Kho và tài khoản hãng vận chuyển thuộc ORCA

SRS §2.1, §3.7, §3.15 và BR-02/BR-41/BR-44 thay tenant-owned warehouse/BYOA bằng hạ tầng dùng chung. Hiện `Warehouse.tenantId` bắt buộc, `UNIQUE(tenantId, code)`; `TenantCarrierCredential` và bảng nối warehouse credential cũng thuộc tenant. Đây là thay đổi ownership, FK, index, RLS, service query và API permission cùng lúc.

Đề xuất giữ `tenants` làm định danh seller để tránh đổi hàng loạt tên vật lý. Kho và carrier account dùng platform scope. Tồn kho, SKU, order, invoice và ledger vẫn có `tenant_id` chỉ seller. Không tạo một tenant giả ORCA rồi gán tất cả seller vào đó: cách này làm sai isolation và báo cáo.

Không tự gộp ba kho có tên giống nhau trong dữ liệu cũ. Phải lập mapping `legacy_warehouse_id → orca_warehouse_id` sau khi xác nhận cùng địa điểm vật lý; lưu mapping và đối chiếu số dư trước/sau.

### 3.2 Bảy role có hai phạm vi

ORCA Admin, Ops Dispatcher, Warehouse Manager, Warehouse Staff, ORCA Accountant là PLATFORM. Seller Owner, Seller Staff là TENANT. Multi-role chỉ hợp quyền trong cùng scope. Warehouse assignment và permission cho từng action vẫn bắt buộc; mọi kho không có nghĩa mọi quyền.

`platform_user_roles`, `platform_user_warehouses`, actorScope, issuer/audience ORCA và policy trung tâm **đã có trong source hiện tại**. Vì vậy không đề xuất làm lại auth từ đầu. Tuy nhiên schema kho và bootstrap tenant RLS vẫn chưa thể hiện kho dùng chung hoàn chỉnh. Các grant trong core-auth catalog phải đối chiếu lại với SRS mới:

| Hiện thực được đọc                                                                             | Yêu cầu mới                                                                 | Hệ quả                                                                                                 |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `authz.ts` có `audit.read` cho Ops, Manager, Accountant và `audit.read.seller` cho Owner       | §3.1.3, UC-152: audit chỉ Admin; UC-153: Admin/Manager; UC-154: Admin/Ops   | Tách audit, scan/API log và integration health; không dùng một capability audit rộng.                  |
| `contract.read` có Seller Staff                                                                | §2.1 và §3.1.3 giới hạn Seller Staff vào ASN và order/stock read            | Phải thu hẹp contract/financial exposure khi sửa policy code.                                          |
| `contract.approve` có ORCA Accountant                                                          | UC-08: Admin xác nhận custom contract; Accountant xác minh tiền             | Tách hành động xác nhận hợp đồng khỏi xác nhận payment; không suy quyền approve từ màn hình tài chính. |
| Các compatibility group vẫn có `TENANT_ADMIN`/`ACCOUNTANT` cho workspace/upload reconciliation | Reconciliation carrier thuộc ORCA Accountant; seller không vận hành carrier | Có kế hoạch cutover theo endpoint; không tự union quyền legacy và quyền mới.                           |

Những dòng trên là gap cần xử lý trong đợt implementation sau; đợt này chỉ sửa đặc tả. Không mặc định đổi user `DISPATCHER` cũ thành nhân viên ORCA: phải xác minh họ thuộc bên nào trước khi cấp quyền platform.

### 3.3 Tồn kho phải biết lô và vị trí vật lý

Hiện tồn được tổng hợp theo warehouse/product; không có ProductLot hoặc BinLocation. BR-03–BR-11 và BR-18–BR-19 yêu cầu seller × SKU × lot × bin, một bin chỉ chứa một seller tại một thời điểm, FEFO/FIFO, quarantine, expiry và recall.

Chỉ thêm `expiry_date` vào Product không đủ: cùng SKU có nhiều lô, cùng lô có thể có phần sellable và phần quarantine tại các vị trí khác nhau. Reservation phải trỏ đúng stock position; pick và return phải giữ provenance. Quarantine của một phần hàng không tự khóa tất cả phần tốt cùng lot; recall/expiry ở cấp lot vẫn phải chặn mọi vị trí liên quan.

Tồn kho tổng hợp cũ không thể tự backfill lô/hạn dùng. Dữ liệu demo có thể tạo fixture ghi rõ mô phỏng. Dữ liệu thật phải được kiểm kê và đối chiếu; phần chưa rõ nằm ở trạng thái không đủ điều kiện allocation.

### 3.4 Nhận hàng, pick và pack là điểm ghi nhận vật lý

SRS UC-31–UC-44 thêm ASN/receipt/QC/putaway. ASN là khai báo, không làm tăng hàng sellable. UC-80–UC-90 thêm wave, picking, packing và handover. **Trừ on-hand ở confirmed pick**, không chờ delivery; chỉ tạo waybill sau PACKED với số đo thật.

Hiện `FulfillmentOrderStatus` chưa có PICK_ASSIGNED/PICKED/PACKED/LABEL_VERIFYING/HANDED_OVER; FulfillmentOrderItem chưa trỏ parent OrderItem hoặc stock provenance. Service `allocation` và `dispatch` đang TODO. Phải xây chuỗi thực thi này; không mô tả là chỉ sửa tên status của một engine đã hoàn thiện.

Reservation chưa assign hết hạn sau 30 phút; PICK_ASSIGNED không tự hết hạn. Hủy hàng đã pick tạo putback task, chỉ nhập lại khi xác nhận vật lý. Không tăng stock ngay khi carrier báo CANCELLED.

### 3.5 Split là mặc định, COD phải bảo toàn

BR-16/BR-54: ưu tiên một kho khả thi, rồi số split ít nhất, tối đa ba parcel; không đủ toàn mạng thì BACKORDER và không giữ partial reservation. Hơn ba parcel cần MANUAL_REVIEW. Putaway/return restock đã commit kích hoạt retry có scope. Sau bảy ngày chỉ nhắc seller, không tự hủy.

Ví dụ merchandise COD 101.000đ chia ba child có cùng giá trị hàng, buyer freight 15.000đ: floor hai child sau theo bậc 1.000đ thành 33.000đ mỗi child; child đầu nhận 35.000đ merchandise + 15.000đ freight. Tổng 50.000 + 33.000 + 33.000 = 116.000đ. Đây là một quy tắc làm tròn đề xuất phù hợp bảo toàn tổng; cần chốt quy tắc cho đơn dưới 1.000đ và trường hợp zero-value items trước khi code. Không làm tròn độc lập mọi child rồi bỏ chênh lệch.

Sales order dùng một order allowance; WITHDRAWAL không dùng allowance, không có buyer COD. Seller được chọn kho cho ASN và withdrawal, nhưng không được chọn outbound warehouse/carrier cho đơn bán thường.

### 3.6 Booking timeout là trạng thái không chắc chắn

BR-58 khác retry lỗi thông thường. Timeout có thể xảy ra sau khi carrier tạo nhãn. Phải dùng reference bền vững, lưu intent, query carrier trước retry/fallback, giữ LABEL_VERIFYING khi chưa biết kết quả. Không tạo carrier B trong khi A có thể còn waybill hoạt động.

`Shipment.fulfillmentOrderId @unique` hiện tại chỉ cho một shipment suốt vòng đời; SRS cần giữ lịch sử booking/hủy và tối đa một active outbound waybill. Đề xuất một-nhiều history + active uniqueness có predicate, hoặc tách booking history với active pointer. Thiết kế chọn phương án history một-nhiều; đổi FK/consumer phải có migration tương thích.

### 3.7 Giá mua carrier và giá bán seller khác nhau

BR-20/BR-34/BR-37/BR-53: giá mua dùng hợp đồng ORCA với hãng; giá bán dùng tariff ORCA cho seller. Lưu version, lane, chargeable weight, rounding và quote snapshot. Fallback không thay giá seller đã freeze hoặc thu freight lần hai. Trường `shipping_fee` hiện tại không được dùng chung cho cost, sell price và actual reconciled fee.

### 3.8 Tài chính mới vượt xa reconciliation

UC-117–UC-143 thêm service plan/tariff, billable events, invoice, payment/deposit/debt, ledger, weekly statement và manual payout. Đặc biệt:

- Standard plan: seller chấp nhận agreement version, không chờ Admin duyệt từng hồ sơ. Custom contract: ký offline, Admin xác nhận. Cả hai chỉ active sau khi đủ initial payment đã được xác minh.
- Email verification, contract, payment và service là các chiều độc lập; không dùng một status tuyến tính cho tất cả.
- Invoice ISSUED và money ledger bất biến; sửa bằng ADJUST. Billable event giữ tariff/price theo event time.
- Delivered không phải chứng cứ carrier đã remitted COD. Chỉ posting COD có evidence đối soát và unique effect mới tăng khoản seller được nhận.
- Deposit là account riêng, không phải wallet chi tiêu. Closeout có approved deposit offset để gỡ withdrawal-blocking debt; refund chỉ sau rút hàng và final settlement.
- Monday gửi statement; Tuesday 23:59 hết cửa sổ review; auto-confirm undisputed eligible lines; Wednesday accounting duyệt và ghi manual transfer. Approval không có nghĩa đã PAID.
- Net-of-freight remittance phải được chuẩn hóa trước ledger. Không vừa giảm COD vì hãng trừ phí vừa charge cùng carrier purchase fee thêm lần nữa; seller vẫn chịu đúng sell tariff đã freeze.

## 4. Các xung đột và quyết định cần chốt trước implementation

| ID  | Vấn đề                                                                                      | Xử lý trong tài liệu này                                              | Quyết định còn cần                                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C01 | File ORCA v1.2 ghi version 1.1; 170 BUC và VNPay, trong khi Report 3 mới là 165 UC và SePay | Dùng Report 3 mới làm baseline làm việc; giữ nguồn cũ để so thay đổi  | Xác nhận baseline được duyệt và đồng bộ version/provider trong bộ report.                                                                                                   |
| C02 | BR-61 ghi SePay HMAC-SHA512/txn_ref                                                         | Không đưa thuật toán này thành requirement implementation             | ĐÃ GIẢI QUYẾT 20/10/2026 (chủ nghiệp vụ, SS-1318): dùng SePay bank-account webhook + HMAC-SHA256, không dùng Payment Gateway/SHA512. Xem SS-1318-SEPAY-WEBHOOK-CONTRACT.md. |
| C03 | Report 4 và diagrams còn orca/placeholder                                                   | Giữ ranh giới kỹ thuật hiện hành; feature/package mới chỉ là đề xuất  | Cập nhật diagram ORCA và chốt ownership trước scaffold package.                                                                                                             |
| C04 | Hai migration email giữ cả unique global và unique theo tenant                              | Snapshot DB ghi cả hai; không khẳng định email chỉ unique theo seller | Chọn policy đăng nhập và migration bỏ index dư sau kiểm tra dữ liệu.                                                                                                        |
| C05 | Single logical User trong SRS, repo đã tách `users`/`platform_users`                        | Giữ hai bảng vật lý và hai grant tables                               | SRS entity logic không bắt buộc hợp nhất auth schema. Actor evidence dùng owner kind tường minh.                                                                            |
| C06 | Scope quyền của core-auth cũ khác UC-152/153/154 và Seller Staff mới                        | Ghi các grant lệch; RBAC doc theo SRS mới                             | Review từng action/consumer trước sửa policy code; không coi screen R/W/A là grant mọi action.                                                                              |
| C07 | Các default 50%, 30 ngày, 30 phút, 2%/5 units, 500đ và các hạn debt/return                  | Tài liệu giữ default SRS, yêu cầu cấu hình/version                    | Chốt cách hiểu COUNT_TOLERANCE 2% hoặc 5 đơn vị, cut-off ngày nghỉ, partial payment/overpayment và COD rounding edge cases.                                                 |
| C08 | Baseline kho dùng chung chưa hoàn tất dù auth đã có ORCA scope                              | Không tuyên bố auth/RLS ORCA đã xong                                  | Chốt mapping kho và RLS cutover, kiểm thử migration trên DB disposable.                                                                                                     |

Tài liệu chính thức SePay mô tả checkout ký HMAC-SHA256 và IPN có `X-Secret-Key` khi merchant chọn SECRET_KEY. Bank webhook là một interface khác. Vì vậy BR-61 có dấu hiệu trộn contract provider; convention chỉ yêu cầu xác thực theo adapter/version, amount/reference/currency/state và durable deduplication. [Checkout SePay](https://developer.sepay.vn/en/cong-thanh-toan/API/don-hang/form-thanh-toan), [IPN SePay](https://developer.sepay.vn/vi/cong-thanh-toan/IPN), [Bank webhook SePay](https://docs.sepay.vn/tich-hop-webhooks.html).

## 5. Thứ tự chuyển đổi đề xuất

| Giai đoạn                       | Đầu ra                                                                                                 | Phụ thuộc và tiêu chí qua bước                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| 0 Chốt baseline                 | SRS version, auth action matrix, payment adapter, warehouse mapping                                    | Khép C01–C08 ở phần liên quan; không cần chờ optional AI.                                   |
| 1 Seller và platform scope      | Kho/account platform; RLS mới; DTO projections; role cutover                                           | Assignment revoke có hiệu lực request kế tiếp; không cross-seller/cross-warehouse leak.     |
| 2 Inbound và inventory          | Zones/bins/lots, receiving/QC/putaway, stock/reservation/movement                                      | Hai seller tranh cùng bin; 100 request tranh unit cuối; lot blocked không allocate.         |
| 3 Order và warehouse outbound   | FEFO allocation, split/COD, wave/pick/pack, packed-only dispatch, manifest                             | Quantities/COD bảo toàn; rollback toàn allocation; pick/putback có evidence.                |
| 4 Recovery và reverse           | Label uncertainty, tracking, returns, recall, count, claim                                             | Không duplicate active waybill; return đúng original lot; không auto-dispose.               |
| 5 Billing và seller settlement  | Tariff snapshots, fee ledger, invoice, verified payment, COD posting, payout                           | Replay cả tháng không đổi tổng; receipt và transfer unique; không trả tiền disputed amount. |
| 6 Edge, evidence và optional AI | n8n baseline connectors/reports, streaming reconciliation, analytics, backup drill; sau đó optional AI | UC-69/70/146 có kiểm thử riêng; core vẫn chạy khi n8n/AI tắt theo BR-46/NFR-15.             |

Billing nên được thiết kế sớm song song với outbound, vì các operation phải phát billable event ngay tại transaction boundary. Bảng trên là thứ tự đưa luồng vào nghiệm thu, không khuyến khích để việc ghi fee đến cuối mới làm.

Không đưa ra con số “sửa 20% code” hoặc số ngày migration khi chưa có dữ liệu và decomposition triển khai. WBS 256/296 man-days chỉ là planning budget đã có trong Report 2. Mức effort riêng mỗi giai đoạn phải được estimate từ backlog, coverage hiện tại và mapping dữ liệu.

## 6. Kiểm thử bắt buộc khi triển khai sau

| Nhóm                  | Bằng chứng cần có                                                                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Scope                 | Hai seller chung kho không đọc lẫn; nhân viên sai kho denied; thiếu context denied; DTO/export/label không lộ tiền hoặc secret.                                                                                                            |
| Bin và FEFO           | Putaway hai seller cùng bin chỉ một owner thắng; FEFO ties, FIFO không expiry, shelf-life, recall, quarantine; 100 concurrent last-unit reservations.                                                                                      |
| Physical workflow     | ASN không tăng sellable; receipt actual qty; confirmed putaway; partial pick; duplicate scan; manager substitution; pack thiếu measurement bị chặn.                                                                                        |
| Split và cancellation | Tối đa ba automatic parcel; thiếu stock rollback; COD exact conservation; ON_HOLD/BACKORDER không reserve; cancellation uncertain không putback sớm.                                                                                       |
| Carrier               | Timeout trước/sau tạo label; query stable reference; fallback/cancellation chắc chắn; duplicate tracking và out-of-order events.                                                                                                           |
| Returns/count/claim   | Cumulative return không vượt actual shipped qty; post-delivery/failed-delivery có cap riêng và không hoàn cùng units hai lần; original lot blocked đi quarantine; blind count; approval/evidence; compensation cap và unique CLAIM_CREDIT. |
| Finance               | Tariff effective interval không chồng; initial payment đủ mới active; callback forged/replayed/mismatched; deposit riêng; immutable invoice; no double COD credit; gross/net remittance; line disputes và payout replay.                   |
| NFR                   | 10.000 FEFO orders; 1.000.000 recon rows theo target memory/time; 70% critical-service coverage; backup/restore drill; traceability query và RLS overhead.                                                                                 |

Đợt tài liệu này không chạy nghiệp vụ, load test, RLS integration hoặc migration. Các NFR là **mục tiêu**, không phải kết quả đã đo. Kiểm tra đã thực hiện và kết quả cuối ghi ở [ORCA-SRS-VERIFICATION.md](ORCA-SRS-VERIFICATION.md) trong repo BE.

## 7. Bộ tài liệu sau chỉnh sửa

- `docs/CODE-CONVENTIONS.md`: giữ chuẩn kỹ thuật, bổ sung ORCA invariants và traceability.
- `orca_fe/convention.md`, `orca_fe/docs/RBAC_UI_SCOPE.md`, `orca_fe/AGENTS.md`: cập nhật source, role/scope, portal, field privacy và các ví dụ contract.
- `db.md`: bản đồ current-to-target, thiết kế dữ liệu theo SRS và kế hoạch chuyển đổi.
- `docs/DB-CURRENT-SCHEMA.md`: snapshot đủ 65 model/28 enum, field và relation từ source thực thi; phân loại ảnh hưởng từng model.
- `docs/ORCA-SRS-TRACEABILITY.md`: mapping toàn bộ 165 UC, 61 BR, 20 NFR và 56 entity logic tới nhóm thiết kế. Mapping không thay thế acceptance test.
- `docs/REVIEW-PLAYBOOK.md`: nguồn ORCA làm việc và cách xử lý bản cũ/placeholder.
- `docs/ORCA-SRS-VERIFICATION.md`: kết quả kiểm tra coverage, source preservation và phạm vi thay đổi.

Các bảng/field và guard DB đã có trong schema/migration working tree từ 03/10. Nhóm tiếp tục sửa service/DTO/API/UI, hoàn tất worker/RLS context, cutover dữ liệu và acceptance/NFR theo [bàn giao DB](ORCA-DB-IMPLEMENTATION-HANDOFF.md). Kiểm thử SQL không thay nghiệm thu toàn bộ sản phẩm.

## ORCA-SHARED-BIN-001 · Điều chỉnh BR-03 ngày 02/12/2026

Khu nhận hàng thường và khu lưu trữ thường được dùng chung theo tải trọng và thể tích còn lại của từng ô. Mỗi dòng tồn, lô, giao dịch và lệnh giữ chỗ vẫn thuộc tenant đã ghi. Khu cách ly và đóng gói tiếp tục dùng một seller mỗi ô. Xem [quyết định và tiêu chí nghiệm thu](../plans/ORCA-SHARED-BIN-001.md).
