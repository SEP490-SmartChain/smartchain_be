# P3 completion plan — Standard V2

Trạng thái: **APPROVED — người dùng đã duyệt bộ plan trong chat ngày 2026-11-13 và cho phép chạy C01–C12 trong phạm vi plan.**

Ngày inventory: 2026-11-12; hoàn thiện kế hoạch: 2026-11-13. Owner nghiệp vụ: P3 / `taitvde180532`. Codex Master sở hữu kế hoạch, hợp đồng, tích hợp và quyết định nghiệm thu. DeepSeek chỉ đề xuất bản vá code/test dạng văn bản; Codex kiểm tra, áp dụng và chạy kiểm thử.

## 0. Phạm vi, nguồn và quyết định kiến trúc

Mục tiêu: hoàn tất các task P3 còn mở thuộc returns, trace/recall, cycle count, demo và freeze/UAT; có bằng chứng FE → API → worker → PostgreSQL thật cục bộ. Chỉ chuyển Jira Done khi đủ acceptance của chính ticket đó.

| Checkout                    | Baseline đã đọc                                                        | Trạng thái khi inventory |
| --------------------------- | ---------------------------------------------------------------------- | ------------------------ |
| Backend `smartchain_be`     | `fb0850f6922e145bb411709d6e42d243463b786c` (`develop`)                 | Sạch                     |
| Frontend `../smartchain_fe` | `67de6076c2621a7f3ec95a96d67153a33236ce43` (`develop`, squash PR #110) | Sạch                     |

Phạm vi không phải toàn bộ backlog của đội. Các task đã Cancelled không được phục hồi; ba task legacy In Review phải kiểm tra quan hệ thay thế trước khi đóng. Không deploy, sửa credential, chạy migration/cleanup trên DB dự án hoặc production trong kế hoạch này.

Nguồn bắt buộc: [AGENTS.md](AGENTS.md), [BE conventions](docs/CODE-CONVENTIONS.md), [review playbook](docs/REVIEW-PLAYBOOK.md), [SRS manifest](docs/SRS-SOURCE-MANIFEST.json), [traceability](docs/ORCA-SRS-TRACEABILITY.md), [DB handoff](docs/ORCA-DB-IMPLEMENTATION-HANDOFF.md), Prisma schema; FE `AGENTS.md`, `src/AGENTS.md`, `convention.md`, `docs/DESIGN_SYSTEM.md`, `docs/RBAC_UI_SCOPE.md`. Report 3 là baseline làm việc theo repo; không tự ghi rằng đã có phê duyệt nghiệp vụ độc lập.

Bộ kế hoạch gồm:

- [Inventory và hợp đồng](plans/p3/CONTRACTS-AND-INVENTORY.md): routes, payload, invariants, dictionary, compiler lock.
- [Work orders và master prompts](plans/p3/DEEPSEEK-WORK-ORDERS.md): ownership, acceptance, mẫu giao việc theo từng gói.
- File này: scope Jira, lịch thực thi, gates, bằng chứng và điều kiện Done.

### 0.1 Áp dụng V2 vào kiến trúc hiện hữu

1. Giữ NestJS/Nx modular monolith, Prisma/PostgreSQL và React/Vite/Zod. Không tạo `CollectionPort`, collection map, microservice hay lớp persistence mới. Prisma schema/client là hợp đồng DB có kiểu; DTO, service projection và OpenAPI là hợp đồng HTTP.
2. C02 khóa request/response bằng TypeScript, fixture dùng chung và kiểm tra runtime. FE không import source BE tại runtime. Fixture/generated wire artifact có checksum và hai SHA; không để hai agent tự viết hai bản contract.
3. Độc quyền **file thực tế**, không dời source sang thư mục giả để khớp template. Module Nest hiện hữu được tái sử dụng; test khởi tạo DI bằng `TestingModule`/harness sẵn có. Không bắt mọi feature thêm `Cxx_CONTROLLERS` khi root đã wiring đúng.
4. File dùng chung, schema/migration, IAM, module root, lockfile và cấu hình chỉ Master được áp dụng tuần tự. Kiểm allowlist và hash trước mỗi patch; không `chmod` cả workspace.
5. Compiler bắt sai shape/type nhưng không chứng minh semantics, RLS, race hoặc mapping JSON. Các gate DB/HTTP/browser là bắt buộc.

### 0.2 Bằng chứng hiện tại và giả định cần đóng

- **Đã có code:** FE PR #110 đã merge; tạo/giao kế hoạch, scan observation và CountsPage không còn là phần chưa viết. Test hiện có dùng mock fetch, chưa chứng minh kết nối BE thật.
- **Đã có code:** recall gọi `planFefo`/eligibility chung và cấp lại tồn trong transaction. Việc không gọi trực tiếp P4 không đủ để kết luận chưa code. C01 đối chiếu câu chữ Jira với ranh giới SRS trước khi đổi dependency.
- **Gap thấy trong source:** `TracePageDto.items` đang `object[]`/Swagger `Object`; controller trace thiếu khai báo error envelope. C03 phải sửa và kiểm schema so với HTTP thật.
- **Bằng chứng lịch sử:** tài liệu R6 từng ghi browser E2E, benchmark và coverage còn thiếu; tài liệu đó không phản ánh tất cả thay đổi mới. PITR hiện đã có runner restore schema/app thật, không coi lỗi drill giả từ review cũ là lỗi hiện tại.
- **Quyết định lịch sử:** SS-1148 đã có KEEP. Kế hoạch giữ cycle count, xác minh lại order E2E; không cắt baseline chỉ để đóng ticket.
- **Gap reverse cancel đã xác minh:** `orca_request_waybill_cancel` chỉ nhận direction OUTBOUND; `claimCancel`/`hasCancelIntent` tìm bằng `packingRecordId`, trong khi reverse job dùng `returnOrderId`; relay và freight reversal cũng cần phân nhánh đúng nguồn. SS-1307 cần nối entry + correlation + cancellation outcome, không chỉ thêm nút FE. C11 giữ lane xuyên dispatch/SQL này.
- **Cần chốt thêm:** retention/anonymization thực thi, tolerance BR-31 và phạm vi NFR coverage. C01 phải ghi kết luận bằng source/SRS; không giao worker tự thiết kế.

## 1. Ma trận task → gói → điều kiện hoàn tất

Trạng thái dưới đây là snapshot Jira của lượt audit trước kế hoạch; phải đọc lại trước transition. `Có code` không đồng nghĩa `Đủ acceptance`.

| Jira    | Snapshot / nội dung còn lại                    | Gói                | Điều kiện Done                                                                                                     |
| ------- | ---------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------ |
| SS-1102 | Epic P3, To Do                                 | C12                | Mọi child baseline đủ bằng chứng; dependency/ngoại lệ được ghi rõ                                                  |
| SS-1134 | Parent returns, To Do                          | C05, C08, C11, C12 | Failed-delivery và post-delivered return, QC, stock/billing/event, màn 5 chạy đủ                                   |
| SS-1139 | Parent trace/recall, To Do                     | C03, C04, C08, C12 | Trace hai chiều, recall, affected export/notice, scope và shortage đúng                                            |
| SS-1140 | Trace/reallocate, To Do; logic đã có           | C01, C04           | Kiểm eligibility/atomicity/race, same-warehouse replacement, picked/shortage exception; mapping P4 được Codex chốt |
| SS-1142 | Swagger, To Do; gap cụ thể                     | C02, C03           | Typed nested schemas, request/response/error code đúng runtime, contract regression                                |
| SS-1307 | Post-delivered returns, To Do                  | C01, C05, C08, C11 | Window/cap, reverse booking/cancel/uncertainty, QC/review/stock, audit và peer review đủ                           |
| SS-1144 | Parent cycle count, To Do                      | C06, C07, C08      | Plan → assign → blind count → review → post/recount, scope/ledger đúng                                             |
| SS-1145 | Blind count, To Do; FE/BE đã có                | C06, C07, C08      | Staff không nhận expected/variance ở HTTP lẫn UI; scan/evidence/count zero hoạt động                               |
| SS-1148 | Scope decision, To Do                          | C01, C12           | Chuyển KEEP và bằng chứng order E2E hiện tại vào repo; ghi người quyết định, không cần thêm feature                |
| SS-1149 | Tests, To Do                                   | C02–C07, C11       | Unit + HTTP + PostgreSQL/RLS/concurrency thật, không skip; có command/log/candidate SHA                            |
| SS-1150 | Parent demo màn 4–5 + FEFO, To Do              | C08, C09, C12      | Demo thật đủ vai trò; nối bằng chứng SS-1152 và chạy regression liên quan                                          |
| SS-1151 | E2E màn 4–5, To Do                             | C08, C11, C12      | Browser dùng API thật; ảnh/trace/network và DB assertions trên cùng run                                            |
| SS-1322 | Freeze/UAT, To Do                              | C09–C12            | Integrity, performance, recovery, privacy, coverage, UAT và smoke sau sửa đạt; sign-off còn thiếu phải giữ mở      |
| SS-439  | Legacy RLS, In Review; parent SS-438 Cancelled | C01, C12           | Xác định acceptance còn hiệu lực hay đã thay thế; chỉ Done nếu đạt, không suy từ trạng thái parent                 |
| SS-440  | Legacy Swagger, In Review                      | C01, C03, C12      | Map phạm vi cũ → bằng chứng hiện hành; không đóng cả ticket bằng một endpoint                                      |
| SS-441  | Legacy tests, In Review                        | C01, C12           | Map tiêu chí cũ → test hiện hành và kết quả thật                                                                   |

Đã chuyển Done trong lượt trước: SS-1135, SS-1136, SS-1137, SS-1138, SS-1141, SS-1143, SS-1146, SS-1147, SS-1152. Giữ trong regression, không mặc định làm lại. Jira từng có status Done nhưng Resolution Unresolved; không tự sửa workflow toàn dự án để xử lý điều đó.

## 2. Bốn wave và dependency DAG

```mermaid
flowchart TD
  A[C01 Codex inventory và chốt quyết định] --> B[C02 contract types và canonical fixtures]
  B --> G1{Gate 1}
  G1 --> C[C03 Swagger]
  G1 --> D[C04 recall]
  G1 --> E[C05 returns]
  G1 --> F[C06 count BE]
  G1 --> H[C07 count FE]
  G1 --> I[C08 browser scenarios]
  G1 --> J[C09 integrity và performance]
  G1 --> K[C10 privacy và recovery]
  C & D & E & F & H & I & J & K --> G2{Gate 2}
  G2 --> L[C11 runtime và thay đổi xuyên domain tuần tự]
  L --> G3{Gate 3}
  G3 --> M[C12 tích hợp coverage UAT]
  M --> Q[Codex reviewer độc lập và regression sau fix]
  Q --> G4{Gate 4 và cập nhật Jira}
```

Tám gói là đơn vị trách nhiệm, không phải lệnh chạy tám agent đồng thời. Dùng tối đa số slot thực có; ghép nhóm chạy hữu ích theo dependency. C08/C09 có thể viết scenario/measurement harness độc lập ở Wave 2; kết quả connected E2E/performance cuối chỉ được chốt sau C11. Không yêu cầu một gate chạy được harness chưa xây ở wave sau.

### Wave 1 — C01 + C02, một Codex owner

**C01:** kiểm lại SHA, working tree, nguồn SRS/UC/BR, Jira acceptance và code lân cận; ghi `plans/p3/DECISIONS.md` cùng bảng endpoint/event/error hoàn chỉnh theo scope. Đóng các quyết định:

- D01: SS-1148 KEEP; order E2E hiện tại là evidence cần chạy, không dùng log cũ làm PASS mới.
- D02: recall giữ transaction/FEFO hiện hữu nếu đáp ứng baseline; không tạo vòng `inventory ↔ allocation`.
- D03: reverse cancellation P5: ưu tiên mở rộng entry shipment-cancel hiện có với cùng quyền Ops/Admin + live warehouse scope, giữ contract OUTBOUND; correlation RETURN bằng `returnOrderId` và direction. Không dùng trạng thái delivered của outbound để quyết định reverse đã handover. Chốt reverse handover/arrival eligibility theo tracking source, lease fencing, relay/replay và billing reversal đúng fee source trước patch. Timeout giữ active/unknown, chỉ provider confirmation cho CANCELLED; không tự hoàn tất/cancel return case hoặc tạo stock movement khi chỉ hủy waybill. Nếu cần endpoint/state mới, phải cập nhật plan và xin duyệt thay đổi public contract đó.
- D04: inventory privacy: field owner, cutoff recipient 24 tháng, recall evidence tới expiry +6 tháng theo baseline; no-expiry/active claim/dispute phải hold. Chốt timezone/calendar cutoff, job principal/action, bounded cursor/checkpoint, redaction vs immutable audit, backup retention. Không có đủ policy thì criterion còn mở, không tự purge.
- D05: xác nhận BR-31 tolerance và count handoff/cancel có phải acceptance hiện hành. Không tự thêm feature Sprint 9 từ known-issues cũ.
- D06: NFR-18 map `rules`, `inventory`, `allocation`, outbound (`dispatch`/`tracking` và fulfillment liên quan), `billing`; khóa mẫu số file/metric và threshold ≥70% theo test strategy, không chỉ đo P3 rồi tuyên cả NFR pass.

**C02:** code khóa hợp đồng và fixture theo tài liệu kèm; chạy validation DTO + typecheck + FE Zod. Shared changes chỉ do Master áp dụng. Không tạo migration nếu không có gap cần schema.

C02 đồng thời cung cấp `scripts/p3/run-slice.mjs` và nối selector allowlist trong disposable runner hiện có trước Wave 2. Lệnh `node scripts/p3/run-slice.mjs C04` (tương tự C05/C06/C09/C10) phải provision DB riêng và thực sự chạy spec của gói, không chỉ test cũ bị hard-filter. Gate 1 kiểm provisioning, selector, zero-tests failure và cleanup bằng suite nền hiện hữu; sau khi gói tạo spec thì Gate 2 chạy spec đó. C11 chỉ mở rộng thành connected orchestration, không là prerequisite để chạy integration Wave 2.

**Gate 1:** quyết định trong scope đã rõ; mỗi dependency chưa rõ có owner và chặn đúng gói phụ thuộc. Kiểm contract/type/lint pass, fixture roundtrip pass, allowlist không chồng file. Baseline failures được ghi riêng và xử lý trước gate cuối; không gọi toàn baseline xanh nếu còn fail. Có thay đổi scope đáng kể thì dừng gói đó để người dùng duyệt bản plan cập nhật.

### Wave 2 — C03…C10, file ownership độc lập

| Gói | Sản phẩm                                               | Acceptance cốt lõi                                                                                                        |
| --- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| C03 | Trace/recall OpenAPI đầy đủ                            | DTO nested/projection có kiểu, errors khớp exception filter, schema không lộ trường riêng tư                              |
| C04 | Recall regression + minimal fixes                      | Recalled lot không allocatable; cấp lại đúng kho/tenant/FEFO; replay không nhân ledger/outbox; race với pick được xử lý   |
| C05 | Return regression + minimal fixes                      | 7 ngày, cumulative cap, partial/duplicate, original provenance, 48h SLA, no auto-dispose; reverse contract đã chốt        |
| C06 | Count BE regression + minimal fixes                    | Plan overlap lock, assignment live, blind field filtering, scan, 0 qty, evidence, CAS, stale/resnapshot, một COUNT_ADJUST |
| C07 | FE count tích hợp contract đã merge                    | Không viết lại PR #110; typed input, retry key ổn định, role/scope revoke, error/loading/focus và Manager post            |
| C08 | Browser scenarios màn 4–5                              | Scenarios versioned cho actual app; không route.fulfill/mock fetch cho business API trong connected run                   |
| C09 | Integrity và NFR measurement                           | Last-unit, 10k FEFO/trace, ledger reconciliation, raw samples; tự test measurement harness trước đo thật                  |
| C10 | Privacy/recovery specification tests và scoped tooling | Canary field/log/export/evidence; cutoff/holds/replay invariants; PITR runner hiện hữu được tái sử dụng                   |

Các test writer độc lập nhận approved spec/fixture và source cần thiết, không nhận lời khẳng định “đã pass” từ code writer. Một file test không có hai writer; sửa test chung `return-recall.integration.spec.ts` chỉ ở C11.

**Gate 2:** Codex áp dụng/review patch từng gói; type/lint và test cô lập liên quan trả exit 0; tests có dependency thật đã chạy qua runner an toàn. Scenarios phụ thuộc C11 phải ghi `PREPARED — CONNECTED RUN PENDING`, không ghi E2E PASS. Thay đổi ngoài allowlist hoặc contract drift trả về Master, không tự sửa file chung.

### Wave 3 — C11, một owner xuyên domain

- Nối fixture/scenario với API + worker + FE thật, PostgreSQL dùng một lần và restricted application role, Redis riêng, private evidence storage/local test adapter đúng contract, carrier simulator và receiver không gửi người thật.
- Tận dụng `run-service-billing-tests.mjs --returns --completion` đã có simulator/SMTP/webhook receiver. Đọc runner trước mở rộng; không suy known-issues cũ rằng mọi receiver còn thiếu.
- Thay đổi dispatch/tracking/billing/fanout hoặc retention worker/RLS/migration theo D03/D04 chỉ áp dụng tuần tự ở lane này. Root exports/modules và generated artifacts do Master giữ.
- Chốt cleanup theo runId: không xóa thư mục/container của run khác; từ chối DB ngoài disposable allowlist. Không dùng `.env` thật hay tự cấp BYPASSRLS.
- Migration nếu có: create-from-empty, upgrade từ baseline với fixture, RLS negative, backfill có giới hạn, retry/restart; thiết kế rollback hoặc roll-forward tương thích trước merge. Không tháo immutability trigger để redaction cho tiện.
- Tái kiểm event producer → persisted outbox → consumer → effect → retry. Restart worker, duplicate, revoked assignment, n8n/optional AI offline không phá core.

**Gate 3:** connected HTTP/worker/DB suites và migration tests cần thiết pass; không còn dependency chưa khóa chặn C12. Browser harness truy cập được actual app và thật API, auth fixture không bypass nghiệp vụ. Các lệnh mới đã được kiểm cả fail path và exit code.

### Wave 4 — C12, tích hợp và reviewer độc lập

1. Chạy toàn bộ gate repo và connected browser; xuất OpenAPI từ composition thật. Đặt static route trước route động có khả năng bắt cùng path; test precedence, không thay route lịch sử tùy ý.
2. Đo integrity/performance/recovery/coverage trên đúng candidate; chốt SHA BE/FE và hash diff nếu chưa commit. Regenerate evidence khi sửa source liên quan.
3. Codex Quality Reviewer đọc diff thật + code lân cận + SRS và logs; kiểm writer/reader từng trường qua API/FE/DB/event, privacy, concurrency, rollback. Reviewer không dùng DeepSeek để review.
4. Sửa mọi blocker, chạy lại scenario lỗi và smoke cùng invariant; không skip/nới assertion để xanh. Review sau fix nếu thay đổi logic đáng kể.
5. Lập `UAT-RESULTS.md`, defects, test evidence, task mapping. Codex kỹ thuật không giả chữ ký user hoặc peer P1. Người nghiệm thu thực tế xác nhận các mục yêu cầu sign-off.
6. Đọc Jira mới nhất rồi chuyển những ticket đủ evidence sang Done theo ủy quyền trước đó. Giữ mở ticket còn required criterion chưa chứng minh; không đóng epic trước children.

## 3. Verification cụ thể

Các lệnh dưới đây là kế hoạch thực thi, **chưa chạy trong lượt viết plan**. Không coi test mocked, default unit suite hoặc Markdown lint là DB/browser E2E.

### 3.1 Lệnh hiện có

BE, chạy tại root backend:

```sh
npm run db:validate
npm run db:generate
npm exec nx -- build inventory
npm exec nx -- test inventory --runInBand
node scripts/run-service-billing-tests.mjs --workflows
node scripts/run-service-billing-tests.mjs --returns --completion
node scripts/run-allocation-tests.mjs
node scripts/run-fefo-experiment.mjs --out=artifacts/p3/fefo
node scripts/run-pitr-drill.mjs --out=artifacts/p3/pitr
npm run check:local
git diff --check
```

Kiểm `--out` là thư mục riêng chưa dùng của run trước khi chạy; không ghi đè evidence cũ. Runner cần Docker/dependencies; thiếu thì báo `NOT VERIFIED`, không fallback DB thật. Unit target inventory bỏ integration có chủ ý; hai runner disposable ở trên mới là gate DB tương ứng. Tìm và dùng Nx target hiện hành thay vì chạy `tsc --noEmit` tại root BE không đúng project configuration.

FE, chạy tại root frontend:

```sh
npx --no-install tsc --noEmit
npm run lint
npm run format:check
node --test tests/sprint7-cycle-count.test.mjs
node --test tests/sprint6-p3.test.mjs
npm test
npm run build
git diff --check
```

Các script **sẽ tạo**, chưa tồn tại/chưa được coi là lệnh đã pass:

- BE `node scripts/p3/check-contracts.mjs`: source-derived wire types/fixture và checksum FE/BE; không cần DB.
- BE `node scripts/p3/run-slice.mjs C04`: runner disposable theo allowlist gói, được tạo và kiểm ở C02 để phục vụ Gate 2; hỗ trợ C04/C05/C06/C09/C10.
- BE `node scripts/p3/run-acceptance.mjs`: orchestration disposable, connected HTTP, nfr/coverage evidence; chỉ bật nhóm đã chốt, mọi nhóm bắt buộc phải có kết quả cuối.
- FE `node tests/p3-connected-browser.mjs`: actual app + API từ manifest fixture local; dùng browser automation đã có trong môi trường hoặc dependency dev được phê duyệt rõ. Không tự thêm package/lockfile ở Wave 2.

Gate 1 phải chốt adapter trình duyệt có thể chạy và lệnh replay. CUA Chrome có thể dùng cho UAT trực quan; không dùng screenshot CUA thay kết quả automated E2E có assertions. Nếu cần thêm devDependency để tái lập CI, Master cập nhật exact version/lockfile/ownership và được duyệt trước khi thêm.

### 3.2 Acceptance matrix của kiểm thử

| Nhóm        | Các tình huống bắt buộc                                                                                                                                                                         | Bằng chứng                                                                       |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Contract    | DTO invalid/missing/extra field, nullable vs omitted, envelope/cursor, generated artifacts stale, nested OpenAPI                                                                                | Typecheck + runtime roundtrip, negative fixtures, schema diff                    |
| Auth/RLS    | 2 sellers/2 warehouses; 7 roles, mixed/unknown scope deny; grant revoke trước replay; restricted principal ở API/worker                                                                         | HTTP status/envelope, SQL isolation assertions                                   |
| Count       | Manager plan/assign; Staff blind count; wrong bin/SKU/lot; zero; private evidence; review/reject; post/replay; stale movement/recount; concurrent overlapping plans                             | API/DB + browser, COUNT_ADJUST exactly once                                      |
| Returns     | Failed shipment ingest; delivered window/cap incl cumulative concurrent; partial/duplicate; reverse timeout/query/cancel; arrival; QC deadline; manager review; original lot restock/quarantine | Simulator events, worker restart, provenance/ledger/billing assertions           |
| Recall      | Forward/backward cursor; recall concurrent allocation/pick; FEFO replacement; insufficient stock/picked exception; masked CSV formula safety; notification dedupe                               | HTTP + PostgreSQL + receiver; no foreign rows/PII                                |
| Integrity   | 100 contenders/1 eligible unit: 1 success, 99 contractual insufficient/conflict; no oversell; physical ledger separate reserved delta; 10k seeded FEFO oracle                                   | Raw outcomes, seed/hash, invariant reconciliation                                |
| Trace NFR   | 10k fulfilled provenance records; full cursor traversal, no missing/duplicates; first-page và end-to-end đo riêng; target dưới 2s cho phạm vi baseline đã khóa                                  | Cold/warm raw samples, environment, scoped EXPLAIN ANALYZE/BUFFERS               |
| Scanner NFR | End-of-scan/Enter → feedback rendered p95 <300ms; success và wrong-scan/stale/timeout tách nhóm; no optimistic fake success                                                                     | Browser timings + API/server timings, error/timeout denominator, profile         |
| Privacy     | PII canary response/log/export/event; signed evidence revoke/expiry; retention cutoff trước/đúng/sau, no-expiry/claim holds, resume/replay không phục hồi PII                                   | Lifecycle matrix, dry-run/execute disposable, business totals unchanged          |
| Recovery    | Base backup + WAL + restored ORCA schema, restricted HTTP smoke, operation replay/no duplicate; missing/wrong WAL fails                                                                         | RPO ≤15m, RTO ≤4h observed; exact profile và backup chain                        |
| Coverage    | NFR-18 từng module đã map, gồm unexecuted production files; merge coverage đúng file/SHA, không average percentages                                                                             | Lines/statements/branches/functions, numerator/denominator, threshold definition |
| UAT         | Manager/Staff/Owner/Ops màn 4–5, evidence/export/notice, timeout/outage/revoke, smoke sau fix                                                                                                   | Preconditions, actor, expected/actual, screenshot/trace, reviewer thật           |

Hardware/tablet thật, off-host disaster recovery và carrier sandbox thật là acceptance môi trường riêng. Local simulator/same-host restore không chứng minh các môi trường đó. Nếu ticket yêu cầu chúng mà chưa có evidence thì giữ criterion/ticket mở; không gọi “hoàn thành hết” bằng local-only report.

## 4. Bằng chứng, rủi ro và rollback

Evidence lưu trong target repo: `artifacts/p3/<runId>/` (raw logs/binary không commit nếu gitignore) và `docs/p3/VERIFICATION.md` (report có thể review). Mỗi run ghi command, cwd, start/end UTC, exit code, BE/FE SHA + diff hash, seed/config hash đã bỏ secrets, tool versions, skip count, required criteria và đường dẫn artifact. Output thành công cũ phải invalidated trước rerun; không lấy stale file làm PASS.

| Rủi ro                                      | Biện pháp                                                                                         |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Baseline đổi khi agent chạy                 | Check source hashes trước apply; rebase patch theo source mới, rerun affected contracts           |
| File service/test chung bị hai gói sửa      | Allowlist cụ thể; C11 độc quyền shared integration; Master áp dụng patch tuần tự                  |
| Types đúng nhưng sai semantic/field privacy | Canonical fixture + negative/HTTP/DB/browser assertions và reviewer độc lập                       |
| Reverse cancel/retention làm đổi lifecycle  | Decision D03/D04 trước code; public change/migration đáng kể xin duyệt scope cập nhật             |
| Tests vô tình dùng DB/recipient thật        | Disposable guard, isolated credentials, local carrier/SMTP/webhook receivers, runId cleanup       |
| NFR đo trên profile không tương đương       | Report profile và raw denominator; không suy desktop = tablet, local restore = off-host           |
| Rollback khiến mất stock/audit              | App rollback giữ API tương thích; migration roll-forward/restore tested, không xóa ledger/journal |

Không tự commit/push/deploy trong bước tạo kế hoạch. Khi triển khai, patch nhỏ theo gói; rollback code bằng revert thay đổi thuộc gói sau khi kiểm compatibility, không reset workspace của người dùng.

## 5. Gate phê duyệt

Người dùng duyệt **file này và hai tài liệu đi kèm** để bắt đầu triển khai phạm vi đã mô tả. Trước mỗi work order Codex đóng những quyết định còn phụ thuộc discovery, cung cấp exact source snippets đã lọc bí mật và target paths. Duyệt plan cho phép giao các snippets tối thiểu phục vụ code/test cho DeepSeek trong phạm vi chính sách tổ chức cho phép; nếu cần thẩm quyền tổ chức riêng, phải có trước khi gửi.

Theo hướng dẫn người dùng: “Wait for the user to approve that Markdown plan in chat before delegating implementation or tests to DeepSeek.” Vì vậy trạng thái hiện tại là **plan đã chuẩn bị, implementation/test delegation chưa bắt đầu**. Approval Gate V1 đã bỏ; không yêu cầu thêm biểu mẫu V1.
