# P3 — Wave 1 decisions and source inventory (C01)

Ngày: 2026-11-13 (Asia/Ho_Chi_Minh). Trạng thái: **APPROVED-IN-SCOPE**. Người duyệt: người dùng đã duyệt bộ plan Markdown trong chat ngày 2026-11-13 và cho phép chạy C01→C12 trong phạm vi plan. Tài liệu này ghi lại các quyết định D01–D07, inventory nguồn và các điểm phải giữ `NOT VERIFIED`.

Codex Master sở hữu file này. Worker không được sửa file này hoặc tự đổi quyết định bên dưới. Thay đổi phạm vi/public contract/migration đáng kể phải cập nhật plan và xin duyệt trước.

## 0. Baseline đã xác minh

| Checkout              | Branch    | HEAD                                                                                  | Working tree khi bắt đầu                |
| --------------------- | --------- | ------------------------------------------------------------------------------------- | --------------------------------------- |
| BE `smartchain_be`    | `develop` | `fb0850f6922e145bb411709d6e42d243463b786c`                                            | sạch; chỉ untracked `PLAN.md`, `plans/` |
| FE `../smartchain_fe` | `develop` | `67de6076c2621a7f3ec95a96d67153a33236ce43`                                            | sạch                                    |
| Toolchain             |           | Node `v22.23.2`, npm `10.9.8`, Docker `29.7.2`, PostgreSQL image `postgres:16-alpine` |                                         |

- Không revert, commit, push hoặc deploy. Mọi thay đổi là file mới/untracked hoặc trong allowlist của gói, áp dụng bởi Master.
- SRS Word gốc tại path trong `docs/REVIEW-PLAYBOOK.md` **không tồn tại trên máy này**; C01 dùng `docs/SRS-SOURCE-MANIFEST.json`, `docs/ORCA-SRS-TRACEABILITY.md` và các extract đã có trong repo/outputs làm nguồn đối chiếu. Trạng thái phê duyệt báo cáo vẫn là “not independently verified” theo manifest; không tuyên bố báo cáo đã được duyệt.
- Trong quá trình Wave 1, môi trường FE thiếu 2 package đã khóa trong `package-lock.json` (`qrcode@1.5.4`, `@types/qrcode@1.5.6`) khiến `tsc`/`build`/13 test fail. Đã xác minh SHA-512 tarball khớp `integrity` trong lock, sau đó chạy `npm ci --ignore-scripts` với cache tạm (`npm_config_cache=/tmp/npm-cache`) để phục hồi đúng lockfile. Không sửa `package.json`/`package-lock.json`. Đây là baseline failure được ghi riêng, không phải lỗi P3.

## 1. Quyết định D01–D07

### D01 — SS-1148 giữ KEEP; order E2E hiện tại là evidence phải chạy lại

**Quyết định**

1. SS-1148 = **KEEP**: cycle count thuộc baseline SRS (UC-57–UC-59) và tiếp tục trong P3. Không cắt baseline để đóng ticket.
2. Order→allocation→fulfillment evidence hợp lệ phải là suite thật hiện có: `apps/api/src/app/orders/allocation.integration.spec.ts` chạy qua `node scripts/run-allocation-tests.mjs` (tùy chọn `ALLOCATION_TEST_INTAKE=1`) trên PostgreSQL/Redis disposable. Log cũ ngày 2026-11-03 (`outputs/.../evidence/R1..R2`) **không** dùng làm PASS: chạy trên working-tree không commit, không có git SHA và số test đã lệch source hiện tại.
3. Bằng chứng phải được tạo mới ở candidate SHA trong C12 (`artifacts/p3/<runId>/`) với command/cwd/exit/skip/SHA. Nếu chưa chạy, criterion là `NOT VERIFIED`.
4. Decision artifact `SS-1148-DECISION.md` nằm ngoài repo chỉ dùng làm lịch sử; quyết định có hiệu lực được ghi tại đây. Người quyết định: Codex Master theo uỷ quyền plan đã duyệt; không giả chữ ký peer/user.

**Rủi ro/điều kiện**: `run-allocation-tests.mjs` hiện không ghi artifact và có thể exit 0 khi filter chọn 0 test do `passWithNoTests` ở cấu hình Nx. C12 phải bổ sung guard/parse tương tự `scripts/p3/run-slice.mjs` trước khi dùng làm evidence (`NOT VERIFIED` cho tới lúc đó).

### D02 — Recall giữ transaction/FEFO hiện hữu, không tạo vòng `inventory ↔ allocation`

**Quyết định**

1. Giữ thiết kế hiện tại của `LotRecallService.recall` (`packages/inventory/src/lib/services/lot-recall.service.ts`): một `withOrcaContext` transaction; khóa parent order/parcel/bin/lot theo thứ tự cố định; release unpicked holds; cấp lại eligible stock **cùng tenant/kho** bằng `planFefo`/`isAllocatable` chung; picked/shortage tạo recovery exception; cập nhật lot `RECALLED` + một outbox `lot.recalled`.
2. Không thêm dependency P4/allocation vào inventory, không đọc bảng trái owner, không tạo collection/persistence layer mới. Inventory chỉ dùng `@orca/db`, `@orca/shared`, domain nội bộ.
3. C04 chỉ sửa khi regression chứng minh acceptance fail (race reserve/pick, replay, cursor/export/notice, scope). Không refactor “cho đẹp”.
4. Fixture recall phải chứng minh transaction atomic (không tạo ledger/outbox một phần) và deterministic notice dedupe theo `(lotId, parcelId)`.

**Bằng chứng nguồn**: `lot-recall.service.ts` (imports, lock order, `planFefo`, `workflowJournal`, outbox), `lot-trace.service.ts` (trace/affected/notify projections), test nền `return-recall.integration.spec.ts`.

### D03 — Reverse waybill cancellation: giữ public entry hiện có, mở rộng server-side có kiểm soát

**Quyết định**

1. Giữ nguyên public route/response hiện hành: `POST /api/v1/shipments/:id/cancel`, roles `ORCA_ADMIN|OPS_DISPATCHER`, envelope `{success,data:{result},meta}` với `result ∈ {REQUESTED, ALREADY_REQUESTED, ALREADY_CANCELLED, RETRY_SCHEDULED}`. Không thêm endpoint/state mới trong P3 (nếu cần, phải cập nhật plan và xin duyệt).
2. **Admission**: migration mới (không sửa migration cũ) tạo `orca_request_waybill_cancel` v2: giữ nguyên nhánh OUTBOUND; thêm nhánh RETURN bind đủ `shipments.direction='RETURN' AND return_order_id = job` + `booking_state='CONFIRMED'` + `active` + `tracking_number NOT NULL` + `status='LABEL_CREATED'` + return order `AUTHORIZED|IN_TRANSIT`, `authorized_by_platform_user_id NOT NULL`, `reverse_parcel NOT NULL`, `arrived_at IS NULL`, tenant/origin-warehouse khớp; **cấm** khi reverse `picked_up_at`/`delivered_at` đã có. Giữ idempotency 4 kết quả và `FOR UPDATE`.
3. **Correlation/lease**: `claimCancel`/`hasCancelIntent` phải bind cặp (`direction`, `returnOrderId` cho RETURN, `packingRecordId` cho OUTBOUND) thay vì chỉ `packingRecordId`; replay/restart dùng cùng cặp. `claim()` nhánh booking phải loại trừ `CANCEL_REQUESTED|CANCEL_UNKNOWN` (tránh race sinh shipment fallback). Không dùng trạng thái delivered của outbound để quyết định reverse handover.
4. **Relay**: `due()` không được bắt buộc `packing_record_id`; RLS discovery cho `dispatch_booking` phải thấy row cancel (`CANCEL_REQUESTED|CANCEL_UNKNOWN`) và row RETURN theo `return_order_id`, hoặc thay bằng SECURITY DEFINER claim function với scope/job hẹp. Không mở policy cho job SYSTEM khác. Đây là **blocker phải chứng minh trên disposable DB** trước khi coi D03 xong; nếu RLS hiện tại chặn cả OUTBOUND cancel, phải sửa trong C11 và test scan thật.
5. **Billing/freight reversal**: reverse fee source là `billable_events.ref_type='RETURN_ORDER'`, `ref_id=returnOrderId`, `component_key='return-freight'`. `orca_dispatch_void_freight` v2 hỗ trợ job identity `coalesce(packing_record_id, return_order_id)` và fee source theo direction; ghi `freight_fee_reversals` append-only, unique-once; reason giữ `WAYBILL_CANCELLED`. Trong P3 **không** đổi invoice/payout/seller ledger vì hiện chưa có consumer tài chính đọc reversal; đây là residual risk phải ghi `NOT VERIFIED`, không tuyên “hoàn tiền”.
6. **Uncertainty/state**: timeout/carrier unknown giữ `CANCEL_UNKNOWN`/active, retry bounded; chỉ provider confirmation mới `CANCELLED`; refusal/unknown lặp đi theo `operational_exception` hiện có. Hủy waybill **không** tự hủy return case, không tạo stock movement, không auto rebook.
7. **Test bắt buộc** (C11, file ownership tại `DEEPSEEK-WORK-ORDERS.md` mục C11): OUTBOUND không regression; RETURN confirmed/unknown/refused; restart/replay không nhân reversal; RLS scan thấy cancel row; cancel intent OUTBOUND không claim nhầm reverse shipment; migration replay + rollback/roll-forward tương thích; HTTP contract giữ 4 kết quả.

**Bằng chứng nguồn**: `packages/dispatch/src/lib/repositories/dispatch.repository.ts` (`claimCancel`/`hasCancelIntent`/`due()`/`cancelConfirmed`), `dispatch-worker.module.ts`, `dispatch.service.ts`, `apps/api/src/app/shipments/shipments.controller.ts`, migrations `20261020120000_waybill_cancel_request`, `20261020110000_freight_fee_reversal`, `20261012010100_dispatch_recovery`, `20261101010000_reverse_dispatch_notifications`, `20261102011000_reverse_freight_ledger_source`, SQL test `packages/db/prisma/tests/ss-1315-waybill-cancel.sql`.

### D04 — Privacy/data lifecycle: khóa policy; **không purge** trong P3 khi chưa có cơ chế redaction hợp lệ

**Quyết định**

1. Baseline policy lấy từ NFR-19 (`docs/ORCA-SRS-TRACEABILITY.md:297`) được khóa như sau:
   - Recipient/contact cleanup cutoff: **24 tháng** kể từ khi đơn hoàn tất giao dịch (delivered/completed/cancelled terminal), tính theo calendar cutoff tại `Asia/Ho_Chi_Minh`; tháng đang mở không bị cleanup.
   - Recall/recall-evidence: giữ tới **lot expiry + 6 tháng**; lot không có expiry, claim/dispute đang mở, return đang mở, audit/ledger bắt buộc → **hold**, không purge.
   - Field owner: `orders.recipient_*` (orders), `return_orders.pickup_address` + return lines (inventory/returns), `notification_*` recipients (inventory/iam), `users`/`platform_users` contact (iam), warehouse contact (catalog/platform).
2. **Không triển khai purge/anonymize trong P3** vì chưa có cơ chế redaction tương thích immutable/append-only: `inventory_operation_records` (chứa pickup PII trong `workflowJournal.command`), `exception_operations`, ledger/evidence/manifest/frozen count đều bảo vệ bằng trigger; plan cấm tháo trigger để redaction. Muốn purge đúng phải thiết kế correction/redaction function + migration + system-job allowlist + backup lifecycle report — vượt phạm vi plan đã duyệt, cần cập nhật plan và xin duyệt.
3. Trong P3, C10 chỉ được: ghi `docs/p3/DATA-LIFECYCLE-MATRIX.md` (state × cutoff × hold × action), viết canary privacy tests cho các surface hiện có (response/log/export/event/signed URL/DB), tooling `check-privacy-evidence.mjs` fail-closed, và spec retention ở trạng thái **PREPARED — IMPLEMENTATION PENDING**; tuyệt đối không chạy purge trên bất kỳ DB nào, không fake pass.
4. Các gap PII đã xác minh phải theo dõi: Mongo `audit_logs` giữ fullName/phone không TTL; outbox `user.profile_updated` chứa phone/fullName; worker log email trong `email.processor.ts`; OTP queue payload; `maskedPayload.content` của SePay; warehouse contact API. C10 test canary cho surface đọc được; sửa PII storage (nếu chọn) thuộc C11 và cần quyết định riêng.
5. Hệ quả acceptance: tiêu chí privacy của SS-1322 và data-lifecycle là **NOT VERIFIED / OPEN**. Không đóng ticket dựa trên “đã có spec”.

### D05 — BR-31 tolerance và count handoff/cancel

**Quyết định**

1. **BR-31 tolerance** là yêu cầu baseline (COUNT_TOLERANCE mặc định 2% hoặc 5 units), nhưng source hiện chỉ có projection `countVariancePercent` và **mọi** difference đều bắt Manager review/approve (blanket, chặt hơn ngưỡng). Hành vi blanket này **thỏa** yêu cầu “difference vượt ngưỡng phải được Manager review” dưới dạng superset; SRS không bắt buộc auto-approve dưới ngưỡng. P3 **không** thêm auto-approve/tolerance config vì (a) không nằm trong acceptance SS-1144/SS-1145/SS-1149 đã snapshot, (b) thay đổi quyền duyệt là material behavior change cần contract mới. Ghi nhận là gap đã biết (K-14) và giữ review bắt buộc.
2. **Count handoff/cancel**: không có trong SRS UC-57–UC-59, không có route/state/enum/UI (`PLATFORM|STAFF` chỉ reassign; status `PLANNED..POSTED`). Đây là known issue Sprint 9, **không phải acceptance P3**; không tự thêm route/state/feature. Hệ quả DB (claim chỉ release khi POSTED) được ghi thành residual risk vận hành, không sửa trong P3.
3. C06 acceptance chỉ gồm plan/assign/blind/scan/zero/evidence/review/reject/resnapshot/post exactly-once và regression disposal/putback; test variance chỉ kiểm projection Manager và Staff omission, không assert tolerance policy.

### D06 — NFR-18 coverage map, metric và mẫu số

**Quyết định**

1. Metric khóa: **line coverage ≥ 70% cho từng nhóm module**; vẫn báo cáo statements/branches/functions nhưng không dùng để pass/fail và **không average** giữa module.
2. Mẫu số: file production `src/lib/**/*.ts` của package, loại `*.spec.ts`, `*.test.ts`, `*.fixture.ts`, `*.d.ts`. Không tính `src/index.ts` ngoài `src/lib` và asset non-TS.
3. Module map NFR-18:
   - `rules` → package `rules`.
   - `inventory` → package `inventory`.
   - `allocation` → package `allocation` (bao gồm pick/pack fulfillment services).
   - `outbound` → packages `dispatch` + `tracking` (booking/carrier/tracking); hành vi pick/pack nằm ở `allocation` được tính cho nhóm `allocation`, không đếm trùng.
   - `billing` → package `billing`.
4. Coverage phải merge unit + integration thật, gồm coverage phát sinh từ integration spec đặt ở `apps/api` (allocation/pick/pack, dispatch, tracking) bằng mapping path Istanbul; ghi rõ numerator/denominator và danh sách file 0%/chưa execute. Không dùng `coverage/ss1321/result.json` (stale, SHA cách HEAD 109 commit) và không dùng `coverage/packages/inventory/coverage-summary.json` (unit-only, sai mẫu số).
5. C12 (hoặc C09 nếu được giao tooling) tạo/cập nhật runner đo đúng map trên, ghi `sourceCommit`/diff hash/tool versions/skip counts; kết quả chưa đo = `NOT VERIFIED`. Runner cũ `run-p2-acceptance.mjs` chỉ phủ rules+inventory và đã stale, không đủ NFR-18.

**Bằng chứng nguồn**: `jest.config.cts` các package (chỉ `coverageDirectory`, không threshold), `nx.json` (`passWithNoTests`), CI `.github/workflows/reusable-node-ci.yml` (không `--coverage`), `scripts/run-p2-acceptance.mjs`, `coverage/` hiện có, danh sách package thực tế (16 gồm `billing`).

### D07 — Browser adapter cho C08/C12

**Quyết định**

1. Repo không có `playwright`/`puppeteer`; không thêm dependency/lockfile trong P3. Adapter được duyệt: **Chrome for Testing 151 dùng sẵn trong cache máy** (`~/Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/...`, headless shell tương ứng), điều khiển bằng **CDP thuần Node built-ins** (`child_process.spawn` + `fetch` + global `WebSocket`), không thêm package.
2. C08 Wave 2 chỉ validate scenario/harness bằng `node --check` + unit test parse; **connected run** chạy ở Wave 4 trên actual FE app + actual API/worker/DB disposable do C11 cung cấp; không `route.fulfill`/mock business API; phải assert network payload/status + persisted effect qua safe fixture endpoint, screenshot/trace gắn runId/SHA, exit nonzero khi assert fail.
3. Screenshot-only (`--screenshot`) không đủ assertion → không dùng làm E2E evidence. Trình duyệt/cache ngoài repo không tái lập trên CI khác → evidence local-only; CI browser lane cần duyệt riêng (ghi `NOT VERIFIED` cho CI).

## 2. HTTP inventory trong scope (đã đối chiếu source)

Prefix ngoài cùng `/api`; controller prefix đã có `v1`. Envelope success/error cố định như `docs/CODE-CONVENTIONS.md` §7.1. Warehouse scope lấy từ path nhưng authorize bằng principal + live grant/assignment.

### 2.1 Cycle count — base `v1/warehouses/:warehouseId/inventory-workflows`

| Method/path                   | Action / role theo controller                   | Request DTO (`@orca/inventory`) | Response projection (controller/service)                    | HTTP success |
| ----------------------------- | ----------------------------------------------- | ------------------------------- | ----------------------------------------------------------- | ------------ |
| GET `counts`                  | `count_internal.read` (Staff/Manager theo RLS)  | `WorkflowListQueryDto` (cursor) | count page; Staff omission expected/variance                | 200          |
| GET `counts/options`          | `count_internal.create` + Manager               | —                               | bins/staff/skuCodes                                         | 200          |
| POST `counts`                 | `count_internal.create` + Manager               | `CountPlanDto`                  | Result + `lineCount`                                        | 201          |
| POST `counts/:id/assignment`  | `count_internal.update` + Manager               | `CountAssignmentDto`            | Result                                                      | 200          |
| POST `counts/:id/observation` | `count_internal.update` + Staff                 | `CountObservationDto`           | Result                                                      | 200          |
| POST `counts/:id/review`      | `count_internal.update` + Manager               | `WorkflowReviewDto`             | Result                                                      | 200          |
| POST `counts/:id/resnapshot`  | `count_internal.update` + Manager               | `WorkflowReviewDto`             | Result                                                      | 200          |
| POST `counts/:id/post`        | `count_adjustment.create` + Manager             | `WorkflowCommandDto`            | Result                                                      | 200          |
| POST `counts/:id/evidence`    | `count_internal.update` + Staff, query `lineId` | `WorkflowEvidenceDto`           | signed upload `{method,uploadUrl,expiresInSeconds,headers}` | 200          |
| GET `counts/evidence/:id`     | `count_internal.read`                           | —                               | signed download `{downloadUrl,expiresInSeconds}`            | 200          |
| GET `disposals`               | `disposition.read`                              | `WorkflowListQueryDto`          | disposal page                                               | 200          |
| POST `disposals`              | `disposition.create` + Seller Owner             | `DispositionRequestDto`         | Result                                                      | 201          |
| POST `disposals/:id/review`   | `disposition.update` + Manager                  | `WorkflowReviewDto`             | Result                                                      | 200          |
| POST `disposals/:id/revoke`   | `disposition.update` + Seller Owner             | `WorkflowCommandDto`            | Result                                                      | 200          |
| POST `disposals/:id/evidence` | `inventory.update` + Staff                      | `WorkflowEvidenceDto`           | signed upload                                               | 200          |
| POST `disposals/:id/execute`  | `inventory.update` + Staff                      | `DispositionConfirmDto`         | Result                                                      | 200          |
| GET `disposals/evidence/:id`  | `disposition.read` + Manager/Staff              | —                               | signed download                                             | 200          |
| GET `putback-options`         | `execution.read` + Manager                      | —                               | sources/bins + staff                                        | 200          |
| GET `putbacks`                | `execution.read`                                | `WorkflowListQueryDto`          | putback page                                                | 200          |
| POST `putbacks`               | `execution.create` + Manager                    | `PutbackRequestDto`             | Result                                                      | 201          |
| POST `putbacks/:id/retarget`  | `execution.update` + Manager                    | `PutbackRetargetDto`            | Result                                                      | 200          |
| POST `putbacks/:id/confirm`   | `inventory.update` + Staff                      | `PutbackConfirmDto`             | Result                                                      | 200          |

Lưu ý route precedence: các static route `counts/options`, `counts/evidence/:id`, `disposals/evidence/:id`, `putback-options` đã đăng ký trước route động tương ứng trong controller hiện tại; C03/C12 phải có regression precedence, không đổi thứ tự tùy ý.

### 2.2 Returns — base `v1/warehouses/:warehouseId/returns`

| Method/path                       | Action / role                           | Request DTO            | Response                                      | HTTP |
| --------------------------------- | --------------------------------------- | ---------------------- | --------------------------------------------- | ---- |
| GET `bins`                        | `returns.read` + Staff/Manager          | —                      | bin page + `truncated`                        | 200  |
| GET root                          | `returns.read`                          | `WorkflowListQueryDto` | return page (header + lines + evidence flags) | 200  |
| GET `eligible`                    | `returns.create`                        | `WorkflowListQueryDto` | eligible provenance page                      | 200  |
| POST root                         | `returns.create` (Seller Owner per RLS) | `ReturnRequestDto`     | Result                                        | 201  |
| POST `:id/authorize`              | `returns.update` + Ops                  | `ReturnAuthorizeDto`   | Result (reverse booking intent)               | 200  |
| POST `:id/arrival`                | `return_receipt.update` + Staff         | `ReturnArrivalDto`     | Result (QC deadline)                          | 200  |
| POST `:id/lines/:lineId/evidence` | `return_qc.update` + Staff              | `WorkflowEvidenceDto`  | signed upload                                 | 200  |
| GET `:id/lines/:lineId/evidence`  | `returns.read`                          | —                      | signed download                               | 200  |
| POST `:id/inspection`             | `return_qc.update` + Staff              | `ReturnInspectDto`     | Result                                        | 200  |
| POST `:id/review`                 | `return_review.update` + Manager        | `ReturnReviewDto`      | Result                                        | 200  |
| POST `:id/stock`                  | `inventory.update` + Staff              | `ReturnStockDto`       | Result (one RETURN stock movement)            | 200  |

### 2.3 Trace/recall — base `v1/warehouses/:warehouseId/trace`

| Method/path                   | Action / role              | Request                | Response (service projection)                                             | HTTP |
| ----------------------------- | -------------------------- | ---------------------- | ------------------------------------------------------------------------- | ---- |
| GET `lots/:id`                | `trace.read` + Ops         | `WorkflowListQueryDto` | TraceRow page (lot/pick/shipment provenance)                              | 200  |
| GET `parcels/:id`             | `trace.read` + Ops/Manager | `WorkflowListQueryDto` | TraceRow page (parcel reference = fulfillmentOrderId)                     | 200  |
| GET `lots/:id/affected`       | `trace.read` + Ops         | `WorkflowListQueryDto` | AffectedRow page (name/phone masked BE) + audited `recall.exported`       | 200  |
| POST `lots/:id/recall`        | `recall.update` + Ops      | `RecallLotDto`         | `{id,version,status:'RECALLED',releasedQty,reallocatedQty,recoveryCount}` | 200  |
| POST `lots/:id/notifications` | `recall.update` + Ops      | `RecallNotifyDto`      | `{queued,examined,nextCursor}`                                            | 200  |

**Gap C03 đã xác nhận**: `TracePageDto` hiện dùng `@ApiProperty({ type: [Object] })` và controller trace chưa khai báo error envelope; C03 phải thay bằng nested schema derived từ projection thật (xem generated wire của C02) và khai báo error codes theo runtime, không đổi semantics.

### 2.4 Error mapping (runtime đã đối chiếu)

`inventoryError(reason)` → code `INVENTORY.<REASON>`; category: `WAREHOUSE_REQUIRED`→VALIDATION 400, `FORBIDDEN`→AUTHORIZATION 403, `NOT_FOUND`→NOT*FOUND 404, còn lại CONFLICT 409. Exception filter map category→status theo `CATEGORY_STATUS` (`apps/api/src/app/common/http/http-exception.filter.ts`): `VALIDATION` 400, `AUTHENTICATION` 401, `AUTHORIZATION` 403, `NOT_FOUND` 404, `CONFLICT` 409, `BUSINESS_RULE` 422, `RATE_LIMIT` 429, `DEPENDENCY*\*`502/503/504,`UNEXPECTED`500. Validation pipe global`whitelist + forbidNonWhitelisted + transform`→ 400`VALIDATION.INVALID_REQUEST`. Auth guard → 401. `AUTH.FORBIDDEN`ở IAM guard khác`INVENTORY.FORBIDDEN` ở service; test phải phân biệt layer. Không map 404 để che mọi lỗi authorization.

## 3. Event/worker inventory trong scope

| Contract                                           | Producer / payload thật                                                                      | Consumer / invariant                                                                |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `return.requested`, `return.reverse_requested`     | `ReturnWorkflowService`; payload `{version:1,returnOrderId}`; outbox tenant/warehouse/return | Dispatch relay `pendingEvents` → reverse booking, idempotent; không chứa pickup PII |
| `lot.recalled`                                     | `LotRecallService`; `{version:1,lotId,operationId,releasedQty,reallocatedQty,recoveryCount}` | Cùng transaction với stock/journal; không có consumer bắt buộc trong P3             |
| `recall.exported`                                  | `LotTraceService.affected`; `{version:1,actorId,warehouseId,cursor,rowIds}`                  | PLATFORM audit; không chứa raw contact                                              |
| `recall.customer_notification`                     | `LotTraceService.notify`; `{lotId,parcelId,orderId,qty}`                                     | Deterministic id theo lot/parcel + `createMany skipDuplicates`                      |
| `q.returns.ingest` / job `ingest`                  | `ReturnsWorkerModule`; payload `{}`                                                          | Scoped `returns_ingest`/`returns.create`; bounded page 100/tick                     |
| `shipment.returned` → ingest → billing/fanout      | SQL `orca_failed_return_next`, `orca_ingest_failed_return`; dispatch/tracking outbox         | C11 phải giữ exact payload/version; không bịa từ tên event                          |
| `package.packed`                                   | PackingService; aggregate `package/packageId`                                                | Dispatch relay booking outbound                                                     |
| `return.reverse_booked`, `return.tracking_changed` | Trigger SQL reverse dispatch                                                                 | Fanout/warehouse notice; payload allowlist đóng                                     |
| Order cancellation events                          | SQL order cancellation                                                                       | Order cancellation worker; **không** phải waybill cancel                            |

Không thêm event/RPC mới theo template. Event nào chưa freeze consumer/payload là blocker của gói đó, không cho worker tự hoàn thiện contract.

## 4. Canonical dictionary (giữ nguyên như plan, đã đối chiếu source)

- `operationId` UUIDv4 ổn định cho một ý định; unknown outcome retry cùng key + payload.
- `expectedVersion` CAS; response `version` không dùng làm operation key.
- `assigneeId` input; response `assignedToPlatformUserId`; không rename.
- `warehouseId` resource scope authorize bằng principal + live grant.
- `tenantId` chỉ từ trusted context/provenance.
- `fulfillmentItemLotId` provenance; không thay bằng lotId/productId.
- `parcelId` trace = fulfillmentOrderId reference; trace lot dùng `fulfillmentOrderId`/`orderId`.
- `observedQty` 0 hợp lệ; null = chưa đếm.
- `expectedQty`/variance Manager-only; Staff omission là security assertion ở HTTP.
- `classification` QC `ACCEPTED|DAMAGED|UNKNOWN`; `destination` `SELLABLE|QUARANTINE`.
- `decision` count `APPROVE|REJECT`; return `APPROVE|CORRECT`.
- `nextCursor` UUID hoặc null trong `data`.
- `sha256` digest bytes evidence, không phải filename/metadata.

C02 generated artifacts khóa các shape này từ source: requests từ DTO class (runtime validated), responses từ controller projection; `docs/p3/contracts/manifest.json` chứa source/wire/fixture hash.

## 5. Gate 1 evidence (chi tiết tại `docs/p3/VERIFICATION.md`)

- `node scripts/p3/check-contracts.mjs`: PASS — 44 endpoints, 70 wire types, 11 runtime contract tests, tsc scripts/p3, deterministic hash/tamper negative.
- `node --test scripts/p3/run-slice.test.mjs`: PASS 14/14 (selector allowlist, zero-test, selector-escape, skipped, ANSI parsing, credential redaction).
- `node scripts/p3/run-slice.mjs C04` (spec chưa tồn tại): exit 2 `SELECTOR_SPEC_MISSING` — zero-tests không bao giờ PASS.
- `node scripts/p3/run-slice.mjs C11`: PASS — provisioning PostgreSQL 16 disposable, replay migrations + RLS bootstrap + invariants, chạy đúng 2 spec baseline (44 tests pass, 0 skip), selector coverage pass, container cleanup.
- FE: `tests/p3-contracts.test.mjs` PASS 9/9; `tsc --noEmit`, `lint`, `format:check` PASS sau khi phục hồi đúng lockfile. Baseline failure còn lại: 1 test copy tiếng Việt pre-existing (`Vietnamese order and warehouse copy avoids mixed operational English`) và lỗi build/tsc gốc do môi trường đã được phục hồi; nếu còn fail phải ghi riêng trong VERIFICATION và xử lý trước Gate 4, không tính là P3 pass.

## 6. Residual risks / NOT VERIFIED

1. SRS Word gốc/approval không xác minh được trên máy này; dùng traceability + manifest. Không tuyên bố phê duyệt báo cáo.
2. D03 RLS discovery/relay chưa chạy DB thật → phải xác minh disposable ở C11; nếu không, SS-1307/cancel không thể coi done.
3. Reverse freight reversal chưa có consumer tài chính; invoice/payout reversal ngoài phạm vi → NOT VERIFIED.
4. D04 retention/anonymization chưa triển khai; privacy/data-lifecycle acceptance của SS-1322 mở.
5. BR-31 tolerance config chưa implement (blanket review chặt hơn); count handoff/cancel ngoài scope.
6. NFR-18 chưa đo ở candidate SHA; coverage cũ stale/không đúng mẫu số.
7. Browser E2E chưa chạy; adapter local-only, CI browser lane chưa có.
8. Order E2E evidence tại HEAD chưa tạo; runner order/allocation chưa có guard 0-test/artifact → C12 phải bổ sung trước khi tuyên SS-1148.

## 7. C11 implementation notes và Gate 3 evidence (2026-11-13)

### 7.1 D03 reverse cancellation — đã implement và verify

- Migration mới `20261113100000_reverse_waybill_cancel`:
  - `orca_request_waybill_cancel` v2: giữ nguyên OUTBOUND; thêm nhánh RETURN bind `return_orders` (tenant + origin warehouse + `AUTHORIZED|IN_TRANSIT` + `arrived_at IS NULL` + authorized_by + reverse_parcel) và reverse shipment (`direction='RETURN'` + `return_order_id` + `CONFIRMED` + active + tracking + `LABEL_CREATED` + chưa `picked_up_at`/`delivered_at`). Giữ 4 kết quả idempotent.
  - `orca_dispatch_void_freight` v2: job identity theo direction (`return_order_id` cho RETURN, `packing_record_id` cho OUTBOUND); fee source `RETURN_ORDER/return-freight` hoặc `PACKING_RECORD/outbound-freight`; vẫn append-only + unique-once.
  - RLS discovery cho `dispatch_booking`: **chỉ OR thêm** nhánh cancel states vào biểu thức policy hiện hữu, giữ nguyên các nhánh `orca_p3_actor`/order-cancellation. Bản đầu rebuild policy làm mất nhánh P3 actor (phát hiện bởi integration reviewer/agent, đã sửa và verify `orca_read`/`orca_read_guard` còn `orca_p3_actor` + có `CANCEL_REQUESTED`).
- `dispatch.repository.ts`: `claimCancel`/`hasCancelIntent` bind cặp (`direction`, `returnOrderId` cho RETURN / `packingRecordId` cho OUTBOUND); `claim()` booking path loại `CANCEL_REQUESTED|CANCEL_UNKNOWN` để cancel intent không bị flip thành fallback booking.
- Không đổi public route/response; HTTP vẫn `POST /api/v1/shipments/:id/cancel` với 4 kết quả. Không tự hủy return case, không đổi stock, chỉ provider confirmation mới `CANCELLED`; timeout giữ `CANCEL_UNKNOWN` active.
- Verify thật:
  - SQL disposable suite: `run-postgres.sh` PASS — migration replay fresh+upgrade, **SS-1315 17/17**, **SS-1307 42/42**, tổng 451 NOTICE PASS.
  - Integration connected runner `run-service-billing-tests.mjs --returns --completion`: `return-recall` 15/15, `p3-completion` dispatch 10/10 (5 test mới reverse cancel), fanout 2/2, return-billing 1/1 — exit 0.
  - Residual đã ghi: `due()` vẫn yêu cầu `packing_record_id IS NOT NULL` (reverse row hiện luôn có); `freight_fee_reversals` chưa có consumer invoice/payout → không tuyên “đã hoàn tiền”; chưa có HTTP-layer test mới cho reverse (controller unit + SQL/integration đã cover repository path).
  - **Runbook vận hành (P3 không tự động hóa):** khi reverse waybill cancellation confirmed, return case giữ `AUTHORIZED/IN_TRANSIT` và **không có waybill active**; P3 không tự rebook/không tự hủy case. Ops phải xử lý ngoài UI theo runbook thủ công (liên hệ carrier/rebook qua flow mới hoặc mở operational exception theo quyết định vận hành) — đây là residual đã ghi, cần quyết định Sprint sau nếu muốn tự động hóa; không tuyên return case đã “hoàn tất”.

### 7.2 D06 trace performance — index + service projection

- Bottleneck đo được ở C09 (10k provenance): core query 12ms nhưng page latency 5–9s do nested relation loading + RLS lặp theo row; NFR ≤2000ms/page fail thật (cold 8201ms, warm 5853ms, 5 page >2s). Không nới assertion.
- Fix có evidence (plan “index nếu trace fail”):
  - Migration `20261113100100_trace_performance_indexes`: index `fulfillment_item_lots(warehouse_id,lot_id,id)`, `pick_confirmations(tenant_id,fulfillment_item_lot_id,warehouse_id)`, `shipments(tenant_id,fulfillment_order_id)`; Prisma schema cập nhật parity; `db:generate` + migrate replay PASS.
  - `LotTraceService.trace` chuyển từ nested Prisma relation-loading sang **một joined projection** (raw SQL parameterized, RLS invoker vẫn áp dụng; json_agg picks/shipments; narrow JSON bằng type guard, không `any`/cast; giữ nguyên shape/enum/nullable bằng Prisma enum types). `affected`/`notify` giữ nguyên.
- Kết quả đo lại (`run-slice C09` PASS 3/3; run mới có source binding HEAD/diff/status hash): cold first page **460.4ms**, warm **401.2ms**, max cursor page **1941.8ms** (page size 50, service call trong `withOrcaContext` restricted role, không qua HTTP); full 200-page traversal đúng/không thiếu/không trùng nhưng **`traversalWallMs = 77.7s`**.
  Định nghĩa NFR: target ≤2000ms áp dụng cho **first page/cursor page** (định nghĩa đã khóa ở PLAN §3.2); **end-to-end “10k orders <2s” là NOT VERIFIED** — thời gian full traversal được công bố riêng để không tuyên thừa, và cần người chốt cách hiểu NFR-09 nếu muốn tuyên end-to-end.
  Integrity 100-way 1 winner/99 insufficient + ledger reconcile vẫn PASS; FEFO oracle chạy **1.000 candidate/SKU trên 10 SKU (seed 10k)**, single-SKU 10k vượt budget transaction 10s → **NFR-08 single-SKU 10k NOT VERIFIED**, không tuyên đạt.
- Hệ quả: trace NFR trong phạm vi 10k baseline local đạt; vẫn phải ghi rõ profile/hardware và không suy tablet/production.

### 7.3 Gate 3 status

- Reverse cancellation D03: **PASS** (SQL + integration connected, evidence local disposable).
- Trace performance: **PASS** trên profile local (10k, PG16 disposable).
- Connected browser E2E (C08) vẫn `PREPARED — CONNECTED RUN PENDING`: chưa có orchestration FE+API+worker+DB+fixture-assert trong session này → **NOT VERIFIED**.
- C12 final verification tại working tree cuối: `node scripts/p3/check-contracts.mjs` PASS; API trace contract 16/16; slices C04/C05/C06/C09/C10 PASS (source-bound HEAD/diff/status hash); SQL suite 451 PASS (SS-1307 42/42, SS-1315 17/17); connected runner 28 test PASS exit 0; PITR drill PASS (RPO 2s/RTO 6s, corrupt chain rejected); BE `npm run check:local` PASS; FE tsc/lint/format/1553 test/build PASS.
- Gate 4 **chưa tuyên**: còn (1) connected browser C08 chưa chạy actual app/API, (2) order→allocation E2E flaky/FAIL nên D01/SS-1148 NOT VERIFIED, (3) NFR-18 coverage 5 nhóm NOT VERIFIED (runner cũ fail dưới coverage; single-SKU 10k FEFO & end-to-end NFR-09 chưa đạt định nghĩa), (4) D04 retention chưa implement, (5) UAT/peer sign-off chưa có, (6) Jira không truy cập được nên chưa transition.
- Các residual của D03/D04/D06 trong tài liệu này giữ nguyên; chỉ chuyển Jira Done khi C12 đối chiếu đủ acceptance và có sign-off cần thiết.

## 8. Review round 2 — findings và quyết định bổ sung (2026-11-13)

1. **C08 disposable lock (P1)**: connected browser chỉ chạy khi `P3_DISPOSABLE=1` + `P3_RUN_ID` hợp lệ + FE/API/fixture-assert loopback; mọi request http(s)/ws(s) bị kiểm origin qua CDP Fetch và request ngoài allowlist bị block + scenario FAIL (`NETWORK_ORIGIN_BLOCKED`); navigation kiểm origin trước/sau; fixture-assert phải trả đúng `runId`. Thêm CLI `--check-env` và `--self-test-lock`.
2. **Reverse cancel vs return ARRIVED (P2)**: worker role chỉ có SELECT trên `return_orders` (không đủ cho `FOR UPDATE`), nên thêm `orca_reverse_cancel_eligibility(uuid,uuid,uuid)` SECURITY DEFINER (guard SYSTEM/dispatch_booking/shipment.update + job_id/current_tenant + `orca_dispatch_scope`) để lock return case. `claimCancel` re-check trước khi lease; `DispatchService.cancel` re-check ngay trước carrier call; nếu return đã ARRIVED/handover → `supersedeReverseCancel` (shipment về CONFIRMED + failureCode + 1 operational_exception), trả `SKIPPED`, **không gọi carrier, không void freight**. Residual: cửa sổ race rất hẹp khi arrival commit đúng lúc carrier call đang bay — carrier refusal/handover path xử lý; ghi NOT VERIFIED cho đồng bộ tuyệt đối, test race chạy thật pass.
3. **Retry CANCEL_UNKNOWN (P2)**: `RETRY_SCHEDULED` reset `verify_count=0` + `next_attempt_at=now()` để `due()` (verifyCount<5) nhặt lại; SQL test 50/50 pass gồm case exhausted→retry→due→CANCELLED 1 reversal.
4. **Runner container lifecycle (P2)**: container id được đăng ký ngay sau `docker run`; provisioning lỗi vẫn cleanup; artifact chỉ ghi `containerRemoved=true` khi container thực sự bị xoá và có `containerId`/`cleanup`; thêm self-test `P3_SLICE_SELFTEST_FAIL_PROVISION=1` chứng minh.
5. **Source binding (P2)**: slice artifact hash toàn bộ nội dung file đã thay đổi + untracked (`files[]` sha256, `filesManifestSha256`) bên cạnh HEAD/branch/trackedDiff; run C04 final xác minh 43 file gồm migration/spec mới.
6. **Scenario receivedQty (P2)** và **FAULT-01**: matcher nhận number `receivedQty:1`; FAULT-01 được mô tả đúng là chặn request trước server, còn **server-committed-response-lost NOT VERIFIED** (cần fault injection drop response sau commit).
