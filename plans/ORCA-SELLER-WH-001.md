# ORCA-SELLER-WH-001 · Seller chọn kho khi đăng ký gói

| Thuộc tính                | Giá trị                                                                                                                                                                                                                                                                                                        |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dự án                     | ORCA / SmartChain, workspace University                                                                                                                                                                                                                                                                        |
| Backend                   | `/Users/vtafi/Project/University/smartchain_be`, `develop` tại `76e00d3a301fdf60b2e5a1cf11497714c37bef7f`, trước `origin/develop` 10 commit                                                                                                                                                                    |
| Frontend                  | `/Users/vtafi/Project/University/smartchain_fe`, `develop` tại `c516c3c4f9c960d58ddcc331a72720b00dad2270`, cùng `origin/develop`                                                                                                                                                                               |
| Checkout lúc lập kế hoạch | BE có thay đổi staged ở Billing, ASN, DB và CI thuộc các task khác. FE có diff gói dịch vụ, hợp đồng và ASN cùng các thay đổi ngoài phạm vi. Hai migration ASN `20261126130000` và `20261126140000` hiện có trong checkout, cần xác nhận có mặt trong nhánh tích hợp và thứ tự migration trước khi triển khai. |
| Trạng thái                | Đang kiểm thử hoặc review. Code BE/FE đã merge vào develop. Review 27/11/2026 yêu cầu sửa.                                                                                                                                                                                                                     |
| Cập nhật                  | 27/11/2026, giờ Việt Nam                                                                                                                                                                                                                                                                                       |
| Mốc đã xác minh           | Chưa đủ bằng chứng nghiệm thu. Có kết quả kiểm tra theo phạm vi do Antigravity ghi và kết quả review tĩnh của Codex.                                                                                                                                                                                           |
| Owner                     | Codex Master giữ phạm vi, hợp đồng API/migration và nghiệm thu. Antigravity triển khai trong hai checkout theo chỉ định của người dùng. Codex Quality Reviewer review diff độc lập sau khi có mã.                                                                                                              |
| Bước tiếp theo            | Sửa các điểm trong mục Review trên develop. Kiểm tra lại các ca được nêu và xác minh PostgreSQL, browser, staging trên môi trường đã được phép.                                                                                                                                                                |

## Mục tiêu và hiện trạng

- Seller Owner chọn kho ngay trong bước chuẩn bị đăng ký gói. Basic chọn đúng 1 kho, Standard chọn tối đa 3 kho. Khi tạo phiếu gửi hàng (ASN), danh sách chỉ hiện các kho đã chọn còn hoạt động. Mỗi ASN vẫn chọn một kho. Owner và Staff dùng cùng danh sách của Seller. Phạm vi nghiệp vụ là UC-08, UC-12, UC-31 và UC-34. [SRS traceability](../docs/ORCA-SRS-TRACEABILITY.md).
- Form chuẩn bị hợp đồng hiện lấy `warehouseAllowance` từ gói để hiển thị. `POST /commercial/signing-requests` nhận tham chiếu điều khoản, `operationKey` và hồ sơ ký. Server kiểm tra điều khoản còn hiệu lực, viết hợp đồng nháp, signing request với snapshot có hash và outbox cùng transaction. Seller Owner và ORCA Admin ký theo flow hiện có. [Form chuẩn bị](../../smartchain_fe/src/features/tenants/components/CommercialPreparationForm.tsx), [Dịch vụ hợp đồng](../packages/billing/src/lib/services/seller-contract.service.ts), [Luồng đăng ký](../packages/billing/README.md#standard-contracts-with-two-signnow-signers).
- `AsnForm` lấy các trang kho ORCA `ACTIVE` từ `GET /warehouses`. Tạo draft đã kiểm tra trạng thái dịch vụ và kho. Lúc submit API kiểm tra lại và tính quota theo gói có hiệu lực. Số kho dùng là tập kho có tồn dương hoặc có ASN đã gửi còn xử lý. Kho của ASN draft và dữ liệu nhận hàng đã gửi được giữ theo phiếu. [Form ASN](../../smartchain_fe/src/features/inbound/components/AsnForm.tsx), [Repository ASN](../packages/inventory/src/lib/repositories/prisma-asn.repository.ts), [Migration quota](../packages/db/prisma/migrations/20261126140000_asn_warehouse_quota/migration.sql).
- Đổi gói dùng `SellerPlanChange`. Owner gửi yêu cầu, Admin lên lịch, worker áp dụng vào kỳ tiếp theo theo giờ Việt Nam. Hợp đồng đã ký giữ phiên bản gốc, các đường đọc gói hiệu lực áp dụng bản đổi gói mới nhất có trạng thái `APPLIED`. Luồng đổi gói hiện kiểm tra tồn kho khi giảm hạn mức. [Dịch vụ đổi gói](../packages/billing/src/lib/services/commercial-lifecycle.service.ts), [Worker đổi gói](../packages/billing/src/lib/services/plan-change-worker.service.ts), [SS-1299](../docs/SS-1299-CONTRACT-LIFECYCLE.md).

## Quyết định nghiệp vụ

| Ngày Việt Nam | Trạng thái           | Quyết định                                                                                                                                                                                                                                                                                                                                                                               |
| ------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 26/11/2026    | Đã chốt trong chat   | Chọn kho trong bước đăng ký. Basic chọn 1 kho, Standard chọn tối đa 3 kho. Danh sách kho đích khi tạo phiếu chỉ hiện các kho đã chọn.                                                                                                                                                                                                                                                    |
| 26/11/2026    | Đã chốt khi tiếp tục | Standard chọn từ 1 đến 3 kho. Hợp đồng cũ và Enterprise chưa có cấu hình kho tiếp tục dùng danh sách hiện hành và quota đang áp dụng. Khi đăng ký mới hoặc đổi sang phiên bản Basic/Standard sau ngày áp dụng tính năng, Owner chọn kho theo quy tắc mới. Không tự chọn hoặc suy từ kho từng nhập hàng để ghi dữ liệu lịch sử.                                                           |
| 26/11/2026    | Đã chốt khi tiếp tục | Đổi gói dùng màn và quy trình sẵn có để chọn lại hoặc bổ sung kho. Danh sách mới bắt đầu cùng thời điểm gói mới có hiệu lực. Tập kho mới phải chứa các kho còn tồn hàng hoặc còn ASN đã gửi đang xử lý để Seller có thể hoàn tất công việc ở các kho đó. Nếu kho đã chọn ngừng hoạt động, ẩn kho khỏi lựa chọn ASN mới và báo rõ khi hết kho khả dụng. Phiếu đã gửi vẫn theo kho đã ghi. |

## Hợp đồng dữ liệu và API dự kiến

1. Thêm `asn_warehouse_selection` dạng JSONB nullable vào `seller_contracts` và `seller_plan_changes`, khai báo tương ứng trong Prisma. Dạng mới là `{version: 1, warehouseIds: UUID[]}`. `NULL` dành cho nguồn lịch sử chưa khai báo. Ghi UUID chuẩn hoá và sắp xếp, từ chối trùng, rỗng hoặc quá số kho. DB kiểm tra shape cơ bản, phiên bản và số lượng từ 1 đến 3. Service đối chiếu quota của phiên bản thật và đọc lại các kho hợp lệ. Lưu vào bản ghi mà luồng hiện có đã đóng băng điều khoản. Dùng migration cộng thêm, kiểm tra guard cho các field mới và quyền theo từng action. Kho được đọc theo ID và trạng thái còn hiệu lực ở mỗi lần sử dụng, kể cả khi tên hoặc trạng thái kho đã đổi.
2. Mở rộng `POST /api/v1/commercial/signing-requests` với `warehouseIds: UUID[]`. Seller Owner mới chọn kho ORCA `ACTIVE` và chưa xoá từ danh mục `/warehouses` sẵn có. API tự lấy tenant, gói và hạn mức từ danh tính và phiên bản điều khoản đã xác minh. Basic yêu cầu đúng 1, Standard yêu cầu 1–3. Trả `400 COMMERCIAL.INVALID_WAREHOUSE_SELECTION` với lỗi rõ cho danh sách thiếu, sai số lượng, trùng, ID lạ hoặc kho không còn khả dụng. Chốt tập UUID trong snapshot của intent và hợp đồng nháp cùng transaction. Cùng operation key và cùng tập UUID trả intent cũ, đổi tập UUID với key cũ trả `409 IDEMPOTENCY_CONFLICT`. Retry intent trước cutover vẫn đọc theo shape cũ. Danh sách kho là cấu hình gửi hàng và không cần thêm trường vào mẫu SignNow/PDF.
3. Mở rộng `POST /api/v1/commercial/plan-changes` với `warehouseIds`. Owner thấy các kho hiện tại để điền trước và tự xác nhận danh sách cho gói đích. Backend dùng cùng quy tắc validate tại request và kiểm lại kho còn hoạt động, tập kho cần giữ và hợp đồng hiện hành trước `APPLIED`. Nếu điều kiện thay đổi trong thời gian chờ thì dùng chuyển trạng thái từ chối hiện có và giữ danh sách đang hiệu lực. `REQUESTED`, `SCHEDULED`, `REJECTED` chưa ảnh hưởng tới tạo ASN. Hai thao tác áp dụng gói và dùng danh sách mới đi qua cùng bản ghi `APPLIED`, tránh trạng thái gói mới với danh sách cũ. Replay so sánh cả tập kho và thông tin gói đã lưu.
4. Bổ sung `GET /api/v1/asns/warehouse-options` cho Owner và Staff có `asn.create`, dùng envelope phân trang theo quy ước, `data` là `{id, code, name}[]`. Backend tự tìm hợp đồng của Seller và gói đã áp dụng theo cùng ngày nghiệp vụ và quy tắc ưu tiên sẵn có. Với nguồn đã cấu hình, lọc tập ID theo kho ORCA `ACTIVE` chưa xoá. Với nguồn legacy hợp lệ, dùng danh sách kho hiện hành. Danh sách rỗng do kho đã ngừng khác với lỗi thiếu hợp đồng hoặc đọc cấu hình lỗi. Tài khoản đã có danh sách được giới hạn theo danh sách hiệu lực trong khi rollout và hoàn tác. Nếu dữ liệu không nhất quán, trả lỗi rõ thay vì mở lại toàn bộ danh mục.
5. Chia sẻ quy tắc xác định gói và tập kho hiệu lực trong đường đọc DB phạm vi Seller, áp dụng cho API kho đích, `POST /asns`, `GET /asns/:id/submit-check`, `POST /asns/:id/submit`, sức chứa của kho đích và API gợi ý phân bổ ASN. API gợi ý lọc tập kho đầu vào trước khi tính số lượng. Tạo hoặc gửi ASN đến kho ngoài danh sách trả `409 INBOUND.ASN_WAREHOUSE_NOT_SELECTED`. Kiểm tra trong transaction sau khi giữ lock Seller để dùng dữ liệu cập nhật cùng quy tắc với thay đổi gói. Dùng RLS và guard hiện có, cấp truy cập hẹp cho resolver/worker trong phạm vi quyền hiện có. Kiểm tra quota, sức chứa, lịch kho và `serviceStatus = ACTIVE` tiếp tục áp dụng. Các đường xem, huỷ và xử lý phiếu đã gửi tiếp tục theo kho trên phiếu.
6. Bổ sung cờ khả năng chọn kho trong response catalog gói và expose danh sách kho đã lưu trên phần hợp đồng/quota của Owner với projection hẹp. FE dùng cờ capability để bật trường chọn sau khi API hỗ trợ, tránh gửi field mới sang API cũ. Revalidate gói và kho khi gửi chính thức, bất kể dữ liệu FE đã cache. Staff nhận projection kho đích từ API ASN, không dựa vào quyền đọc hợp đồng.

## Giao diện và xử lý tình huống

- Seller Owner vào **Cài đặt → Hợp đồng → Chọn gói**. Hiển thị kho bằng mã và tên có thể tìm kiếm. Basic dùng điều khiển chọn một, Standard dùng danh sách chọn nhiều và bộ đếm `N/3`. Cả hai bước chuẩn bị hợp đồng hiện có đều dùng lựa chọn kho. Có xác nhận danh sách trước khi chuẩn bị ký. Giữ lựa chọn trong lần tải lại options của cùng draft, cập nhật trạng thái kho hết khả dụng và yêu cầu chọn lại nếu cần. Phát sinh request mới khi Seller sửa tập kho của một lần gửi đã bị từ chối thật sự. Khi mạng gián đoạn, đọc lại trạng thái intent trước khi tạo operation khác.
- Màn tạo ASN dùng dữ liệu từ `warehouse-options`. Nếu chỉ có một kho hợp lệ, chọn sẵn kho đó và hiển thị rõ tên. Nếu có nhiều kho, người dùng chọn một kho. Khi chưa tải xong, lỗi API hoặc hết kho khả dụng, hiển thị đúng trạng thái và khoá thao tác tạo. Draft cũ đã gắn kho bị loại khỏi danh sách vẫn xem hoặc hủy được. Nếu kho đó không còn được phép gửi, hiển thị lỗi khi kiểm tra trước gửi và yêu cầu lập phiếu mới cho kho hợp lệ theo quy tắc phiếu hiện có.
- Giữ trang Admin cấu hình gói, biểu phí, cách tính quota, ký điện tử, hóa đơn, phân bổ xuất hàng và tồn kho hiện tại. Task thêm chọn kho cho đăng ký hoặc đổi gói và giới hạn kho đích inbound. Chọn kho không giữ chỗ vật lý hoặc tạo tồn kho. Việc đổi kho độc lập giữa kỳ và yêu cầu tự chọn lại với hợp đồng legacy đang chạy được để ngoài phạm vi này.

## Tệp dự kiến và trình tự triển khai

| Nhóm                   | Tệp và trách nhiệm                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| DB, BE                 | `packages/db/prisma/schema.prisma`, migration mới sau `20261126140000` ở `packages/db/prisma/migrations/`, DB test trong `packages/db/prisma/tests/`. Tạo field snapshot, đọc gói/kho hiệu lực, guard và grants hẹp. Đối chiếu RLS bootstrap, chỉ cập nhật nếu cần để các policy mới vẫn đúng khi chạy lại.                                                                                                                                                              |
| Commercial, BE         | `packages/billing/src/lib/dto/commercial.dto.ts`, `packages/billing/src/lib/services/{seller-contract,commercial-lifecycle,plan-change-worker,plan-catalog,commercial-usage}.service.ts`, helper domain kiểm tập kho. Swagger ở `apps/api/src/app/billing/commercial-response.dto.ts`, bản dịch `apps/api/src/app/common/i18n/translations/{en,vi}.json`, cấu hình cờ vào `.env.example`. Test cạnh service và `apps/api/src/app/billing/commercial.controller.spec.ts`. |
| ASN, BE                | `apps/api/src/app/inbound/asn.controller.ts` và spec. `packages/inventory/src/lib/{domain/asn.types.ts,domain/asn.errors.ts,services/asn.service.ts,services/allocation-suggestion.service.ts,repositories/prisma-asn.repository.ts}` cùng repository port đang dùng và `prisma-asn.repository.integration.spec.ts`. Chốt scope trước khi thêm provider hoặc thay public export.                                                                                         |
| Đăng ký và đổi gói, FE | `src/features/tenants/api/commercialApi.ts`, `components/{SellerContractOnboarding,CommercialPreparationForm,CommercialQuotaPanel}.tsx`, `hooks/useSellerCommercial.ts` và schema ký đang dùng trong `src/features/tenants/`. Một điều khiển chọn kho dùng chung trong feature nếu hai màn cần cùng UI.                                                                                                                                                                  |
| ASN, FE                | `src/features/inbound/api/asnApi.ts`, `components/{AsnForm,AsnWorkspace}.tsx`, `messages/{en,vi}.json`. Mở rộng `tests/{commercial-signing,contract-lifecycle,asn-api}.test.mjs`, dùng browser fixture local hiện có hoặc thêm case trong một runner đúng phạm vi. Cập nhật README nghiệp vụ BE và FE theo contract đã chốt.                                                                                                                                             |

Thứ tự dự kiến gồm migration và hợp đồng API, ghi nhận và áp dụng lựa chọn kho, bảo vệ các lối vào ASN, nối hai giao diện, test và review. Codex Master kiểm tra thay đổi đang có trước mỗi bước và sở hữu toàn bộ migration. Không chồng sửa các phần dịch vụ đi kèm của `ORCA-PLAN-SERVICES-001` hoặc các thay đổi ASN bên cạnh.

## Mốc nghiệm thu và cách kiểm thử

| Mốc                                 | Bằng chứng cần có                                                                                                                                                                                                                                                     |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Đăng ký Basic/Standard           | Browser chọn Basic đúng một kho, Standard chọn 1, 2 hoặc 3 kho. Khi đổi lựa chọn đến giới hạn hiển thị lỗi rõ. Backend từ chối rỗng, quá giới hạn, UUID trùng, kho lạ, kho tắt và vai trò không được đăng ký.                                                         |
| 2. Lưu theo đúng Seller và hợp đồng | Hai Seller với cùng gói có danh sách khác nhau. Snapshot và contract lưu cùng tập ID. Retry cùng tập giữ một hợp đồng, retry đổi tập nhận `409`. Signing và kích hoạt chạy theo quy trình cũ, draft chưa kích hoạt chưa tạo ASN.                                      |
| 3. Tạo và gửi ASN                   | Basic có một kho hợp lệ chỉ hiện một. Standard chọn hai hoặc ba thì hiện đúng hai hoặc ba kho còn hoạt động. Gửi thủ công UUID ngoài danh sách vào create/submit bị từ chối. Gợi ý và đọc sức chứa dùng cùng tập kho đích. Owner và Staff thấy đúng phạm vi của mình. |
| 4. Đổi gói                          | Lịch chờ dùng danh sách cũ, đến kỳ và `APPLIED` dùng danh sách mới. Chặn danh sách mới bỏ kho có tồn hoặc ASN mở, kiểm lại khi thay đổi đồng thời với lần gửi ASN. Các phiếu đã gửi vẫn xử lý được theo kho đã lưu.                                                   |
| 5. Tương thích dữ liệu              | Hợp đồng cũ/Enterprise chưa chọn tiếp tục luồng hiện hành. Kho đã đóng được ẩn khỏi danh sách ASN mới. Kho trống hoặc resolver lỗi có phản hồi rõ. Quyền cross-seller, quota, lịch kho, phí và hạn mức trước đó có regression.                                        |
| 6. Phát hành                        | Test kết hợp cặp API và FE, đăng ký mới rồi tạo ASN thử trên môi trường staging, đồng thời đọc một Seller cũ. Replay migration trên DB tạm, xác nhận không mất dữ liệu và có phương án hoàn tác.                                                                      |

Sau khi duyệt, dùng `npm exec -- nx run billing:test --testPathPatterns='seller-contract|plan-lifecycle|commercial-usage' --runInBand` và `npm exec -- nx run api:test --testPathPatterns='commercial.controller|asn.controller' --runInBand` cho HTTP và service. Với `ORCA_DISPOSABLE_DB=1` và URL owner/app của DB `*_test` dùng một lần, chạy `npm exec -- nx run inventory:integration --testPathPatterns=prisma-asn.repository.integration` cho RLS và chạy đồng thời theo [hướng dẫn Inventory](../packages/inventory/README.md). FE chạy `node --test tests/commercial-signing.test.mjs tests/contract-lifecycle.test.mjs tests/asn-api.test.mjs` và browser theo phạm vi. Chỉ lên lịch các lượt kiểm tra cần thiết trên môi trường phù hợp, ưu tiên CI từ xa đã được phép cho build/lint đầy đủ và DB integration. Không chạy CI local hoặc chạy các suite lớn song song trên máy người dùng.

## Rollout và hoàn tác

Áp dụng migration cộng thêm rồi triển khai API và FE tương thích. Kiểm tra staging và chỉ bật yêu cầu chọn kho sau khi cặp API/FE đã sẵn sàng. Làm mới asset và tab đã mở tại cutover. API trả thông báo tải lại cho tab đăng ký cũ thiếu dữ liệu. Nếu một tab ASN cũ vẫn hiện cả danh mục, guard server tiếp tục từ chối kho ngoài danh sách. Theo dõi tỉ lệ lỗi danh mục, phiên lập hợp đồng, phiếu bị chặn và các yêu cầu đổi gói bị từ chối. Dừng nhận đăng ký mới nếu phải hoàn tác giao diện, giữ lại các snapshot và guard ASN cho Seller đã chọn kho. Chỉ chuyển về binary cũ trước khi đã ghi lựa chọn đầu tiên hoặc khi có bản tương thích vẫn thực thi giới hạn cho dữ liệu đã ghi. Môi trường staging và production cần phê duyệt triển khai riêng.

## Bằng chứng lập kế hoạch

- Đã đọc Git status/HEAD của hai checkout và đối chiếu source của luồng chọn gói, kiểm soát kho ở ASN, trạng thái đổi gói và migration RLS. Các mốc trên mô tả bằng chứng cần thu thập sau khi duyệt. Trong lượt này chỉ kiểm tra văn bản kế hoạch.

- Ngày 26/11/2026, người dùng yêu cầu tiếp tục và giao Antigravity triển khai. Phạm vi dùng kế hoạch đã trình, gồm Standard chọn 1–3 kho, tương thích legacy và lựa chọn lúc đổi gói. Yêu cầu không chạy CI local áp dụng cho lần bàn giao này.

- Đã bàn giao và xác nhận Antigravity bắt đầu trong dự án University trên máy này. Bàn giao gồm đường dẫn kế hoạch, phạm vi hai checkout và giới hạn kiểm thử. [Chat Antigravity](http://127.0.0.1:49305/c/b1d2ae74-bb18-4c8f-9a4b-0403213fcf5c).

## Tiến độ triển khai `ORCA-SELLER-WH-001` (26/11/2026)

Đã triển khai xong cả BE (`smartchain_be`) và FE (`smartchain_fe`) theo thứ tự trong kế hoạch, giữ nguyên toàn bộ thay đổi đang có sẵn (staged/unstaged) của các task khác và không chạy `git commit`/`stage`/`push`/migration DB dự án hay CI local nặng.

### Các tệp đã tạo / chỉnh sửa

#### `smartchain_be`

- **Database / RLS / Migration / SQL tests**:
  - `packages/db/prisma/schema.prisma` (`asnWarehouseSelection` JSONB nullable trên `SellerContract` và `SellerPlanChange`).
  - `packages/db/prisma/migrations/20261126150000_seller_asn_warehouse_selection/migration.sql` (cột JSONB cộng thêm, trigger bất biến/chặn `CUSTOM`, hàm `orca_valid_asn_warehouse_selection`, `orca_asn_warehouse_scope()` dùng biến vô hướng, `orca_asn_warehouse_storage_capacity`, `orca_asn_warehouse_quota`, `orca_plan_change_worker_warehouse_check`; đã thêm `SET search_path = pg_catalog, public` cho các hàm guard/validate).
  - `scripts/sql/00-rls-bootstrap.sql` (cấp `EXECUTE` cho `app_user`/`orca_app` và `orca_worker_app`).
  - `packages/db/prisma/tests/seller-asn-warehouse-selection.sql` và `packages/db/prisma/tests/run-postgres.sh`.
- **Billing / Commercial**:
  - `packages/billing/src/lib/domain/asn-warehouse-selection.ts` và `packages/billing/src/lib/domain/asn-warehouse-selection.spec.ts`.
  - `packages/billing/src/index.ts`, `packages/billing/src/lib/dto/commercial.dto.ts`.
  - `packages/billing/src/lib/services/plan-catalog.service.ts` (+ `.spec.ts`).
  - `packages/billing/src/lib/services/seller-contract.service.ts` (+ `.spec.ts`).
  - `packages/billing/src/lib/services/commercial-lifecycle.service.ts`, `packages/billing/src/lib/services/plan-change-worker.service.ts` (+ `plan-lifecycle.service.spec.ts`).
  - `packages/billing/src/lib/services/commercial-usage.service.ts` (+ `.spec.ts`).
  - `packages/billing/README.md`, `.env.example` (`COMMERCIAL_WAREHOUSE_SELECTION_ENABLED=false`).
- **Inventory / Inbound / API**:
  - `packages/inventory/src/lib/domain/asn.errors.ts`, `packages/inventory/src/lib/domain/asn.types.ts`.
  - `packages/inventory/src/lib/repositories/asn-warehouse-scope.ts`, `packages/inventory/src/lib/repositories/prisma-asn.repository.ts` (+ `.spec.ts`, `.integration.spec.ts`).
  - `packages/inventory/src/lib/services/asn.service.ts` (+ `.spec.ts`), `sales-velocity.service.ts`, `allocation-suggestion.service.ts` (+ `.spec.ts`), `replenishment.integration.spec.ts`.
  - `packages/inventory/README.md`.
  - `apps/api/src/app/billing/commercial-response.dto.ts`, `apps/api/src/app/billing/commercial.controller.spec.ts`.
  - `apps/api/src/app/inbound/asn.controller.ts` (+ `.spec.ts`), `apps/api/src/app/ss-1302-route-permissions.spec.ts`.
  - `apps/api/src/app/orders/allocation.integration.spec.ts` (bổ sung `asnWarehouseSelection: Prisma.DbNull` tại 4 lời gọi `owner.sellerContract.create` copy từ bản ghi hợp đồng cũ).
  - `apps/api/src/app/common/i18n/translations/{en,vi}.json`.

#### `smartchain_fe`

- **Tenants / Commercial**:
  - `src/features/tenants/lib/warehouseSelection.ts` (chuẩn hóa, sắp xếp UUID, rule Basic đúng 1 kho / Standard 1–3 kho, phân trang kho ORCA đang hoạt động).
  - `src/features/tenants/components/PlanWarehousePicker.tsx` (Radio cho Basic, Checkbox cho Standard kèm giới hạn và checkbox xác nhận tường minh).
  - `src/features/tenants/api/commercialApi.ts`, `src/features/tenants/hooks/useSellerCommercial.ts`.
  - `src/features/tenants/components/CommercialPreparationForm.tsx`, `SellerContractOnboarding.tsx`, `CommercialQuotaPanel.tsx`.
  - `src/features/tenants/README.md`.
- **Inbound / ASN**:
  - `src/features/inbound/api/asnApi.ts` (`warehouseOptions` gọi `/v1/asns/warehouse-options` với `cache: 'no-store'`).
  - `src/features/inbound/components/AsnForm.tsx` (tự động chọn kho duy nhất ở box chỉ đọc, chặn tạo mới nếu 0 kho hợp lệ, cảnh báo draft cũ trỏ kho ngoài gói).
  - `src/features/inbound/components/AsnWorkspace.tsx` (hiển thị hướng dẫn và khóa nút gửi khi `submit-check` trả `INBOUND.ASN_WAREHOUSE_NOT_SELECTED`).
  - `src/features/inbound/README.md`.
- **Dịch & Tests FE**:
  - `messages/en.json`, `messages/vi.json`.
  - `tests/commercial-signing.test.mjs`, `tests/contract-lifecycle.test.mjs`, `tests/asn-api.test.mjs`, `tests/ss-1066-asn-browser.mjs`.

### Lệnh kiểm tra đã chạy tuần tự & kết quả thực tế

#### `smartchain_be`

1. `npm --prefix /Users/vtafi/Project/University/smartchain_be run db:validate` -> **PASS** (exit 0).
2. `npm --prefix /Users/vtafi/Project/University/smartchain_be run db:generate` -> **PASS** (exit 0, Prisma Client v6.12.0).
3. `nx run billing:test --testPathPatterns='asn-warehouse-selection|seller-contract|plan-lifecycle|commercial-usage|plan-catalog' --runInBand` -> **PASS** (`5 suites, 110/110 tests`). Sau khi chỉnh `asn-warehouse-selection.ts` và format Prettier, chạy lại `nx run billing:test --testPathPatterns='asn-warehouse-selection' --runInBand` -> **PASS** (`1 suite, 4/4 tests`).
4. `nx run inventory:test --testPathPatterns='prisma-asn\.repository\.spec|asn\.service\.spec|allocation-suggestion\.service\.spec' --runInBand` -> **PASS** (`3 suites, 14/14 tests`).
5. `nx run api:test --testPathPatterns='ss-1302-route-permissions' --runInBand` -> **PASS** (`1 suite, 949/949 tests`).
6. `nx run api:test --testPathPatterns='i18n-coverage' --runInBand` -> **PASS** (`1 suite, 4/4 tests`).
7. `nx run api:test --testPathPatterns='commercial\.controller' --runInBand` (chạy với quyền loopback ngoài sandbox) -> **PASS** (`1 suite, 33/33 tests`).
8. `nx run api:test --testPathPatterns='asn\.controller' --runInBand` (chạy với quyền loopback ngoài sandbox; sandbox chặn `connect 127.0.0.1` với `EPERM`) -> **PASS** (`1 suite, 77/77 tests`).
9. `npx eslint` phạm vi `packages/inventory/...` -> **PASS** (exit 0); `packages/billing/src/lib/domain/asn-warehouse-selection.ts` sau khi bỏ non-null assertion -> **PASS** (exit 0).
10. `npx prettier --write` trên các tệp `.ts` và `translations/{en,vi}.json` đã sửa ở BE -> **PASS** (exit 0).
11. `npx prettier --write apps/api/src/app/orders/allocation.integration.spec.ts` -> **PASS** (exit 0, `unchanged`), và `nx run api:test --testPathPatterns='allocation\.integration' --runInBand` -> **PASS** (exit 0, biên dịch TypeScript sạch sau khi bổ sung `Prisma.DbNull`; `1 suite skipped / 96 tests skipped` do không bật DB dùng một lần cục bộ).

#### `smartchain_fe`

1. `npx eslint` trên 10 tệp `.ts/.tsx` trong `src/` đã tạo/sửa -> **PASS** (0 errors, 0 warnings).
2. `npx prettier --write` trên các tệp `src/`, `messages/{en,vi}.json` và `tests/` đã tạo/sửa -> **PASS** (exit 0).
3. `npx tsc --noEmit` -> **PASS** (exit 0).
4. `node --test tests/commercial-signing.test.mjs tests/contract-lifecycle.test.mjs tests/contract-lifecycle-ui.test.mjs tests/asn-api.test.mjs` (sau lần format cuối) -> **PASS** (`70/70 tests passed`).

### Mục chưa xác minh cục bộ — giao CI từ xa / staging

1. **`npx eslint` cho 5 tệp `apps/api` BE**: Bị OOM (`heap out of memory`) ở mức giới hạn `NODE_OPTIONS=--max-old-space-size=1536` khi nạp TS project `apps/api`. Cần CI từ xa chạy lint `apps/api` và full workspace lint/typecheck/build (`billing`, `inventory`, `api`).
2. **Database migration, RLS, concurrency và Worker SQL/Prisma integration tests**: Chưa chạy cục bộ vì không bật Docker/DB tích hợp (theo quy tắc RAM thấp). Cần CI từ xa với `ORCA_DISPOSABLE_DB=1`:
   - Chạy `packages/db/prisma/tests/run-postgres.sh` (bao gồm `seller-asn-warehouse-selection.sql`, trigger `app.actor_scope`/`42501`, hàm `orca_asn_warehouse_scope`, `orca_plan_change_worker_warehouse_check`, và replay migration `20261126150000_seller_asn_warehouse_selection`).
   - Chạy `nx run inventory:integration --testPathPatterns='prisma-asn\.repository\.integration|replenishment\.integration' --runInBand` (RLS multi-tenant, race condition ASN đồng thời đổi gói, allocation suggestion có kho ngoài gói).
   - Xác minh `prisma format` / schema drift check và `nx run-many` build/typecheck trên CI.
3. **Browser E2E & Staging pair test**: Chưa mở browser thật hoặc chạy `tests/ss-1066-asn-browser.mjs` trực tiếp với Playwright/Chromium và chưa ghép API + FE thật trên staging với cờ `COMMERCIAL_WAREHOUSE_SELECTION_ENABLED=true`.
4. **Hành vi `billing` / `inventory` unit specs sau Prettier**: Đã chạy `asn-warehouse-selection.spec.ts` (4/4 PASS) sau khi sửa code + Prettier; các spec còn lại của `billing` và `inventory` chỉ thay đổi khoảng trắng bởi Prettier (`unchanged` hoặc comment/wrap), nên cần CI chạy lại toàn bộ unit suite BE.

## Review trên develop ngày 27/11/2026

Đã xác minh trực tiếp bằng `git ls-remote --refs origin refs/heads/develop` và kiểm tra commit tổ tiên.

- BE HEAD `b954ad4c` chứa `4bf8df68`, `b75d71f2`, các bản sửa `db80e781`, `68d7fa1f` và merge PR #220. [PR backend](https://github.com/SEP490-SmartChain/smartchain_be/pull/220).
- FE HEAD `c9a8d8e` chứa thay đổi `3055d2b` đã merge qua PR #155. Commit này gộp nhiều task. Review tập trung các đoạn đăng ký, đổi gói và kho đích của ORCA-SELLER-WH-001. [PR frontend](https://github.com/SEP490-SmartChain/smartchain_fe/pull/155).

Kết luận **Request changes**.

1. **P1 · Gửi lại đăng ký từ phiên cũ.** Khi một lần chuẩn bị ký có kết quả chưa rõ và Owner đổi kho, hook gọi GET hợp đồng nhưng bỏ qua kết quả và lỗi. Nếu người dùng đổi phiên trong lúc chờ, cleanup có thể bỏ signal và POST tiếp theo dùng phiên hiện tại với dữ liệu từ form cũ. Cần giữ session revision và abort signal của thao tác, dừng khi phiên đổi và xử lý kết quả đọc trước khi tạo operation key mới. Nhánh retry đổi gói cũng cần sử dụng kết quả đối soát trước khi gửi. [Hook đăng ký](../../smartchain_fe/src/features/tenants/hooks/useSellerCommercial.ts#L160), [Hook đổi gói](../../smartchain_fe/src/features/tenants/components/CommercialQuotaPanel.tsx#L193).
2. **P1 · Enterprise đổi sang Basic/Standard bị worker từ chối.** API nhận yêu cầu cho hợp đồng `CUSTOM` đang hiệu lực và lưu danh sách kho theo gói đích. Worker loại hợp đồng `CUSTOM` ngay cả khi đích là Basic/Standard và toàn bộ kho hợp lệ. Resolver ASN cũng sẽ đánh dấu `INCONSISTENT` nếu chỉ sửa worker. Cần áp dụng điều kiện theo gói đích có hiệu lực, giữ hợp đồng Enterprise chưa đổi ở chế độ legacy. [API đổi gói](../packages/billing/src/lib/services/commercial-lifecycle.service.ts#L325), [Worker đổi gói](../packages/billing/src/lib/services/plan-change-worker.service.ts#L101), [Resolver ASN](../packages/db/prisma/migrations/20261126150000_seller_asn_warehouse_selection/migration.sql#L173).
3. **P2 · Gửi ASN chờ lock qua ranh giới kỳ có thể lọt kho cũ.** Resolver lấy ngày theo `CURRENT_TIMESTAMP`, là thời điểm bắt đầu transaction. Request bắt đầu trước nửa đêm có thể đợi sau khi worker đã áp dụng danh sách mới rồi vẫn duyệt bằng ngày cũ. Cần dùng một mốc nghiệp vụ lấy sau khi giữ lock cho cả lựa chọn kho và hạn mức. [Resolver ngày hiệu lực](../packages/db/prisma/migrations/20261126150000_seller_asn_warehouse_selection/migration.sql#L79), [Đường gửi phiếu](../packages/inventory/src/lib/repositories/prisma-asn.repository.ts#L477).
4. **P2 · UUID hợp lệ dạng chữ hoa bị từ chối.** Điều kiện `includes` phân biệt hoa/thường trong khi DTO và kiểu UUID chấp nhận hai dạng. Cần so khớp UUID đã chuẩn hóa tại biên chung của luồng tạo phiếu và đọc sức chứa. [So khớp kho ASN](../packages/inventory/src/lib/repositories/asn-warehouse-scope.ts#L56).

`git diff --check` trên diff BE/FE liên quan đạt. Reviewer độc lập đối chiếu migration và gửi phát hiện trước khi phiên reviewer hết lượt. Codex kiểm lại các phát hiện theo code hiện tại. Vòng review chỉ đọc source và Git, không chạy CI local, test runtime, Docker hoặc staging. Kết quả test ở mục bàn giao là bằng chứng Antigravity ghi, chưa thay cho các ca hồi quy mới ở trên. Phiên bản remote có code và `.env.example` mặc định `COMMERCIAL_WAREHOUSE_SELECTION_ENABLED=false`; chưa xác minh cờ trên môi trường chạy thật.

## Bật chọn kho khi đăng ký trên production ngày 27/11/2026

- Theo yêu cầu người dùng, đã đặt `COMMERCIAL_WAREHOUSE_SELECTION_ENABLED=true` trong cấu hình production. Đã nạp riêng API với cùng image revision `384da5c6`. Sau khi nạp, container API báo healthy, cờ runtime là `true`, Worker giữ nguyên container.
- Đã kiểm tra bundle frontend production có màn chọn kho khi đăng ký và nhánh tự điền, khóa ô kho khi API trả đúng một kho hợp lệ. Thao tác bật cờ không cần đổi source hay phát hành lại điều khoản Basic V6.
- Hợp đồng Seller đã ký trước khi bật tiếp tục dùng danh sách kho hiện tại nếu chưa lưu lựa chọn. Ca kiểm thử còn lại là Seller mới chọn đúng một kho ở Basic V6, hoàn tất kích hoạt và xác minh ô kho khi tạo ASN. Lượt này chưa thực hiện ký hoặc tạo ASN và chưa chạy CI local.
