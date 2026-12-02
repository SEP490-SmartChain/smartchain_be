# Sprint 5 — allocation và picking

## Picking wave display reference

`GET /v1/warehouse-ops/waves` and `GET /v1/warehouse-ops/waves/:id` expose
`displayCode` when the caller sends `displayContract=2` and the wave has a stored
reference. The format is `PICK-{WAREHOUSE_CODE}-{YYYYMMDD}-{ordinal}`. The date
comes from wave creation in `Asia/Ho_Chi_Minh`. Ordinals start at `001` and grow
beyond three digits. The warehouse code is captured at creation and remains on the
wave. A reused warehouse code continues that code's sequence for the same day.

Apply `20261130230000_pick_wave_display_code` before deploying the regenerated
Prisma client. The worker assigns the reference in the same transaction as wave
creation. Older waves continue to display the legacy shortened reference. The wave
UUID, `waveCode` (`PICK-<requestId>`), and QR scan payload formats keep their
existing contracts.

`GET /v1/warehouse-ops/waves` accepts `view=active` for all statuses except
`COMPLETED`, and `view=completed` for completed waves. The status filter runs
before cursor pagination. Use the returned cursor with the same view. Omitting
`view` keeps the unfiltered list. Warehouse and Staff assignment scope still
apply to both views.

## Bằng chứng PICK_SHORT — cập nhật UAT 22/10/2026

Ba POST endpoint mới dưới `/v1/warehouse-ops/pick-lines/:id/evidence`, có query `warehouseId`:

- `/presign`: Staff được phân công gửi contentType (PNG/JPEG/WebP), fileSizeBytes (12 byte–5 MiB), SHA-256 hex. Server tạo key ràng buộc tenant/kho/pick line/người tải và metadata ảnh; rate limit dùng port upload hiện có.
- `/confirm`: gửi evidenceKey; server kiểm tra lại role/phân công và đối chiếu byte, loại file, kích thước, checksum qua EvidenceStorage. Không tin cờ xác nhận của client.
- `/download`: Staff được giao hoặc Manager trong kho được phép đọc chỉ nhận URL riêng tư ngắn hạn cho key đã gắn với báo thiếu đúng line.

Gửi báo thiếu mới kiểm tra lại object trước khi ghi exception/P3. I/O storage nằm ngoài transaction; live assignment và durable replay được kiểm tra lại trong transaction ghi. Replay hoàn tất không phụ thuộc storage. AppModule nối UploadModule vào AllocationModule qua dynamic import; worker giữ dependency storage tùy chọn và không mở thêm quyền. Không cần migration. Mã giả cũ dùng khi UAT không trở thành ảnh tải lên và không xem được qua endpoint mới.

Nhánh BE/FE: `feat/SS-1179-allocation-pick-workflow`, tạo từ `origin/develop`.

## Nguồn và phạm vi

Đối chiếu các task Sprint 5 được giao cho `hunglcbde180535` trên Jira bằng profile Chrome hiện tại ngày 20/10/2026:

| Task                                                                            | Hiện thực                                                                                                                                                 |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [SS-1179](https://fpt-team-xpwchw4o.atlassian.net/browse/SS-1179), SS-1180–1185 | `q.order.allocate`, RuleEngine ALLOCATION, kho đủ điều kiện, một kho trước/tối đa ba kiện, COD chính xác, FEFO atomic, provenance, phí/quota theo đơn gốc |
| [SS-1186](https://fpt-team-xpwchw4o.atlassian.net/browse/SS-1186), SS-1187–1192 | Yêu cầu tạo đợt bền vững `q.pick.wave`, phân công Staff, danh sách theo bin, xác nhận quét, Swagger và UI picking                                         |
| [SS-1312](https://fpt-team-xpwchw4o.atlassian.net/browse/SS-1312)               | PICK_SHORT, bằng chứng số quan sát, spot count P3, Manager duyệt thay FEFO, giữ phần đã pick và audit                                                     |
| [SS-1313](https://fpt-team-xpwchw4o.atlassian.net/browse/SS-1313)               | Sự kiện putaway/RETURN_IN, retry theo seller/SKU, kiểm tra lại trạng thái/hold/nợ/kho/lô/tồn, FIFO và nhắc BACKORDER                                      |

SRS: `Report3_Software Requirement Specification.docx` trong thư mục Document trên [Drive dự án](https://drive.google.com/drive/folders/1yWu8O9jSpwJy2vMGhkgQQ7Ob9cEhqdJp), bản đọc ngày 20/10/2026. Các mục chính: UC-73–84, BR-13–19, BR-50, BR-52, BR-54. Bản trích nội bộ `../docs/sprint5-live-srs.txt` có SHA256 `7499a7f5af50fbc5695a8c393635d6fe4f8e86d68881b3b7b72af796853f3b43`.

## Hành vi và ranh giới

- Thiếu tồn toàn mạng: BACKORDER, không tạo kiện hay giữ hàng một phần. Hơn ba kho cần thiết: MANUAL_REVIEW. Retry và tranh tồn cuối không nhân đôi reservation.
- COD dùng số nguyên VND; kiện sau làm tròn 1.000, kiện đầu nhận phần dư và phí người nhận. Ví dụ 200.000/150.000 tiền hàng, phí 30.000 → 230.000/150.000.
- TOTAL_COST xét tối đa 256 tập kho khả thi có số kiện nhỏ nhất, phân lượng theo thứ tự xếp hạng trong từng tập. Đây là tìm kiếm có giới hạn, không khẳng định tối ưu toàn cục. Giá từ biểu cước bán được gắn với hợp đồng hiện hành; thiếu/không rõ giá loại phương án. Thể tích SKU chỉ là ước tính; số đo đóng gói vẫn quyết định cước cuối cùng.
- WITHDRAWAL chỉ phân bổ kho/lô đã lưu và COD bằng không; API/UI tiếp nhận và địa chỉ đăng ký của Owner được mô tả tại phần cập nhật UC-79 bên dưới.
- Staff chỉ xem dữ liệu vận hành và quét đợt được giao. Manager tạo đợt/duyệt thay thế; thu hồi phân công có hiệu lực trên request và transaction mới. Không trả tiền, người nhận, giá hay `expectedQty` kiểm kê cho Staff.
- Báo thiếu tạo cycle count mù; nguồn đang chờ kiểm kê bị loại khỏi allocation/pick bằng gate P3, không tự tăng/giảm tồn quan sát. Thay thế giữ lượng đã pick, giải phóng đúng phần chưa pick và giữ bằng chứng phê duyệt.
- Tạo đợt trả 202 PROCESSING với `requestId`; chỉ báo COMPLETED khi worker đã commit. Hết retry tạo trạng thái FAILED; lỗi allocation tạo exception và MANUAL_REVIEW. Đợt giới hạn 500 dòng, tối đa 50 kiện.
- Sau khi lưu yêu cầu tạo đợt, API gửi tín hiệu Redis `pick_wave` để worker đọc và đưa yêu cầu vào `q.pick.wave` ngay. Worker vẫn quét yêu cầu định kỳ mỗi 5 giây để xử lý tín hiệu bị lỡ.
- Hoàn thành pick phát bằng chứng vật lý bền vững; worker tạo `billing.service_requested`, worker billing hiện có gọi `BillingFacade.record`. Một parent SALES tính một allowance dù có nhiều kiện; WITHDRAWAL không dùng sales allowance.
- BACKORDER chỉ được retry qua luồng allocation sau kiểm tra lại điều kiện. Hold COD hiện hành được tôn trọng; tính toán/giải phóng hold rủi ro thuộc chức năng quản lý COD. Reminder được lưu bền vững và hiện trong chi tiết đơn của Seller khi đơn vẫn BACKORDER; thông báo hết hiển thị sau khi phân bổ. Reminder không hủy đơn và không giữ tồn.

## API

Base `/api/v1/warehouse-ops`, bắt buộc query `warehouseId` UUID v4; warehouse filter không cấp quyền.

| Method | Path                              | Quyền                                                                            |
| ------ | --------------------------------- | -------------------------------------------------------------------------------- |
| GET    | `/waves`, `/waves/:id`            | Manager/Staff có phân công; Staff chỉ đợt của mình                               |
| POST   | `/waves`                          | Manager, body `clientScanId`, `assigneeId`, `cutoffAt`; trả 202                  |
| GET    | `/wave-requests/:id`              | Manager có phân công                                                             |
| POST   | `/pick-lines/:id/confirm`         | Staff, `clientScanId`, `expectedVersion`, `binScan`, `skuScan`, `lotScan`, `qty` |
| POST   | `/pick-lines/:id/shortages`       | Staff, `clientScanId`, `expectedVersion`, `observedQty`, `reason`, `evidenceKey` |
| POST   | `/pick-shortages/:id/replacement` | Manager, `clientScanId`, `reason`                                                |

Sai bin/SKU/lô hoặc vượt số còn giữ trả 422. Version cũ hoặc dùng lại ID với nội dung khác trả 409. Client phải giữ nguyên ID và payload khi kết quả mạng chưa rõ; không tự tạo ID mới để retry.

## Cấu hình và triển khai

- `BACKORDER_MAX_DAYS`: 1–365, mặc định 7.
- `REPLENISHMENT_PROVINCE_REGIONS_JSON`: map tỉnh → NORTH/CENTRAL/SOUTH; nên cấu hình đầy đủ danh mục tỉnh đang hỗ trợ. Fallback hiện có chỉ gồm 01/48/79.
- `ALLOCATION_EXPIRY_RISK_VND_PER_UNIT_DAY`, `ALLOCATION_SPLIT_PENALTY_VND`: số nguyên VND không âm, mặc định 0. Rủi ro dùng số ngày còn lại dưới 30 ngày trong ước tính.
- Worker dùng login `orca_worker_app`, không SUPERUSER/BYPASSRLS; API dùng login app hạn chế. Giữ các helper SECURITY DEFINER và quyền SQL trong các migration Sprint 5.
- Migration `20261020100000`–`20261020100900` chỉ đã áp dụng trên PostgreSQL dùng một lần. Chưa apply lên database dự án. API/worker local cũ đã dừng để giải phóng Prisma DLL; cần theo quy trình migration của nhóm trước khi chạy lại với database dự án.

## Kiểm tra

```sh
node scripts/run-allocation-tests.mjs
npm exec nx -- run allocation:test --coverage --collectCoverageFrom="src/lib/services/*.ts" --runInBand
npm run check:local
```

Runner tạo/xóa container PostgreSQL 16 và Redis 7 riêng, chỉ bind loopback và database `orca_test`; không đọc `.env` hay URL DB dự án. Acceptance kiểm tra RLS thực, phân bổ lặp/tranh tồn, BACKORDER và hủy, reminder, scan/retry, shortage/replacement, quyền thu hồi, COD nhiều kiện, quota một parent, withdrawal, TOTAL_COST, nợ và lỗi queue. Unit/HTTP test kiểm tra DTO, role matrix, scope và mã lỗi.

FE kiểm tra `tsc --noEmit`, lint, format, toàn bộ test và build. Vòng render fixture ban đầu đã được bổ sung bằng luồng UI → API → PostgreSQL/Redis dùng một lần tại phần cập nhật UC-79; chưa kiểm thử JWT production hay dữ liệu dự án.

## Sửa lỗi sau QA/QC ngày 20/10/2026

- TTL release giữ nguyên bằng chứng EXPIRED và phát sự kiện `inventory.release_committed` có operation key `ttl:<reservationId>`. Relay chỉ chuyển sự kiện đã commit, đúng parent/seller và chưa được renew vào `q.order.allocate`.
- Worker khóa parent/kiện chưa được gán pick, tạo hold FEFO mới bằng `InventoryFacade.reserveFefo` với `expiredReservationId` và key `renew:<reservationId>`. Không tạo kiện mới hay đổi COD. Reservation cũ không được tái kích hoạt; journal chặn hiệu ứng lặp và giữ provenance của lô mới.
- Gia hạn giữ hàng không chiếm thêm daily-capacity slot vì dùng kiện đã tồn tại. Worker kiểm tra trạng thái hiện tại của kho, lịch nghỉ/downtime và toàn bộ eligibility tồn/lô. Đơn SALES đã ALLOCATED tiếp tục theo BR-40; BACKORDER của seller suspended vẫn không tự giải phóng.
- Không thể giữ lại đủ hàng tại kho ban đầu: rollback tất cả hold mới của lần phục hồi, chuyển parent MANUAL_REVIEW với exception `RESERVATION_RENEWAL_REQUIRED`. Không tự chuyển hàng giữa kho, đổi split/COD, hủy đơn hoặc sửa phần đã pick. Seller thấy thông báo cần ORCA kiểm tra. Việc xử lý exception sau đó thuộc workflow vận hành; không báo là đơn đã được phục hồi thành công.
- Tạo wave lọc eligibility trước giới hạn, phân trang createdAt/id qua các kiện bị loại và kiểm tra đủ qty từng fulfillment item dưới khóa. Hold hết hạn ở đầu danh sách không chặn kiện hợp lệ phía sau; giữ tối đa 50 kiện và 500 dòng.
- Withdrawal đã được tiếp nhận hợp lệ có thể phân bổ khi service SUSPENDED hoặc contract TERMINATING đã được ghi nhận, nhưng vẫn phải hết nợ, có kho/lô đã lưu và không CLOSED/PENDING_ACTIVATION/deleted/TERMINATED. Gate này không cấp quyền tạo withdrawal và không mở lại nhận đơn SALES mới.
- Unit suite kiểm tra các nhánh authorization, idempotency, allocation, scan/short/replacement, wave creation và recovery. Coverage của ba service được đo riêng; test PostgreSQL vẫn dùng role hạn chế. Acceptance bổ sung delivery qua Redis/BullMQ thật, không gọi mock queue rồi coi là integration.

## Cập nhật QA và intake UC-79 — 20/10/2026

Phạm vi hiện tại bao gồm tiếp nhận WITHDRAWAL, thay cho giới hạn chỉ phân bổ đơn đã tiếp nhận ở vòng đầu. Owner đăng ký địa chỉ trả hàng có version, chọn kho/SKU/lô đủ điều kiện và gửi yêu cầu rút hàng. Server chụp địa chỉ đã đăng ký; không nhận địa chỉ, tenant, COD hay phí tự truyền trong lệnh tạo đơn.

| Endpoint                               | Action              | Quyền        |
| -------------------------------------- | ------------------- | ------------ |
| GET `/v1/orders/withdrawals/options`   | `withdrawal.create` | SELLER_OWNER |
| GET `/v1/orders/withdrawals/locations` | `withdrawal.create` | SELLER_OWNER |
| PUT `/v1/orders/withdrawals/address`   | `withdrawal.update` | SELLER_OWNER |
| POST `/v1/orders/withdrawals`          | `withdrawal.create` | SELLER_OWNER |

Address dùng optimistic version; đăng ký lặp cùng dữ liệu sau mất phản hồi không tăng version/audit lần hai. Tạo đơn dùng clientRequestId và hash payload dưới khóa tenant: retry cùng nội dung trả đơn đã commit, đổi nội dung trả conflict. Kiểm tra quyền sống và RLS vẫn áp dụng trước replay. Đơn VALIDATED có COD/phí khách bằng 0, giữ kho/lô yêu cầu và phát order.validated atomically để worker phân bổ. Không dùng sales allowance; phí dịch vụ vẫn được ghi qua billing sau pick. Chỉ cho rút khi hết nợ, service ACTIVE/SUSPENDED, contract CONFIRMED/TERMINATING hợp lệ.

Các sửa lỗi hồi quy:

- Admission SALES kiểm tra dư nợ/hạn mức trong transaction nhận đơn, sau idempotency replay và trước ghi dữ liệu. CHANNEL dùng session_user bên trong SECURITY DEFINER để không từ chối nhầm API key hợp lệ.
- Relay đối soát job wave đã failed/completed với request còn pending sau sự cố DB; cập nhật FAILED bền vững, không để PROCESSING vô hạn hoặc tạo wave trùng.
- Form phân công FE khởi tạo giá trị rỗng rõ ràng; danh sách Staff tải bất đồng bộ không tạo lựa chọn giả.

Migration mới: `20261020101000_order_admission` và `20261020101100_seller_withdrawal`. Chỉ đã áp dụng trên PostgreSQL dùng một lần; chưa chạy migration trên DB dự án. Khi triển khai, áp dụng migration trước binary mới; rollback binary cần giữ dữ liệu withdrawal/address/audit đã tạo.

Kiểm chứng cuối: runner với `ALLOCATION_TEST_INTAKE=1` đạt 77/77 ca (62 API/flow + 15 repository intake), gồm 31 flow PostgreSQL/Redis thật; kiểm thử HTTP DTO/RBAC có mock service được phân biệt trong báo cáo. UI thật chạy Owner đăng ký địa chỉ → tạo withdrawal → chủ động mất phản hồi sau commit → retry cùng ID → Manager tạo wave → Staff pick đủ hai dòng. DB xác nhận đúng một withdrawal, child PICKED và tồn cuối 0. Danh tính và danh mục hành chính là fixture, không phải kiểm thử JWT production. BE check:local hoàn tất; FE 1.031 test, typecheck, lint, format và build đạt. Bằng chứng và giới hạn nằm trong `outputs/sprint5-review/QA-QC-FINAL-FIX-VERIFICATION.md` tại workspace cha.

## Sửa gate hợp đồng standard ngày 21/10/2026

BR-59 phân biệt STANDARD đã được Owner chấp nhận (ACCEPTED) với CUSTOM cần Admin xác nhận (CONFIRMED). Gate allocation, renewal và withdrawal tiếp nhận STANDARD/ACCEPTED hợp lệ; không yêu cầu Admin đổi trạng thái hợp đồng standard. CUSTOM/ACCEPTED vẫn bị chặn. Các kiểm tra service/status, tenant scope, công nợ và ngày hiệu lực giữ nguyên.

Migration bổ sung: `20261021192000_standard_contract_allocation`. Không sửa migration đã chạy. Hồi quy DB thật dùng app/worker role hạn chế bao gồm SALES, withdrawal, closeout khi suspended và duplicate allocation; ca STANDARD fail trên gate cũ, ca CUSTOM vẫn deny. Sau rollout, đơn từng có job completed nhưng chưa được phân bổ cần replay idempotent qua queue/worker chuẩn; không sửa thẳng trạng thái đơn hoặc số tồn.

## Sửa lỗi rà soát trước commit ngày 22/10/2026

- SS-1186: khóa parent trước wave/line, kiểm tra parent vẫn ALLOCATED và không có hold trước khi gán đợt hoặc ghi hiệu ứng scan/short/thay lô. Helper `orca_pick_parent_ready` chỉ trả boolean và kiểm tra scope kho/nhân viên được phân công; không mở quyền đọc bảng orders cho Staff. Retry cùng thao tác đã commit vẫn trả kết quả cũ sau khi xác thực quyền hiện tại.
- SS-1312: giới hạn 500 dòng áp dụng cho mỗi trang chi tiết, không áp lên tổng lịch sử sau thay lô. `GET /v1/warehouse-ops/waves/:id?warehouseId=...&cursor=<line UUID>` trả `nextCursor`; cursor phải thuộc cùng wave/kho được phép. Sắp xếp bin code/id, giữ dòng cũ để audit. FE cho xem trang tiếp/về đầu và quay về đầu sau mutation.
- Migration mới `20261022010000_pick_parent_eligibility` phải triển khai trước binary mới. Không sửa migration cũ; kiểm chứng trên PostgreSQL dùng một lần, chưa áp dụng lên DB UAT của người dùng.
- Runner integration dành 60 giây cho mỗi test nhiều transaction/fixture, không thay timeout transaction production.
