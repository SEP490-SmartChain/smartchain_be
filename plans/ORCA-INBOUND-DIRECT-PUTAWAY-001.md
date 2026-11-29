# ORCA-INBOUND-DIRECT-PUTAWAY-001 · Kiểm đếm xong chuyển sang cất kệ

| Mục                        | Nội dung                                                                                                                    |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Dự án và repo              | ORCA (University) · `smartchain_be`, đối chiếu client `smartchain_mobile`                                                   |
| Checkout backend           | `/Users/vtafi/Project/University/smartchain_be` · `ci/production-build-deploy` tại `ba93fca82413`                           |
| Checkout mobile            | `/Users/vtafi/Project/University/smartchain_mobile` · `feat/noti` tại `14c44af90164`                                        |
| Trạng thái ngày 29/11/2026 | Hoàn thành trong phạm vi đã duyệt · 4/4 mốc nghiệm thu đã xác minh                                                          |
| Thay đổi chưa commit       | Backend đang sửa `plans/ORCA-CI-INVENTORY-001.md`. Mobile có thay đổi đang làm, gồm UI theo lô và phần hiển thị chờ duyệt.  |
| Bằng chứng hiện có         | 45 test API nhập hàng, 52 test hồi quy mobile, 134 test tích hợp Inventory trên PostgreSQL, build và review độc lập đã qua. |
| Bước tiếp theo             | Bàn giao source backend. Chưa kiểm thử bằng thiết bị thật hoặc triển khai production.                                       |

## Quyết định nghiệp vụ

- **Đã chốt trong chat ngày 29/11/2026.** Khôi phục đường đi từ kiểm đếm đến cất kệ cho ca nhận thường. Giữ luồng nhập mã lô đã được rút gọn ở `ORCA-MOB-INBOUND-LOT-001`. Quy tắc chờ duyệt trước đây nằm trong `ORCA-ASN-POLICY-001` và commit `a6760eae`.
- **Đã chốt trong chat lúc 17:15 ICT ngày 29/11/2026.** Duyệt phiếu thủ công là tùy chọn. Nhân viên xác nhận kiểm đếm và phiếu đủ điều kiện đi tiếp sang chuẩn bị cất kệ. Backend tự hoàn tất kiểm nhận và giữ bằng chứng để quản lý tra cứu. Quyết định này áp dụng cho thao tác duyệt phiếu, còn xác minh tem có quy tắc riêng. Phạm vi ca ngoại lệ được nêu ở đề xuất bên dưới.
- **Đã duyệt trong chat ngày 29/11/2026.** Một phiếu có số lượng khớp ở mọi dòng và có một lô thực nhận khớp mã lô khai báo trên từng dòng theo dõi lô được tự hoàn tất kiểm nhận khi lô đủ điều kiện. Phạm vi đợt này là SKU chỉ theo dõi lô. Nếu có SKU bắt buộc ngày sản xuất hoặc theo dõi hạn dùng, thiếu/thừa số lượng, lô không có mã khai báo, đổi mã, tách nhiều lô trên một SKU, hoặc lô bị chặn/cách ly, phiếu theo lô tiếp tục qua luồng kho xử lý hiện có. Phiếu thường dùng nhánh hiện có. Phiếu đã chờ duyệt trước khi triển khai tiếp tục được kho xử lý theo trạng thái đã lưu. Thay đổi source chỉ ở backend.
- **Đã chốt trong chat ngày 29/11/2026.** Không chạy CI local. Sử dụng các kết quả kiểm tra đã có để bàn giao.
- **Điều kiện độc lập của bước cất.** `ORCA-WH-LABEL-001` yêu cầu quản lý xác minh tem lô và QR đúng ô kệ trước khi Staff xác nhận cất. Phạm vi đề xuất bỏ thao tác duyệt phiếu sau kiểm đếm và giữ xác minh tem. Nếu mục tiêu là Staff tự hoàn tất cả khi chưa có xác minh tem, cần quyết định mới về tác nhân và bằng chứng xác minh trước khi khóa phạm vi. App hiện quét mã kệ, còn backend lấy mã SKU/lô từ task, nên lượt quét kệ riêng lẻ không đủ bằng chứng để tự ghi đã xác minh tem lô tại kệ.

## Hiện trạng đã xác minh trước triển khai

- `MobileInboundServiceAdapter.submitCount` gọi `ReceiptCountService.record` và trả `requiresWarehouseReview: true` khi phiếu có ít nhất một SKU theo lô, hạn dùng hoặc yêu cầu ngày sản xuất. Nhánh của phiếu thường sau kiểm đếm đã có tạo đề xuất QC, duyệt dưới quyền Staff đúng kho và ghi hàng vào vị trí nhận. `MobileInboundWizard` chuyển sang bước quét kệ khi API cho phép rồi gọi `prepare-putaway`.
- Workspace kiểm đếm hiện trả mã lô, số lượng, nguồn mã, số lượng cách ly và trạng thái lô sau khi lưu. ASN cung cấp mã lô khai báo và phiên kiểm đếm có chính sách hiệu lực từng SKU. QC và review kiểm tra lại lô, trạng thái và chứng từ trong transaction. Migration `20261115223000_mobile_inbound_staff_review_and_override` đã cấp luồng tự duyệt thường cho Staff được phân công.
- `preparePutaway` vẫn đợi `APPROVED`, tồn đã ghi đủ và có tác vụ kệ hợp lệ. `confirmPutaway` và trigger `orca_putaway_require_labels` kiểm tra xác minh tem đúng ô đích. Đối chiếu UC-38 đến UC-43 và BR-10/BR-11 trong `docs/ORCA-SRS-TRACEABILITY.md`.

## Hợp đồng API và dữ liệu

- Giữ DTO, route, mã lỗi, chính sách lô/ngày đã chốt trên phiếu và xác thực của `POST .../submit-count`, `prepare-putaway` và `confirm-putaway`. Backend quyết định từ ASN, số thực đếm và lô đã ghi bền vững. Client xác nhận kiểm đếm bằng luồng hiện có.
- Trước khi tự hoàn tất, đối chiếu `MATCHED`, mọi dòng đã có bản kiểm đếm trong vòng hiện hành, lượng thực nhận khớp khai báo, và từng SKU theo lô đủ điều kiện nêu trên. So mã lô vật lý đã lưu với mã khai báo sau chuẩn hóa khoảng trắng. Lô phải có số thực nhận dương, nguồn mã bao bì và trạng thái đủ điều kiện theo QC hiện có. Kiểm tra cả lô của SKU thường trong phiếu hỗn hợp trước khi đi vào nhánh hoàn tất tự động.
- Phiếu đủ điều kiện gọi quy trình QC, tự hoàn tất kiểm nhận và ghi vào vị trí nhận hiện có, dùng chính Staff đã xác thực, đúng kho và nguyên khóa theo từng hiệu ứng. Nhật ký duyệt vẫn có thể tra cứu. Kết quả dùng nhánh thông thường của API để app tự mở bước 4. Phiếu cần kho xử lý trả `requiresWarehouseReview: true`. Khả năng quét/cất phụ thuộc trạng thái `prepare-putaway`. Tồn chỉ trở thành khả dụng bán sau xác nhận cất thực tế.
- Đối chiếu và kiểm thử các điểm gián đoạn giữa count, QC, duyệt và ghi tồn. Retry phải kiểm đúng phiếu, vòng, actor và intent trước khi tiếp tục phần còn thiếu. Không dựa vào nhánh replay hiện tại để kết luận ghi tồn đã xong, vì nhánh đó có thể trả về ngay khi tìm thấy bản duyệt. Chỉ dùng đường khôi phục hiện có nếu có bằng chứng các bước còn thiếu được chạy an toàn. Hai yêu cầu cạnh tranh phải giữ mỗi hiệu ứng số lượng tối đa một lần.

## File và chủ sở hữu

| File                                                                             | Công việc                                                                                                                                              |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/api/src/app/inventory/mobile-inbound.service-adapter.ts`                   | Codex tích hợp điều kiện vào luồng mobile hiện có và rà đường retry sau phê duyệt. Tái dùng dịch vụ kho hiện hành, quyền và transaction của Inventory. |
| `apps/api/src/app/inventory/mobile-inbound.service-adapter.spec.ts`              | Codex kiểm thử nhánh khớp lô, trường hợp chờ duyệt, đối chiếu dữ liệu đã lưu, tác dụng phụ và replay.                                                  |
| `packages/inventory/src/lib/services/receipt-review.service.integration.spec.ts` | Codex bổ sung ca Staff với SKU theo lô đúng mã qua PostgreSQL role hạn chế để xác nhận quyền và bất biến thực tế.                                      |
| `packages/inventory/README.md`, `plans/ORCA-INBOUND-DIRECT-PUTAWAY-001.md`       | Codex ghi ngoại lệ mobile, phạm vi, tiến độ và bằng chứng.                                                                                             |

`smartchain_mobile` và web dùng để đối chiếu tích hợp và chạy hồi quy. Chủ sở hữu source là Codex Master. Codex Quality Reviewer đọc diff và bằng chứng độc lập. Nếu cần đổi chính sách xác minh tem hoặc bổ sung quyền, cập nhật plan trước khi triển khai phần đó.

## Mốc nghiệm thu và kiểm tra dự kiến

1. **Nhận đủ, đúng lô.** Gửi fixture 50 sản phẩm, đúng một mã lô khai báo, bằng phiên Staff hợp lệ. Xác nhận giữ số lượng và mã lô thật, có một quyết định hoàn tất tự động cho phiếu, một bản QC và một hiệu ứng ghi tồn cho mỗi lô. Mobile vào bước 4 sau một lần xác nhận kiểm đếm và cất được khi tác vụ, kệ và tem đã đủ điều kiện.
2. **Ca cần kho xử lý.** Kiểm tra thiếu/thừa, sai mã, thiếu mã, nhiều lô, phiếu hỗn hợp, hạn/NSX, lô khóa/cách ly, quyền sai kho và thiếu video. Kiểm không tự duyệt hoặc ghi tồn cho nhánh cần kho xử lý. Giữ lỗi thiếu tem cho đúng ô kệ và kiểm phiếu thường/phiếu đã chờ duyệt từ trước.
3. **Giao dịch, replay và hồi quy.** Chạy unit adapter/controller, integration PostgreSQL dùng một lần với role ứng dụng hạn chế, format, lint/typecheck/build qua quality gate backend và hồi quy mobile. Kiểm retry sau khi mất phản hồi hoặc gián đoạn giữa duyệt và ghi tồn, khóa tái dụng khác phiếu và hai request cùng lúc.
4. **Review và bàn giao.** Review độc lập kiểm phạm vi, quyền theo kho, dữ liệu vật lý và điều kiện putaway. Ghi kết quả lệnh thực tế, lỗi, lần chạy lại và phần chưa xác minh trên thiết bị thật.

```sh
NX_DAEMON=false npm exec nx -- run api:test --runInBand --testPathPatterns=mobile-inbound --skipNxCache
node scripts/run-receipt-carton-tests.mjs
npm run check:local
git diff --check
```

Từ checkout mobile chạy `flutter test --no-pub test/inspection_count_test.dart test/inbound_navigation_test.dart test/live_auth_wizard_test.dart`. Kiểm riêng rằng phiếu tự duyệt tiến đến bước 4 và ca còn chờ xử lý giữ trạng thái đúng.

## Rủi ro và khôi phục

- Phiếu đã tự hoàn tất kiểm nhận vẫn có thể chờ quy hoạch ô kệ hoặc xác minh tem. App phải hiển thị đúng lý do nếu nghiệp vụ cất chưa sẵn sàng.
- Lưu bản kiểm đếm, quyết định duyệt và ghi tồn là các thao tác có khóa riêng. Kiểm thử tài liệu vận hành khi ghi tồn bị chặn hoặc có vòng kiểm nhận mới. Tác vụ không tự hoàn tất hay đưa tồn vào bán nếu điều kiện vật lý còn thiếu.
- Rollback bằng revert phần backend của task. Giữ nguyên các biên bản và chuyển động tồn đã ghi hợp lệ để truy vết. Tránh hoàn tác toàn bộ `a6760eae` vì commit chứa nhiều chức năng khác.

## Nhật ký triển khai ngày 29/11/2026

- Baseline `NX_DAEMON=false npm exec nx -- run api:test --runInBand --testPathPatterns=mobile-inbound --skipNxCache` đạt 22 test trên 2 suite. Sau khi thêm test, hai lần chạy ban đầu phát hiện kiểu `LotStatus` bị mở rộng trong fixture và thiếu `reflect-metadata` khi nạp module. Đã sửa fixture và thứ tự nạp. Lượt cuối cùng đạt 45 test trên 2 suite.
- Luồng tự hoàn tất phiếu theo lô sử dụng `ReceiptReviewService.finalize` để xác minh lại sự hiện diện của video trong transaction ghi quyết định. Test adapter xác minh phiếu hỗn hợp, gián đoạn trước quyết định và sau quyết định, chống dùng lại khóa ngoài đúng phiếu, cùng khóa theo hiệu ứng trong hai submit đồng thời với dịch vụ giả lập. Điều này chưa xác minh hai HTTP submit đồng thời đều trả thành công với DB thật. Với xung đột trạng thái, client có thể gửi lại cùng khóa để hoàn tất phần còn thiếu.
- `flutter test --no-pub test/inspection_count_test.dart test/inbound_navigation_test.dart test/live_auth_wizard_test.dart --reporter expanded` đạt 52 test. Không phát sinh diff mobile từ task này.
- `NX_DAEMON=false CI=true ORCA_LOW_MEMORY=1 npm exec nx -- run-many -p api inventory -t lint typecheck build runtime-check --parallel=2` thoát `0`. Nx thực hiện lint, build và runtime-check do hai project không có target `typecheck` riêng. Chạy thêm `npm exec tsc -- --noEmit --project apps/api/tsconfig.app.json` và `npm exec tsc -- --noEmit --project packages/inventory/tsconfig.lib.json`, cả hai thoát `0`.
- `NX_DAEMON=false npm run check:local` thoát `1` tại cổng Prettier của `plans/ORCA-CI-INVENTORY-001.md`, file đang sửa dở trước task. Kiểm Prettier riêng các file task và `git diff --check` đạt. Phần cổng toàn repo bị chặn đã được giữ nguyên để tránh ảnh hưởng thay đổi sẵn có.
- Reviewer độc lập kiểm tra diff cuối và chạy lại 45 test API nhập hàng, exit `0`. Không phát hiện lỗi mới chặn bàn giao. UAT bằng thiết bị thật chưa thực hiện.
- Lượt cuối `node scripts/run-receipt-carton-tests.mjs` thoát `0` trên PostgreSQL dùng một lần. API receipt/carton đạt 11 test, Inventory integration đạt 134 test trên 4 suite và Billing đạt 20 test. Một test kết nối WF-05 bị skip vì thiếu biến `ORCA_WF05_CONNECTED_API_PORT`. Ca mới chứng minh hai lần gọi `ReceiptReviewService.finalize` đồng thời ghi đúng một quyết định dưới quyền Staff trên PostgreSQL.
- `NX_DAEMON=false CI=true ORCA_LOW_MEMORY=1 npm exec nx -- run-many -p api inventory -t test --parallel=1 --maxWorkers=1` chạy trong sandbox đạt 384 test Inventory và lỗi ở các test API cần bind `127.0.0.1` (`EPERM`). Lượt chạy lại với quyền loopback đã kết thúc khi kiểm tra sau chỉ đạo dừng. Inventory đạt 384 test, API đạt 2.452 test và 215 test có điều kiện bị skip. Không khởi chạy lại lệnh `check:local` hoặc bộ kiểm thử sau chỉ đạo mới.
