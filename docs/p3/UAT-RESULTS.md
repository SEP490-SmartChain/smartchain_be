# P3 — UAT results, task mapping và sign-off (C12)

Ngày: 2026-11-13 (Asia/Ho_Chi_Minh). Owner kỹ thuật: Codex Master. Trạng thái tổng: **LOCAL TECHNICAL ACCEPTANCE EVIDENCE — UAT SIGN-OFF CHƯA CÓ**.

Tài liệu này **không** thay thế chữ ký người dùng/peer. Không có mục nào dưới đây được ghi là “user accepted” hoặc “peer reviewed” khi chưa có người thật xác nhận. Jira không được truy cập trong session này (không có API/credential), nên cột Jira là **đề xuất dựa trên bằng chứng**, không phải transition đã thực hiện.

## 1. Môi trường và phạm vi

| Hạng mục                     | Giá trị                                                                                   |
| ---------------------------- | ----------------------------------------------------------------------------------------- |
| BE candidate                 | `fb0850f6922e145bb411709d6e42d243463b786c` + P3 working-tree patch (chưa commit)          |
| FE candidate                 | `67de6076c2621a7f3ec95a96d67153a33236ce43` + P3 working-tree patch (chưa commit)          |
| Database                     | PostgreSQL 16 disposable, loopback-only, migration replay thật; không DB dự án/production |
| Redis / carrier              | Redis 7 disposable + mock3pl simulator local (không carrier thật, không người thật)       |
| Browser                      | Chrome for Testing 151 (cache local) qua CDP thuần; **connected browser run chưa chạy**   |
| Hardware/off-host/CI browser | Không có; các môi trường này vẫn `NOT VERIFIED`                                           |

## 2. Kịch bản đã kiểm và bằng chứng

| #   | Kịch bản (màn 4–5 + trace)                                                                                                           | Actor                   | Bằng chứng (command/artifact)                                                                                                                        | Kết quả                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 1   | Count: plan/window/bin/SKU, overlap lock, assignment live                                                                            | Manager                 | `run-slice C06` 7/7 — `artifacts/p3/run-slice/C06-2026-11-13T03-26-17-850Z`                                                                          | PASS                                                  |
| 2   | Count: Staff blind (không expected/variance), scan mismatch, zero, evidence, review/resnapshot/post một COUNT_ADJUST                 | Staff + Manager         | C06 spec + C07 FE test (`sprint7-cycle-count` 11/11) + C03 contract                                                                                  | PASS (service/FE); HTTP connected chưa chạy           |
| 3   | Return: 7 ngày, cumulative cap, partial/duplicate, provenance, arrival/QC 48h, Manager review, restock original lot, no auto-dispose | Owner/Ops/Staff/Manager | `run-slice C05` 18/18 — `C05-…03-25-58-193Z`                                                                                                         | PASS                                                  |
| 4   | Reverse waybill cancel: request→relay→carrier confirmed/unknown/refused, return freight void once, outbound regression               | Ops/Admin               | SQL suite `SS-1307 42/42` + `SS-1315 17/17`; connected `p3-completion` 10/10, `return-recall` 15/15, fanout 2/2, billing 1/1 — `artifacts/p3/gate3/` | PASS (local disposable); peer review/user UAT chưa có |
| 5   | Trace forward/backward, cursor, affected masked export, recall, notice dedupe, revoke                                                | Ops/Manager             | `run-slice C04` 18/18 — `C04-…04-17-06-049Z`; C10 masking/audit — `C10-…03-26-36-354Z`                                                               | PASS                                                  |
| 6   | Trace/recall 10k NFR + integrity 100-way last unit + ledger reconcile                                                                | Ops/System              | `run-slice C09` 3/3 PASS — `C09-…04-14-47-806Z` (cold 404.7ms/warm 337.2ms/max page 1278.9ms)                                                        | PASS (local PG16 profile)                             |
| 7   | Privacy: PII canary responses/logs/export/event/signed URL/DB; evidence authz; immutability; retention hiện trạng PENDING            | Ops/Staff               | C10 spec 9/9 + scanner 16/16 self-test; retention không implement                                                                                    | PARTIAL — retention NOT VERIFIED                      |
| 8   | Order→allocation→fulfillment E2E tại candidate SHA (D01)                                                                             | System                  | `run-allocation-tests.mjs` (đang chạy trong batch C12; xem VERIFICATION §C12)                                                                        | Chờ kết quả; nếu fail/không chạy → NOT VERIFIED       |
| 9   | PITR recovery drill (RPO/RTO, WAL fail path)                                                                                         | System                  | `run-pitr-drill.mjs` (đang chạy batch C12)                                                                                                           | Chờ kết quả; off-host vẫn NOT VERIFIED                |
| 10  | Browser E2E màn 4–5 thật (C08)                                                                                                       | 7 roles                 | Harness `--dry-run` PASS (10 scenario/364 step); connected run chưa chạy                                                                             | PREPARED — CONNECTED RUN PENDING                      |

## 3. Defects / findings

- Không có defect P0/P1 trong phạm vi automated local đã chạy (xem review độc lập ở `docs/p3/VERIFICATION.md` §C12; reviewer: xem kết quả cuối).
- Defect đã phát hiện và sửa trong quá trình: (1) C09 trace NFR fail thật → index + joined projection, rerun PASS; (2) migration reverse-cancel bản đầu rebuild RLS policy làm mất nhánh P3 actor → sửa preserve-old-qual, SQL suite PASS; (3) runner C02 parse ANSI/container leak → sửa + test.
- Known gaps (không phải defect giả): retention/anonymization chưa implement (D04); `freight_fee_reversals` chưa có consumer invoice/payout; NFR-18 coverage chưa đo; connected browser/CI browser lane chưa chạy; SRS approval chưa xác minh; NFR-09 end-to-end/FEFO single-SKU 10k chưa đạt; order E2E flaky.
- Independent Codex Quality Reviewer: **Approve with non-blocking comments**, không có P0/P1; các finding P2/P3 đã xử lý/ghi nhận — chi tiết và trạng thái tại `docs/p3/VERIFICATION.md` §C11.3.
- Review round 2 (6 finding + FAULT-01): đã sửa C08 disposable allowlist/run binding, reverse-cancel ARRIVED race (SECURITY DEFINER eligibility + pre-carrier recheck), retry CANCEL_UNKNOWN reset counter, `receivedQty` type của scenario, runner container cleanup/source binding đầy đủ; FAULT-01 post-commit response loss vẫn **NOT VERIFIED**. Evidence tại `docs/p3/VERIFICATION.md` mục “Review round 2”.

## 4. Task mapping (đề xuất Jira — KHÔNG có transition thực hiện)

| Jira    | Snapshot               | Bằng chứng P3 liên quan                                                                                        | Đề xuất                                                                 |
| ------- | ---------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| SS-1102 | Epic To Do             | Toàn bộ child bên dưới                                                                                         | Giữ OPEN tới khi children đủ                                            |
| SS-1134 | Parent returns         | C05 18/18, C11 reverse cancel SQL+integration PASS, safe-browser pending                                       | Giữ OPEN (UAT/connected còn thiếu)                                      |
| SS-1139 | Parent trace/recall    | C03 contract 16/16, C04 18/18, C10 masking/audit 9/9, C09 NFR PASS                                             | Giữ OPEN (connected/UAT còn thiếu)                                      |
| SS-1140 | Recall/reallocate      | C04 18/18 (eligibility, atomicity, race, same-warehouse replacement, picked/shortage) + D01 order E2E nếu pass | Có thể Done sau reviewer xác nhận + order E2E evidence; chưa transition |
| SS-1142 | Swagger                | C03 nested schemas + 16 contract tests; wire/OpenAPI normalization ghi trong DECISIONS/VERIFICATION            | Có thể Done sau review; chưa transition                                 |
| SS-1307 | Post-delivered returns | D03 migration v2 + SQL 42/42 + integration 10/10; billing reversal consumer chưa có; peer review chưa có       | Giữ OPEN tới peer/user review                                           |
| SS-1144 | Parent cycle count     | C06 7/7 + C07 FE 11/11                                                                                         | Giữ OPEN (browser connected)                                            |
| SS-1145 | Blind count            | C06 Staff omission key-level + C07 FE blind tests                                                              | Có thể Done nếu product chấp nhận service+FE evidence; browser pending  |
| SS-1148 | KEEP                   | `plans/p3/DECISIONS.md` D01 + order E2E candidate                                                              | Chờ order E2E result; KEEP đã ghi nhận                                  |
| SS-1149 | Tests                  | C04–C11 suites + SQL 451 assertions + connected 28 tests; NFR-18 coverage chưa                                 | Giữ OPEN tới C12 coverage                                               |
| SS-1150 | Demo màn 4–5           | C08 prepared only                                                                                              | Giữ OPEN                                                                |
| SS-1151 | Browser E2E            | C08 prepared only                                                                                              | Giữ OPEN                                                                |
| SS-1322 | Freeze/UAT             | Integrity/perf PASS local; recovery/coverage/privacy retention/UAT sign-off chưa                               | Giữ OPEN                                                                |
| SS-439  | Legacy RLS In Review   | DB SQL suite (RLS/invariants 451 PASS) + slices restricted-role                                                | Đề xuất map evidence rồi đóng; chưa transition                          |
| SS-440  | Legacy Swagger         | C03 contract evidence                                                                                          | Đề xuất map; chưa transition                                            |
| SS-441  | Legacy tests           | Unit/integration/connected local suites                                                                        | Đề xuất map; chưa transition                                            |

Quy tắc: chỉ Done khi reviewer xác nhận và (với ticket cần UAT/peer) có sign-off thật. Không tự đổi workflow Jira trong session này.

## 5. Sign-off

| Vai trò                 | Tên         | Kết luận                                             | Ngày       |
| ----------------------- | ----------- | ---------------------------------------------------- | ---------- |
| Codex Master (kỹ thuật) | —           | Evidence local đã tổng hợp; không thay mặt user/peer | 2026-11-13 |
| User/UAT thật           | **Chưa có** | **NOT SIGNED**                                       | —          |
| Peer P1                 | **Chưa có** | **NOT SIGNED**                                       | —          |

Vì chưa có chữ ký user/peer, SS-1322 và các ticket yêu cầu UAT/peer review **không được tuyên Done**.
