# P3 — NFR-18 coverage scope (D06 lock)

Ngày khóa: 2026-11-13. Owner: Codex Master. Tài liệu này là scope/mẫu số cho NFR-18 (“≥70% coverage cho rule-engine, inventory, allocation, outbound và billing”). Nó **chưa phải bằng chứng PASS**: NFR-18 vẫn `NOT VERIFIED` cho tới khi C12 chạy measurement trên candidate SHA và ghi raw artifact.

## 1. Metric và threshold

| Hạng mục         | Khóa                                                                                                                                                                 |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Metric pass/fail | **Line coverage** (`lines.pct`) per module group.                                                                                                                    |
| Threshold        | **≥ 70.0%** mỗi nhóm; fail nếu bất kỳ nhóm nào dưới ngưỡng.                                                                                                          |
| Metric báo cáo   | lines, statements, branches, functions (đủ numerator/denominator), nhưng chỉ lines quyết định pass.                                                                  |
| Cấm              | Average % giữa các nhóm; dùng coverage của unit-only làm module metric; dùng artifact cũ không đúng candidate SHA; `passWithNoTests`; loại failure khỏi denominator. |

## 2. Mẫu số (denominator)

- Glob: `packages/<pkg>/src/lib/**/*.ts`.
- Loại trừ: `**/*.spec.ts`, `**/*.test.ts`, `**/*.fixture.ts`, `**/*.d.ts`.
- Không tính `packages/<pkg>/src/index.ts` (ngoài `src/lib`) và asset non-TS.
- Với hành vi triển khai nằm trong `apps/api` (integration spec ở API project), coverage của các file production tương ứng phải được merge vào nhóm của package sở hữu hành vi (xem §3) bằng key file path tuyệt đối; không tạo bản sao source.
- File 0%/không execute vẫn nằm trong denominator và phải liệt kê trong report.

## 3. Module map NFR-18

| Nhóm NFR-18  | Package(s) tính coverage                 | Hành vi/UC chính                                                         | Ghi chú merge                                                                       |
| ------------ | ---------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `rules`      | `packages/rules`                         | allocation/carrier rule engine, simulate/version                         | unit + integration                                                                  |
| `inventory`  | `packages/inventory`                     | stock/lot/FEFO, count, return, recall/trace, receiving/putaway           | unit + `inventory:integration`                                                      |
| `allocation` | `packages/allocation`                    | allocation/split, picking, packing (fulfillment)                         | merge integration từ `apps/api/.../allocation.integration.spec.ts` + `orders` flows |
| `outbound`   | `packages/dispatch`, `packages/tracking` | booking/cancel/relay, tracking apply, reverse dispatch, fanout producers | merge integration từ `apps/api` + package integration specs                         |
| `billing`    | `packages/billing`                       | billable events, invoices, statements/payout, COD reconciliation         | unit + `return-billing.integration` + `service-billing.integration`                 |

Không đếm trùng: pick/pack source nằm ở `allocation`; outbound chỉ gồm dispatch+tracking. Nếu một file production được import bởi hai nhóm thì vẫn chỉ tính cho package sở hữu file.

## 4. Cách tạo evidence (C12; C09 có thể cung cấp tooling)

1. Chạy unit + integration thật trên PostgreSQL/Redis disposable (`ORCA_DISPOSABLE_DB=1`), với `--coverage --collectCoverageFrom` đúng glob §2, `--passWithNoTests=false`, `--runInBand`, `--skipNxCache`; integration của inventory qua `inventory:integration`, API integration qua `api:test --testPathPatterns=...`.
2. Merge `coverage-final.json` bằng `istanbul-lib-coverage` (đã có trong repo, dùng bởi `scripts/run-p2-acceptance.mjs`) và map path cross-project về package root; không merge bằng cách cộng %.
3. Ghi `artifacts/p3/<runId>/coverage/` (raw per-project + merged) và `docs/p3/COVERAGE-SCOPE.md` cập nhật kết quả; mỗi report gồm: command, cwd, start/end UTC, exit code, BE SHA + diff hash, Node/Docker/package versions, skip count, danh sách test suite đã chạy, numerator/denominator từng metric, danh sách file 0%.
4. Chỉ dùng kết quả sinh trong run hiện tại; artifact cũ (`coverage/ss1321/*`, `coverage/packages/inventory/*`) bị invalidated. Nếu skip > 0, ghi rõ test nào và tác động coverage; không đổi skip thành pass.
5. Không chạy coverage bằng `nx run-many -t test` đơn thuần (không collect đúng glob và có `passWithNoTests`), không dùng coverage của mock DB làm integration.

## 5. Khoảng trống hiện tại (phải đóng trước Gate 4)

- Chưa có threshold/collectCoverageFrom trong jest config hay CI; CI không upload coverage thật.
- `scripts/run-p2-acceptance.mjs` chỉ phủ `rules` + `inventory`, dùng mẫu số cũ và đã stale > 100 commit; không dùng làm NFR-18 evidence.
- `outbound`/`allocation`/`billing` chưa từng có module coverage runner; coverage từ API integration chưa từng được merge.
- Số file production hiện tại (đếm sơ bộ 2026-11-13): rules 16, inventory 114, allocation 17, dispatch 17, tracking 11, billing 61 — phải đếm lại sau khi C03–C11 hoàn tất và ghi vào report.

## 6. Kết luận

NFR-18 = **NOT VERIFIED** ở thời điểm Wave 1. Chỉ khi C12 có run đúng scope trên, threshold lines ≥70% từng nhóm và raw artifact đính kèm thì mới được tuyên đạt, và vẫn phải ghi rõ skip và file 0%.

## 7. Cập nhật sau C09/C11 (2026-11-13)

- NFR trace 10k (không thuộc coverage NFR-18): PASS sau fix — cold first page 404.7ms, warm 337.2ms, max cursor page 1278.9ms (<2000ms); nguồn `artifacts/p3/run-slice/C09-2026-11-13T04-14-47-806Z/run.log`, spec sha `1a9a30f8…`.
- NFR-18 coverage: **vẫn NOT VERIFIED**. Chưa có runner merge coverage đúng map §3; `run-p2-acceptance.mjs` chỉ phủ rules+inventory và mẫu số cũ, không đủ 5 nhóm. C12 chỉ được tuyên đạt khi có run đúng glob §2, threshold lines ≥70% từng nhóm, raw artifact + danh sách file 0%.
- Ghi chú C11: thêm index `fulfillment_item_lots(warehouse_id,lot_id,id)`, `pick_confirmations(tenant_id,fulfillment_item_lot_id,warehouse_id)`, `shipments(tenant_id,fulfillment_order_id)` không làm thay đổi numerator/denominator coverage; phải đếm lại file production sau C11 khi chạy C12.

## 8. C12 coverage attempt (2026-11-13) — NOT VERIFIED

- Đã chạy `node scripts/run-p2-acceptance.mjs` tại candidate để refresh rules+inventory: runner replay migration + Redis/PG disposable, nhưng **fail trong `inventory:integration`** khi coverage instrumentation chạy toàn bộ spec integration (gồm các spec P3 mới) — lỗi trong `p3-returns.integration.spec.ts` dưới coverage/parallel state; run bị dừng, **không có result.json hợp lệ**. Không lấy số cũ thay thế.
- Nguyên nhân cần xử lý ở C12 follow-up: runner/coverage cần chọn đúng tập spec ổn định (hoặc tách spec P3 khỏi coverage target), merge cross-project coverage theo §3, và ghi source binding như `scripts/p3/run-slice.mjs`.
- Kết luận: **NFR-18 vẫn NOT VERIFIED** cho cả 5 nhóm; `coverage/ss1321/result.json` cũ (rules 77.03% lines, inventory 76.59% lines @ commit cách HEAD 109 commit) **không được dùng** làm bằng chứng candidate. Không tuyên SS-1149/SS-1322 đạt coverage.
