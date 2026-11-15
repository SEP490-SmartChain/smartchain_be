# P3 verification evidence — Wave 1 (C01/C02) and Gate 1

Ngày chạy: 2026-11-13 (Asia/Ho_Chi_Minh). Phạm vi: Wave 1 = C01 decisions/inventory + C02 contract lock/tooling + Gate 1. Không chạy migration trên DB dự án, không dùng credential thật, không commit/push/deploy.

Candidate baseline:

| Repo | Branch    | HEAD                                       | Working tree                                                           |
| ---- | --------- | ------------------------------------------ | ---------------------------------------------------------------------- |
| BE   | `develop` | `fb0850f6922e145bb411709d6e42d243463b786c` | sạch + file P3 mới (untracked; xem §7)                                 |
| FE   | `develop` | `67de6076c2621a7f3ec95a96d67153a33236ce43` | `M messages/vi.json` (baseline copy fix) + file P3 mới (untracked; §7) |

Toolchain: Node `v22.23.2`, npm `10.9.8`, Docker `29.7.2`, PostgreSQL `postgres:16-alpine`, TypeScript `6.0.3`, Jest/ts-jest cài trong repo, Prettier `3.6.2`.

## 1. Contract artifacts (C02)

| Artifact                                             | SHA-256                                                            | Ghi chú                                                                         |
| ---------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `docs/p3/contracts/p3-wire.generated.ts`             | `09588d78d671e9182bb01eeb6076080d439f69a305b3f3117b8677c6bc4c859f` | 70 wire interfaces; 21 request + 23 response roots                              |
| `docs/p3/contracts/canonical-fixtures.json`          | `bffa151638a80069febc5f8f4c9dfcd74e5babdd5f7187f8b991e2c32067497c` | hash khớp FE `tests/fixtures/p3-canonical-contracts.json`                       |
| `docs/p3/contracts/manifest.json`                    | xem file                                                           | sourceSha `2d334433fd86…`, wireSha `09588d78d671…`, fixturesSha `bffa151638a8…` |
| FE `src/features/inventory/api/p3-wire.generated.ts` | `09588d78d671…`                                                    | byte-identical với BE wire                                                      |
| FE `tests/fixtures/p3-canonical-contracts.json`      | `bffa151638a8…`                                                    | byte-identical với BE fixtures                                                  |

Source hash `2d334433fd8641e4de017d3c81e64968ec3c5e5f8bc67fec9c333456b2bac767` tính từ bytes của 7 file nguồn: 2 DTO file request + 3 controller + `lot-trace.service.ts` + `lot-recall.service.ts`.

## 2. Commands và kết quả

| #   | Command (cwd)                                                                      | Exit | Kết quả / artifact                                                                                                                                                                                                                                                                   |
| --- | ---------------------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `node scripts/p3/check-contracts.mjs` (`smartchain_be`)                            | 0    | `P3 CONTRACTS: PASS (44 endpoints, 70 wire types, source 2d334433fd86…, wire 09588d78d671…)`; bên trong chạy `tsc -p scripts/p3/tsconfig.json` và 11 Jest contract tests (DTO ValidationPipe positive/negative, manifest/nullability/enum, Staff omission, PII canary, tamper hash). |
| 2   | `node scripts/p3/check-contracts.mjs --sync-fe ../smartchain_fe` (`smartchain_be`) | 0    | PASS + xác nhận FE artifact copy current (không drift).                                                                                                                                                                                                                              |
| 3   | `node --test scripts/p3/run-slice.test.mjs` (`smartchain_be`)                      | 0    | 14/14 pass: allowlist integrity, `SELECTOR_SPEC_MISSING`, zero-test, selector escape, skipped-not-pass, ANSI output, credential redaction.                                                                                                                                           |
| 4   | `node scripts/p3/run-slice.mjs C04` (chưa có spec)                                 | 2    | `SELECTOR_SPEC_MISSING` — fail-closed thay vì PASS 0 test.                                                                                                                                                                                                                           |
| 5   | `node scripts/p3/run-slice.mjs C11`                                                | 0    | Xem §3.                                                                                                                                                                                                                                                                              |
| 6   | `node_modules/.bin/prettier --check scripts/p3 plans/p3 docs/p3` (`smartchain_be`) | 0    | All matched files use Prettier code style.                                                                                                                                                                                                                                           |
| 7   | `npx --no-install tsc --noEmit` (`smartchain_fe`)                                  | 0    | 0 error sau khi phục hồi lockfile (xem §5).                                                                                                                                                                                                                                          |
| 8   | `npm run lint` (`smartchain_fe`)                                                   | 0    | 0 error; 39 warning có sẵn từ baseline (không thêm warning P3 mới).                                                                                                                                                                                                                  |
| 9   | `npm run format:check` (`smartchain_fe`)                                           | 0    | All matched files use Prettier code style.                                                                                                                                                                                                                                           |
| 10  | `node --test tests/p3-contracts.test.mjs` (`smartchain_fe`)                        | 0    | 9/9 pass: wire/fixture hash, root coverage, request payload đúng canonical, response parse qua Zod production, Staff blindness, malformed payload bị reject, CSV formula + mask, PII canary.                                                                                         |
| 11  | `npm test` (`smartchain_fe`)                                                       | 0    | 1547/1547 pass (sau fix baseline copy; xem §5).                                                                                                                                                                                                                                      |
| 12  | `npm run build` (`smartchain_fe`)                                                  | 0    | Vite build pass.                                                                                                                                                                                                                                                                     |
| 13  | `git diff --check` (BE, FE)                                                        | 0    | Không whitespace error.                                                                                                                                                                                                                                                              |

## 3. Disposable slice runner — Gate 1 evidence

Run thật: `artifacts/p3/run-slice/C11-2026-11-13T02-48-50-430Z/` (raw `run.log` + `summary.json`).

- Provisioning: PostgreSQL `postgres:16-alpine`, loopback-only, replay toàn bộ migration thật + `provision-rls-test-role.mjs` + `scripts/sql/00-rls-bootstrap.sql` + `orca-invariants.sql`: PASS.
- Target: `inventory:integration` với allowlist pattern `return-recall\.integration`, `inventory-workflow\.integration`: 2 suite, **44 test pass, 0 skip**, jest exit 0.
- Selector coverage: pass — chạy đúng 2 spec allowlist, không escape; **zero test sẽ fail**.
- Compute: `startedAt 2026-11-13T02:48:50.430Z`, `finishedAt 02:49:23.817Z`, `exitCode 0`, `problems []`.
- Database metadata: `disposable: true`, `loopbackOnly: true`, `containerRemoved: true`.
- Spec digests: `return-recall.integration.spec.ts` `441379bc554e4b7c…`, `inventory-workflow.integration.spec.ts` `394008e2dbf18bd4…`.

Hai run trước đó trong cùng ngày fail vì lỗi tooling của runner (parse ANSI, container tracking, guard tên DB) — đã sửa, giữ log thất bại để audit; không dùng làm PASS. Artifact của run lỗi: `C11-2026-11-13T02-44-40-538Z`, `C11-2026-11-13T02-46-07-210Z`.

## 4. Allowlist / ownership check (Gate 1)

- `scripts/p3/run-slice.mjs` map: C04→`p3-recall.integration.spec.ts`, C05→`p3-returns.integration.spec.ts`, C06→`p3-count.integration.spec.ts`, C09→`p3-integrity.integration.spec.ts`, C10→`p3-privacy.integration.spec.ts`, C11→2 integration spec nền hiện hữu. Không pattern nào chồng file; spec path repo-relative, không `..`.
- C03–C10 write scope trong `plans/p3/DEEPSEEK-WORK-ORDERS.md` không giao overlap: C03 controller trace + DTO + test; C04 `lot-recall/lot-trace.service` + test; C05 `return-workflow/return-stock.service` + test; C06 `inventory-workflow.service` + test; C07 FE 5 file + test; C08 FE 2 test file + report; C09 BE tooling + integrity spec; C10 BE tooling + privacy spec. Shared integration spec (`return-recall.integration.spec.ts`, `inventory-workflow.integration.spec.ts`) chỉ C11.
- Generated artifacts (`docs/p3/contracts/*`, FE wire/fixtures) chỉ Master ghi. Nếu Wave 2 làm đổi request DTO/response projection, gói đó phải dừng và trả về Master để regenerate; không tự sửa artifact.
- Không gói nào được sửa `packages/shared/**`, `packages/db/**`, `packages/iam/**`, root/app module, lockfile, CI.

## 5. Baseline/environment issues và cách xử lý

| Vấn đề                                                                                                                                                 | Trạng thái                                 | Bằng chứng / xử lý                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FE thiếu `qrcode@1.5.4` và `@types/qrcode@1.5.6` dù có trong `package-lock.json` (node_modules không đầy đủ) → `tsc` 2 error, 13 test fail, build fail | RESOLVED (môi trường)                      | Tarball tải từ npm registry, xác minh SHA-512 khớp `integrity` trong lock; sau đó `npm_config_cache=/tmp/npm-cache npm ci --ignore-scripts` (430 packages). Không sửa `package.json`/`package-lock.json`/config.       |
| 1 test baseline fail: `tests/warehouse-vietnamese-copy.test.mjs` — copy tiếng Việt lẫn “bin/SKU/snapshot”                                              | RESOLVED (baseline fix, Master-owned i18n) | Sửa 4 value trong `messages/vi.json` (giữ key + placeholder): `countPlanHint`, `skuFilter`, `skuFilterHint`, `snapshotAt`. `node --test tests/warehouse-vietnamese-copy.test.mjs` 2/2 pass; `npm test` 1547/1547 pass. |
| `npm run lint` còn 39 warning (không error)                                                                                                            | GHI NHẬN                                   | Warning có sẵn trong baseline, không thuộc P3; Gate FE yêu cầu 0 error, warning được ghi riêng và không tăng.                                                                                                          |

Không có baseline failure nào bị che bằng skip/nới assertion.

## 6. Gate 1 kết luận

**PASS** cho phạm vi Wave 1:

- Decisions D01–D07 đã chốt trong `plans/p3/DECISIONS.md`, bao gồm D04 policy + giới hạn “không purge khi chưa có cơ chế redaction hợp lệ”.
- Contract/type/lint pass; fixture roundtrip pass (BE DTO thật + FE Zod production); artifact deterministic + hai checkout cùng hash.
- Disposable runner thực chạy, provisioning/selector/zero-test/cleanup đã chứng minh; allowlist không chồng file.
- Không có file shared/schema/migration nào bị sửa trong Wave 1.

Điều kiện mở (không chặn Wave 2 nhưng phải đóng trước Gate 4): D04 retention implementation + privacy acceptance; order E2E evidence tại HEAD; NFR-18 measurement; browser E2E; reverse-cancel RLS/relay DB proof (Gate 3).

## 7. File P3 đã thêm/sửa trong Wave 1

BE (`smartchain_be`, untracked):

- `plans/p3/DECISIONS.md`
- `scripts/p3/contracts.ts`, `contract-fixtures.ts`, `contracts.spec.ts`, `tsconfig.json`, `check-contracts.mjs`, `run-slice.mjs`, `run-slice.test.mjs`
- `docs/p3/contracts/p3-wire.generated.ts`, `canonical-fixtures.json`, `manifest.json`
- `docs/p3/VERIFICATION.md` (file này)
- `artifacts/p3/run-slice/C11-*/` (raw log + summary; chỉ evidence local, không commit)

FE (`smartchain_fe`):

- `src/features/inventory/api/p3-wire.generated.ts`
- `tests/fixtures/p3-canonical-contracts.json`
- `tests/p3-contracts.test.mjs`
- `messages/vi.json` (M — baseline copy fix 4 value)

Không có file nào khác bị sửa; `git status`/`git diff` khớp danh mục trên.

## 8. NOT VERIFIED (giữ mở)

1. SRS báo cáo gốc/approval: không có file Word trên máy; dùng manifest/traceability. Không tuyên bố phê duyệt.
2. D03 reverse-cancel RLS/relay end-to-end trên PostgreSQL: chưa chạy (Gate 3).
3. Order→allocation E2E tại HEAD cho SS-1148: chưa chạy; runner hiện chưa ghi artifact/guard 0-test.
4. NFR-18 coverage tại candidate SHA: chưa đo; artifact cũ stale.
5. Browser E2E (C08/C12): chưa chạy; adapter local Chrome/CDP đã chốt, CI lane chưa có.
6. D04 retention/anonymization implementation và privacy acceptance: chưa triển khai theo quyết định D04 → tiêu chí mở.
7. Load/performance/recovery NFR: chưa chạy trong Wave 1.

---

# Wave 2 (C03–C10) và Gate 2

Ngày chạy: 2026-11-13. Baseline: BE `fb0850f` + patch Wave 2 (xem §W2.6), FE `67de607` + patch Wave 2. Không commit/push/deploy; không DB production; mọi test DB dùng PostgreSQL 16 disposable loopback.

## W2.1 Kết quả gói

| Gói | Kết quả                                    | File thay đổi                                                                                                                            | Verification                                                                                                                                                                                              |
| --- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C03 | **PASS**                                   | `apps/api/src/app/inventory/lot-trace.controller.ts` (decorator only), new `lot-trace-response.dto.ts`, new `lot-trace-contract.spec.ts` | API contract spec 16/16 pass; `api:build` pass; tsc app pass; không đổi return type/logic                                                                                                                 |
| C04 | **PASS**                                   | new `p3-recall.integration.spec.ts` (18 test); không sửa production                                                                      | slice C04: 18 passed, 0 skipped                                                                                                                                                                           |
| C05 | **PASS**                                   | new `p3-returns.integration.spec.ts` (18 test); không sửa production                                                                     | slice C05: 18 passed, 0 skipped                                                                                                                                                                           |
| C06 | **PASS**                                   | new `p3-count.integration.spec.ts` (7 test); không sửa production                                                                        | slice C06: 7 passed, 0 skipped                                                                                                                                                                            |
| C07 | **PASS**                                   | FE 5 file + `tests/sprint7-cycle-count.test.mjs` (+6 test)                                                                               | FE tsc/lint/format/build pass; npm test 1553/1553; contract payload test khớp C02 wire                                                                                                                    |
| C08 | **PREPARED — CONNECTED RUN PENDING**       | FE `tests/p3-connected-browser.mjs`, `tests/fixtures/p3-connected-scenarios.mjs`, `docs/SS-1151-CONNECTED-ACCEPTANCE.md`                 | `--dry-run` PASS (10 scenario/364 step/21 step-kind), `--list` 10/10, `node --check` cả 2 file; chưa chạy browser thật                                                                                    |
| C09 | **BLOCKED — performance NFR failure thật** | new `scripts/p3/{measurement,measure-integrity,measure-trace}.mjs`, `measurement.test.mjs`, `p3-integrity.integration.spec.ts`           | integrity 100-way + ledger reconcile PASS; trace 10k traversal đúng nhưng first-page 8201ms cold/5853ms warm, 5 cursor page >2000ms → assertion NFR fail (không nới); cần index migration ở C11 rồi rerun |
| C10 | **PASS (phần hiện có); retention PENDING** | new `scripts/p3/check-privacy-evidence.{mjs,test.mjs}`, `p3-privacy.integration.spec.ts`                                                 | slice C10: 9 passed; tooling self-test 15/15; `node --test` 16/16; canary scanner PASS artifact run; retention test khóa hiện trạng “PII vẫn còn — PENDING implementation”                                |

Không gói nào sửa file ngoài allowlist; `git status` so với baseline chỉ có file được liệt kê + artifacts untracked.

## W2.2 Gate 2 — rerun chính thức bởi Master

| Command (cwd BE)                                                                          | Exit  | Kết quả / artifact                                                                                               |
| ----------------------------------------------------------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------- |
| `node scripts/p3/run-slice.mjs C04`                                                       | 0     | 18 passed/0 skipped — `artifacts/p3/run-slice/C04-2026-11-13T03-25-14-599Z/`                                     |
| `node scripts/p3/run-slice.mjs C05`                                                       | 0     | 18 passed/0 skipped — `C05-2026-11-13T03-25-58-193Z`                                                             |
| `node scripts/p3/run-slice.mjs C06`                                                       | 0     | 7 passed/0 skipped — `C06-2026-11-13T03-26-17-850Z`                                                              |
| `node scripts/p3/run-slice.mjs C10`                                                       | 0     | 9 passed/0 skipped — `C10-2026-11-13T03-26-36-354Z`                                                              |
| `node scripts/p3/run-slice.mjs C09`                                                       | **1** | integrity 2 test PASS; trace NFR fail (1 test) — `C09-2026-11-13T03-52-01-278Z`; blocker → C11 index + rerun     |
| `node scripts/p3/check-contracts.mjs --sync-fe ../smartchain_fe`                          | 0     | 44 endpoints/70 wire types; source SHA mới `ff2cabb9…`, wire `fdab2ee5…`; FE copy current; 11 contract test pass |
| `npm exec nx -- test api --runInBand --testPathPatterns=lot-trace-contract --skipNxCache` | 0     | 16/16 pass                                                                                                       |
| `npm exec nx -- build api --skipNxCache` / `build inventory`                              | 0     | build pass                                                                                                       |
| `node --test scripts/p3/check-privacy-evidence.test.mjs`                                  | 0     | 16/16 pass                                                                                                       |
| FE `npx tsc --noEmit`, `npm run lint`, `npm run format:check`                             | 0     | 0 error; 39 warning baseline; format pass                                                                        |
| FE `node --test tests/p3-contracts.test.mjs`                                              | 0     | 9/9 pass trên wire mới                                                                                           |
| FE `npm test`                                                                             | 0     | 1553/1553 pass                                                                                                   |
| FE `npm run build`                                                                        | 0     | pass                                                                                                             |

Wire contract diff so với Gate 1: chỉ **header + sourceSha** đổi (do C03 thêm decorator vào controller nằm trong `P3_SOURCE_FILES`); shape/field/enum/nullability **không đổi**. Quyết định normalization: C03 DTO khai báo `nextCursor` required+nullable vì runtime luôn render key; generated wire giữ optional do TS inference `rows[49]?.id` — chấp nhận khác biệt “required vs optional” theo hướng an toàn cho consumer (FE schema vẫn require + nullable), ghi nhận cho OpenAPI equivalence ở C12.

## W2.3 Review findings của Master

1. C03: `ApiErrorEnvelope` không khai báo 422 (đúng runtime filter); 404 trace read không khai vì runtime trả empty page — chấp nhận.
2. C04/C05/C06/C10 không sửa production code; regression chạy trên implementation hiện hữu → giữ D02/D05 minimal-fix policy.
3. C05 ghi `PREPARED` cho billing consumer/HTTP reverse-cancel; C10 giữ retention `PENDING` (không fake pass) — khớp D03/D04.
4. C09 trace failure là **NFR evidence trung thực**, không nới assertion. Xử lý theo PLAN (“index nếu trace fail”) trong C11.
5. C08 chưa connected run; mọi tài liệu ghi `PREPARED — CONNECTED RUN PENDING`, không tuyên E2E PASS.

## W2.4 Gate 2 kết luận

- 7/8 gói Wave 2 đạt yêu cầu Gate 2; C09 bị chặn bởi NFR trace fail có evidence thật.
- Gate 2 mở **có điều kiện** cho C11: C11 bắt buộc (a) thêm index/optimize có benchmark chứng minh, (b) rerun `node scripts/p3/run-slice.mjs C09` PASS, (c) hoàn tất reverse cancel D03, (d) connected acceptance harness chạy được với API/worker/DB disposable.
- Không tuyên NFR-18/SS-1322/SS-1151 đạt; các mục tương ứng giữ `NOT VERIFIED`/`OPEN`.

---

# Wave 3 (C11) và Wave 4 (C12) — evidence tổng hợp

Ngày: 2026-11-13. Baseline BE/FE như §0 kèm patch P3 chưa commit; mọi run DB dùng PostgreSQL/Redis disposable loopback. Không deploy/production/credential thật.

## C11.1 Thay đổi production đã áp dụng

| Vùng               | Thay đổi                                                                                                                  | File                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| D03 reverse cancel | Request v2 cho RETURN + void freight v2 theo direction/fee source + RLS discovery thêm cancel states (preserve policy cũ) | `packages/db/prisma/migrations/20261113100000_reverse_waybill_cancel/migration.sql` |
| D03 correlation    | `claimCancel`/`hasCancelIntent` bind direction + (`returnOrderId`/`packingRecordId`); `claim()` loại cancel states        | `packages/dispatch/src/lib/repositories/dispatch.repository.ts`                     |
| D06 trace perf     | Index cursor/relation + `LotTraceService.trace` joined projection (parameterized, RLS invoker, type guard)                | `20261113100100_trace_performance_indexes`, `schema.prisma`, `lot-trace.service.ts` |
| Contract sync      | Wire/fixtures regenerate; `nextCursor` chuẩn hóa required-nullable; FE artifact sync                                      | `docs/p3/contracts/*`, FE `p3-wire.generated.ts`, `p3-canonical-contracts.json`     |
| Tooling            | Slice runner ghi source binding (HEAD, branch, tracked-diff hash, status hash) vào mọi artifact                           | `scripts/p3/run-slice.mjs`                                                          |
| Artifact hygiene   | `/artifacts` ignored bởi git + prettier (evidence local)                                                                  | `.gitignore`, `.prettierignore`                                                     |

## C11.2 Bằng chứng chạy

| Kiểm tra                                                                                      | Kết quả                                                                                                                                                                                                                                                                                                                              | Artifact                                                                                                  |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| SQL disposable suite (migration replay fresh+upgrade + toàn bộ SQL tests)                     | **PASS** — 451 `NOTICE: PASS`, 0 error; SS-1315 **17/17**, SS-1307 **42/42**                                                                                                                                                                                                                                                         | `artifacts/p3/gate3/sql-suite-20261113T043014Z.log`; rerun final trong `final-verify-*`                   |
| Connected returns/reverse/count runner `run-service-billing-tests.mjs --returns --completion` | **PASS exit 0** — return-recall 15/15, dispatch `p3-completion` 10/10, fanout 2/2, billing return 1/1                                                                                                                                                                                                                                | `artifacts/p3/gate3/connected-20261113T043014Z.log`; rerun final `artifacts/p3/c12/connected-final-*.log` |
| Slice C04/C05/C06/C09/C10 (final state, source-bound)                                         | **PASS** — 18/18, 18/18, 7/7, 3/3, 9/9                                                                                                                                                                                                                                                                                               | `artifacts/p3/run-slice/*` (xem log final-verify)                                                         |
| Contract checker + API C03 contract tests                                                     | **PASS** — 44 endpoint, 70 wire type, 11 contract test; API trace contract 16/16                                                                                                                                                                                                                                                     | `final-verify-*.log`                                                                                      |
| BE full quality gate `npm run check:local`                                                    | **PASS exit 0** — prettier/lint/build/runtime-check/unit test toàn repo                                                                                                                                                                                                                                                              | `artifacts/p3/c12/check-local-final-20261113T044311Z.log`; rerun sau thay đổi cuối trong `final-verify-*` |
| PITR real drill (`run-pitr-drill.mjs`)                                                        | **PASS** — observed RPO **2s** (target 900s), RTO **6s** (target 14400s); positive/negative marker, 162 public tables, 464 FK, 969 policy sau restore; corrupt chain/bytes bị reject; restricted role + HTTP replay no double effect                                                                                                 | `artifacts/p3/c12/pitr-20261113T043151Z/run-hzWnpe/PITR-RESULT.json`                                      |
| FE final gate                                                                                 | **PASS** — tsc 0, contract 9/9, lint 0 error, format OK, `npm test` **1553/1553**, build OK, C08 dry-run/list OK                                                                                                                                                                                                                     | `artifacts/p3/c12/fe-final-20261113T045718Z.log`                                                          |
| Browser connected E2E (C08)                                                                   | **PREPARED — CONNECTED RUN PENDING**; chưa chạy actual app/API/worker → **NOT VERIFIED**                                                                                                                                                                                                                                             | `docs/SS-1151-CONNECTED-ACCEPTANCE.md` (FE), harness dry-run                                              |
| Order→allocation E2E (D01)                                                                    | **FAIL, không dùng làm PASS** — `allocation.integration` 7 failed/119 passed (cùng failure set khi rerun); khi tạm bỏ 2 migration P3 để cô lập thì 4 failed/122 passed với **failure set khác** (SS-1208 tracking) → suite flaky/order-dependent tại HEAD, không có bằng chứng regression do P3. SS-1148 evidence = **NOT VERIFIED** | `artifacts/p3/c12/allocation-rerun-*.log`, `full-gates-*.log`, `/tmp/alloc-isolation.log`                 |
| NFR-18 coverage 5 nhóm                                                                        | **NOT VERIFIED** — chỉ có runner cũ rules+inventory (chạy refresh trong `coverage-*.log`), không merge đủ allocation/outbound/billing, không đạt định nghĩa §COVERAGE-SCOPE                                                                                                                                                          | `artifacts/p3/c12/coverage-*.log`, `coverage/ss1321/`                                                     |
| NFR trace 10k                                                                                 | **PASS per-page** trên run source-bound cuối `C09-2026-11-13T04-59-04-460Z`: cold **460.4ms**, warm **401.2ms**, max cursor page **1941.8ms** (≤2000ms; page size 50, service call restricted role, HEAD `fb0850f`, tracked-diff `9a56a633…`); full traversal `traversalWallMs≈77.7s` ghi riêng; **end-to-end 10k <2s NOT VERIFIED** | `artifacts/p3/run-slice/C09-2026-11-13T04-43-11-172Z/run.log`                                             |
| Integrity 100-way / FEFO oracle                                                               | **PASS** 1 winner/99 insufficient, ledger reconcile; FEFO oracle **1k candidate/SKU × 10 SKU**; single-SKU 10k **NOT VERIFIED** (vượt 10s transaction budget)                                                                                                                                                                        | C09 artifacts                                                                                             |

## C11.3 Independent Quality Review (Codex reviewer, read-only)

Reviewer đọc diff thật + code lân cận + plan/convention, chạy targeted build/tsc/tests. Kết luận: **Approve with non-blocking comments** — không có P0/P1. Các P2/P3 đã xử lý:

| Finding                                                                          | Trạng thái sau fix                                                                                                                   |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| P2-1 NFR-09 chỉ chứng minh per-page, thiếu công bố end-to-end; docs trích run cũ | **ĐÃ SỬA** — DECISIONS §7.2 ghi rõ boundary/page-size/`traversalWallMs≈70.6s`; end-to-end NOT VERIFIED; VERIFICATION dùng số run mới |
| P2-2 Run artifact thiếu source SHA/diff hash                                     | **ĐÃ SỬA** — `run-slice.mjs` ghi `source {head, branch, trackedDiffSha256, statusSha256}`; toàn bộ slice final rerun có binding      |
| P2-3 FEFO 10k oracle thực tế 1k/SKU                                              | **ĐÃ GHI** — DECISIONS §7.2 + VERIFICATION; single-SKU 10k/NFR-08 để NOT VERIFIED                                                    |
| P2-4 VERIFICATION mâu thuẫn DECISIONS, UAT cross-ref sai                         | **ĐÃ SỬA** — thêm mục Wave 3/C12 này; UAT cập nhật tham chiếu                                                                        |
| P2-5 Order E2E chưa xanh, chưa ghi nhận                                          | **ĐÃ GHI** — bảng trên + UAT; SS-1148 NOT VERIFIED                                                                                   |
| P3-1 Index name vượt 63 ký tự (Prisma drift)                                     | **ĐÃ SỬA** — đổi migration index sang tên Prisma `..._wareho_idx` + `map:` trong schema; replay SQL suite lại                        |
| P3-2 nextCursor wire optional vs DTO required                                    | **ĐÃ SỬA** — service trả `?? null`, regenerate wire/fixture, DTO/wire/FE thống nhất required-nullable, contract test pass            |
| P3-3 Reverse cancel để return case AUTHORIZED không waybill, chưa runbook        | **ĐÃ GHI** — DECISIONS §7.1 runbook residual                                                                                         |
| P3-4 PLAN còn DRAFT + DECISIONS trùng số mục                                     | **ĐÃ SỬA** — PLAN ghi APPROVED ngày 2026-11-13; DECISIONS renumber §7                                                                |

## C11.4 Gate 3 / Gate 4 kết luận

- Gate 3 (mở C12): **PASS** cho D03 reverse cancel + trace performance trên môi trường local disposable; connected browser vẫn PREPARED.
- Gate 4: **code/integration gates local PASS** (check:local, contract, SQL, connected service-level, slices, FE gates) nhưng **chưa tuyên hoàn tất/Jira Done** vì các criterion môi trường/UAT còn mở:
  1. Connected browser E2E thật (C08) + UAT user/peer sign-off.
  2. Order→allocation E2E xanh và ổn định tại candidate (D01/SS-1148).
  3. NFR-18 coverage đủ 5 nhóm đúng `COVERAGE-SCOPE.md` + ngưỡng ≥70%.
  4. D04 retention/anonymization implementation (privacy/data-lifecycle).
  5. NFR-08 single-SKU 10k FEFO hoặc scope được duyệt; NFR-09 end-to-end nếu NFR yêu cầu full traversal <2s.
  6. Jira không truy cập được trong session → không transition thực hiện; mapping đề xuất ở `UAT-RESULTS.md`.
- Không mục nào ở trên được tuyên PASS thay; tài liệu ghi `NOT VERIFIED` tương ứng.

---

# Review round 2 — findings, fixes và evidence (2026-11-13, sau bàn giao đầu)

Sáu finding review + 1 limitation được xử lý; đây là evidence cho trạng thái hiện tại (thay thế các mục liên quan ở trên nếu mâu thuẫn).

| #      | Finding                                                                            | Fix đã áp dụng                                                                                                                                                                                                                                                                                                                                                         | Evidence                                                                                                                                                                           |
| ------ | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 (P1) | C08 harness chấp nhận URL http(s) bất kỳ, chưa khóa disposable stack               | Bắt buộc `P3_DISPOSABLE=1` + `P3_RUN_ID` hợp lệ; FE/API/fixture-assert phải loopback; artifact trong repo; **CDP Fetch allowlist** chặn mọi request ngoài origin của run, navigation kiểm origin trước/sau; fixture-assert bind `runId`; thêm `--check-env`, `--self-test-lock`                                                                                        | `node tests/p3-connected-browser.mjs --self-test-lock` **16/16 PASS**; `--check-env` PASS với env loopback, exit 2 với external host/missing disposable; `--dry-run`/`--list` PASS |
| 2 (P2) | Reverse cancel có thể chạy sau khi kho đã nhận hàng (ARRIVED)                      | Thêm `orca_reverse_cancel_eligibility` SECURITY DEFINER (worker chỉ có SELECT trên `return_orders`, `FOR UPDATE` cần UPDATE) để lock + recheck; `claimCancel` recheck trước lease, `DispatchService.cancel` recheck ngay trước carrier; arrival thắng → shipment về CONFIRMED + failureCode + 1 operational_exception, **SKIPPED**, 0 carrier call, 0 freight reversal | Integration test mới (dispatch `p3-completion`): supersede race PASS; unit test `skips ... return arrived` PASS; connected runner 12/12 dispatch tests                             |
| 3 (P2) | `RETRY_SCHEDULED` sau 5 lần CANCEL_UNKNOWN không reset counter → relay vẫn bỏ qua  | Migration v2: nhánh CANCEL_UNKNOWN reset `verify_count=0`, `next_attempt_at=now()`, version+1                                                                                                                                                                                                                                                                          | SQL suite **459 NOTICE PASS**, SS-1307 **50/50** gồm exhausted→retry→due→CANCELLED 1 reversal; integration test mới PASS                                                           |
| 4 (P2) | Scenario return fail vì `receivedQty: '1'` so sánh strict với number               | Sửa scenario thành `receivedQty: 1`                                                                                                                                                                                                                                                                                                                                    | `--dry-run` PASS; scenario data khớp contract C02                                                                                                                                  |
| 5 (P2) | Runner leak container khi provisioning lỗi và artifact ghi sai `containerRemoved`  | Đăng ký container id ngay sau `docker run`; cleanup dùng id từ context; `cleanup(null)` trả removed:false; summary ghi `containerId` + `cleanup`; self-test hook `P3_SLICE_SELFTEST_FAIL_PROVISION=1`                                                                                                                                                                  | Self-test tạo container rồi fail: artifact `containerId` có, `containerRemoved=true` chỉ sau khi xoá thật, không còn container mồ côi; chạy C04 thật PASS                          |
| 6 (P2) | Source binding chỉ hash tracked diff/status list, không hash nội dung file mới     | `run-slice.mjs` ghi `source.files[]` (path/state/sha256) + `filesManifestSha256` từ nội dung mọi file changed/untracked; vẫn giữ HEAD/branch/trackedDiff                                                                                                                                                                                                               | Run C04 final: 43 file (gồm migration `20261113100000` và `p3-recall.integration.spec.ts`), manifest hash `20bd833b…`                                                              |
| —      | FAULT-01 chặn request trước server, chưa chứng minh server-committed-response-lost | Đổi mô tả scenario + limitation rõ; không tuyên PASS cho post-commit loss                                                                                                                                                                                                                                                                                              | `docs/SS-1151-CONNECTED-ACCEPTANCE.md` §11.3 + scenario data; NOT VERIFIED                                                                                                         |

## Evidence chạy lại sau fix (final state)

- BE: `npm run check:local` **PASS** (log `artifacts/p3/review2/check-local-20261113T074136Z.log`, `CHECK_LOCAL_EXIT=0`); SQL disposable suite **PASS 459 NOTICE PASS** (SS-1307 50/50, SS-1315 17/17) log `artifacts/p3/review2/sql-suite-review2.log`, `SQL_EXIT=0`; connected `run-service-billing-tests.mjs --returns --completion` **PASS 30 test** (return-recall 15, p3-completion 12, fanout 2, billing 1) log `artifacts/p3/review2/connected-review2.log`, exit 0; `build dispatch` PASS.
- FE: `tsc` 0, `lint` 0 error, `format:check` PASS, `npm test` **1553/1553**, `build` PASS; `p3-contracts` 9/9; C08 `--dry-run`, `--list`, `--self-test-lock` **16/16**, `--check-env` PASS (log `artifacts/p3/review2/fe-20261113T073712Z.log`).
- Residual mở (vẫn NOT VERIFIED): connected browser thật (C08) chưa chạy; FAULT-01 post-commit loss; NFR-18 coverage 5 nhóm; D01 order E2E flaky; D04 retention; UAT/peer sign-off; Jira chưa transition.
