# ORCA-BE-MERGE-001 · Hợp nhất Seller Freight trên develop

**Dự án** ORCA University · **Repo** `smartchain_be` · **Ngày** 28/11/2026, giờ Việt Nam.

Người dùng duyệt xử lý 22 conflict trong merge local `a6760eae` với `origin/develop` `d5730726`. Git đang merge, common base `d27f373e`. Mục tiêu là giữ luồng P4 và D11 đã có, gộp phần triển khai và kiểm chứng P1–P3 từ remote. Master xử lý code và index. Một reviewer Codex đọc riêng kết quả với hai parent.

## Phạm vi file

- `apps/api-e2e/src/api/seller-freight.spec.ts`
- `apps/api/src/app/orders/seller-freight/seller-freight.controller.spec.ts`
- `apps/api/src/app/orders/seller-freight/seller-freight.controller.ts`
- `apps/api/src/app/orders/seller-freight/seller-freight.dto.ts`
- `apps/api/src/app/orders/seller-freight/seller-freight.providers.ts`
- `packages/catalog/src/lib/seller-freight/shared/ports.ts`
- `packages/db/prisma/tests/run-postgres.sh`
- `packages/dispatch/src/lib/dispatch.module.ts`
- `packages/dispatch/src/lib/seller-freight/order-lookup/order-freight.service.spec.ts`
- `packages/dispatch/src/lib/seller-freight/order-lookup/order-freight.service.ts`
- `packages/dispatch/src/lib/seller-freight/pricing/seller-quote.service.spec.ts`
- `packages/dispatch/src/lib/seller-freight/pricing/seller-quote.service.ts`
- `packages/dispatch/src/lib/seller-freight/pricing/tier-quote-evaluator.ts`
- `packages/dispatch/src/lib/seller-freight/runtime/prisma-order-freight-projection.adapter.spec.ts`
- `packages/dispatch/src/lib/seller-freight/runtime/prisma-order-freight-projection.adapter.ts`
- `packages/dispatch/src/lib/seller-freight/runtime/seller-estimate-directory.adapter.spec.ts`
- `packages/dispatch/src/lib/seller-freight/runtime/seller-estimate-directory.adapter.ts`
- `packages/dispatch/src/lib/seller-freight/runtime/seller-freight-runtime.providers.ts`
- `packages/dispatch/src/lib/seller-freight/shared/entities.ts`
- `packages/dispatch/src/lib/seller-freight/shared/index.ts`
- `packages/dispatch/src/lib/seller-freight/shared/ports.ts`
- `plans/ORCA-SELLER-FREIGHT-001.md`

## Hợp đồng, dữ liệu và nghiệm thu

- Giữ API Seller Owner hiện có. Request cũ trả shape P1–P3. Client gửi `includeDispatchReview` nhận trạng thái duyệt cước D11 và số thứ tự kiện. Giữ giá bán ORCA, quyền tenant, trạng thái vận đơn theo kiện và phí đã ghi nhận.
- Giữ COD theo kiện của P4, các trạng thái duyệt D11, khả năng chọn dịch vụ đủ điều kiện và wiring module. Đối chiếu không làm mất logic, fixtures, test hay bằng chứng chỉ có ở remote. Giữ cả test SQL P1–P3, P4 và D11 đã có trong runner khi hợp nhất script.
- Kiểm trực tiếp các spec Dispatch và API chạm merge, và test SQL freight riêng trên DB PostgreSQL tạm nếu cần đối chiếu ghi nhận. Kiểm kiểu các file TS xung đột và đặc tả E2E; kiểm cú pháp riêng script shell. Không chạy CI local hay hook commit.
- So lại diff với cả hai parent. Kiểm các marker conflict và `git diff --cached --check`. Đánh dấu đúng 22 file đã giải quyết. Giữ nguyên hai parent để đối chiếu hoặc phục hồi từng hunk. Bàn giao ở trạng thái merge chờ commit.

## Kết quả ngày 28/11/2026

- Đối chiếu đủ 22 file. Remote không có file riêng ngoài HEAD local. Catalog, migration P1–P3, lớp tra giá hãng và IAM giống hai parent. Với 20 file code/test/script có conflict, giữ đúng bản local mở rộng baseline P1–P3. Trong spec OrderFreight, giữ assertion về tracking number, carrier code và cước ghi nhận khi tắt hoặc bật dữ liệu duyệt D11. Master plan giữ các quyết định P4/D11 và nhật ký QA P1–P3 lúc 09:49.
- Dispatch `jest --config packages/dispatch/jest.config.cts --runInBand --runTestsByPath` với `order-freight.service.spec.ts`, `seller-quote.service.spec.ts`, `prisma-order-freight-projection.adapter.spec.ts`, `seller-estimate-directory.adapter.spec.ts` và `dispatch-review.service.spec.ts` đạt 40/40.
- API `jest --config apps/api/jest.config.cts --runInBand --runTestsByPath` với `seller-freight.controller.spec.ts`, `dispatch-review.controller.spec.ts` và `packed-dispatch-review.controller.spec.ts` đạt 13/13. HTTP dùng loopback tạm.
- PostgreSQL 16 tạm, cô lập mạng. Dùng `psql -X -v ON_ERROR_STOP=1 -q -f` chỉ cho `seller-freight-quote.sql` (27 điều kiện), `excel-carrier-cod.sql` (16), `seller-dispatch-review.sql` (35) và `seller-parcel-freight-reviews.sql` (21). Tổng 99 điều kiện, exit 0. Lượt đầu tới phần dữ liệu vận đơn P3 thì phát hiện thiếu fixture soạn/gửi hàng. Nạp đúng phần fixture tổng hợp của `shipping-and-provenance.sql` rồi chạy lại đạt.
- Kiểm kiểu 20 file TypeScript, gồm đặc tả E2E, với cấu hình repo và diagnostics theo tệp. Không có lỗi. Kiểm Prettier trên spec đã chỉnh và `sh -n packages/db/prisma/tests/run-postgres.sh` đạt. E2E live với mock3pl chưa chạy. Không gọi CI local, hook commit hay push.
- Reviewer độc lập đối chiếu bản hòa giải với hai parent, không có phát hiện cần chặn. Báo cáo nguồn theo playbook không có tại đường dẫn máy này. Merge được rà theo quyết định đã duyệt và master plan.
- Đã stage 22 file giải quyết cùng plan này. `git ls-files -u` rỗng, marker conflict sạch và `git diff --cached --check` đạt. Trạng thái merge chờ commit.
