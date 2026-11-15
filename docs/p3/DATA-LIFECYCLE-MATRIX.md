# P3 — Data lifecycle / privacy matrix (D04)

Ngày: 2026-11-13. Owner: Codex Master. Trạng thái implementation: **ABSENT — POLICY LOCKED, EXECUTION NOT IMPLEMENTED**. Tài liệu này khóa policy và chứng minh vì sao P3 **không** chạy purge/anonymize; mọi criterion retention/privacy phải giữ `NOT VERIFIED` cho tới khi có thiết kế redaction được duyệt và test đầy đủ.

## 1. Policy khóa từ baseline (NFR-19)

| Tham số                            | Giá trị khóa                                                                                                                                                                                      | Nguồn                                  |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Recipient/contact retention cutoff | **24 tháng** sau khi đơn đạt trạng thái terminal (delivered/completed/cancelled/returned theo definition của orders), tính theo calendar cutoff tại `Asia/Ho_Chi_Minh`; tháng đang mở không purge | `docs/ORCA-SRS-TRACEABILITY.md` NFR-19 |
| Recall evidence retention          | Giữ tới **lot expiry + 6 tháng**; lot không expiry → hold                                                                                                                                         | NFR-19                                 |
| Holds bắt buộc                     | no-expiry lot; claim/dispute active; return case đang mở; audit/ledger/immutable business records; legal/retention policy chưa chốt                                                               | D04 plan                               |
| Cutoff calendar                    | Đầu tháng kế tiếp của mốc tuổi dữ liệu; chỉ purge row có `created/completed` < cutoff; không dùng rolling “now - 24m” tuỳ request                                                                 | D04 decision                           |
| Redaction vs immutable             | Không UPDATE/DELETE bảng append-only/ledger/evidence; redaction (nếu có) phải qua cơ chế correction/redaction riêng có audit, giữ business totals/provenance                                      | plan §2 D04 + convention §18           |
| Backup                             | Backup/PITR nằm ngoài lifecycle purge; backup lifecycle report riêng; không tuyên “đã ẩn PII khỏi backup”                                                                                         | C11 work order                         |

## 2. Bề mặt dữ liệu và owner

| Surface                                                                   | Field nhạy cảm                                        | Owner/module                        | Trạng thái bảo vệ hiện tại                                                         | Hành động P3                                       |
| ------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------- |
| `orders`                                                                  | `recipientName`, `recipientPhone`, `recipientAddress` | orders                              | Projection Staff omit; Owner detail có theo policy; không trigger bất biến         | **Không purge**; C10 canary read-path              |
| `return_orders.pickup_address`                                            | pickup name/phone/address                             | inventory (returns)                 | Lưu Json trong return + `workflowJournal.command` (append-only)                    | **Không purge**; blocker redaction                 |
| `inventory_operation_records`                                             | command payload có pickup PII                         | inventory                           | Append-only trigger + grant SELECT/INSERT                                          | **Không redaction**; blocker                       |
| `exception_operations`                                                    | correction evidence chứa address                      | inventory/platform                  | Immutable INSERT-only                                                              | **Không redaction**                                |
| `audit_logs` (Mongo)                                                      | fullName/phone trong before/after                     | iam/platform                        | Immutable ở app layer, **không TTL**                                               | Ghi gap; không purge                               |
| `outbox_events`                                                           | `user.profile_updated` chứa phone/fullName            | iam                                 | Không allowlist như shipment event                                                 | Ghi gap; cần contract riêng                        |
| Worker log / OTP queue                                                    | email, OTP                                            | iam                                 | Pino redaction chỉ API; worker dùng logger mặc định; OTP job payload               | Ghi gap; sửa thuộc C11 nếu được duyệt              |
| Evidence (S3/MinIO)                                                       | ảnh/PDF/checksum                                      | uploads/inventory/allocation/claims | Private + checksum-bound + scope recheck; TTL URL 900/300s; không revoke URL đã ký | **Không xóa object**; C10 test authz/expiry        |
| `SellerNotification/ReceiptNotification/InventoryNotification*.recipient` | email/phone                                           | inventory/iam                       | Lưu DB, trigger recipient ownership                                                | **Không purge**                                    |
| Warehouse contact                                                         | contactName/Phone/Email                               | catalog/platform                    | Trả qua API catalog theo `warehouse.read`                                          | Cần D04 field-owner review; C10 canary role matrix |
| `maskedPayload.content` (SePay)                                           | free text có thể chứa tên/SĐT                         | billing                             | Masked nhưng giữ content                                                           | Ghi gap; test canary                               |
| Ledger/ledger evidence                                                    | business amounts/references                           | billing/inventory                   | Append-only trigger, immutable                                                     | **Cấm** purge/update                               |
| Backup/PITR                                                               | toàn bộ DB                                            | platform                            | `backup-db.sh` KEEP_DAYS 14, R2 optional; PITR runner disposable                   | Report riêng; không tuyên retention                |

## 3. Cutoff / hold / action matrix

| State                                                                  | Tuổi dữ liệu                 | Hold?                      | Action P3 (theo quyết định D04)                                                              |
| ---------------------------------------------------------------------- | ---------------------------- | -------------------------- | -------------------------------------------------------------------------------------------- |
| Order terminal + không claim/dispute/return mở + không recall evidence | > 24 tháng (calendar cutoff) | Không (eligible về policy) | **Không execute**: implementation PENDING; test chỉ assert policy/matrix + canary hiện trạng |
| Order terminal nhưng có claim/dispute/return mở                        | bất kỳ                       | Có                         | Hold; không purge                                                                            |
| Order có lot thuộc recall evidence                                     | < lot expiry + 6 tháng       | Có                         | Hold                                                                                         |
| Lot không expiry                                                       | bất kỳ                       | Có                         | Hold                                                                                         |
| Audit/ledger/immutable evidence                                        | bất kỳ                       | Có                         | Không purge/update; correction mechanism riêng                                               |
| Evidence object hết hạn URL                                            | bất kỳ                       | Không (URL)                | Không xóa object; authorize lại mỗi download                                                 |
| Backup/PITR                                                            | theo backup chain            | Có (ngoài scope)           | Backup lifecycle report riêng                                                                |

## 4. Vì sao không implement purge trong P3

1. PII tồn tại trong bảng append-only/immutable (`inventory_operation_records`, `exception_operations`, ledger/evidence/frozen count/manifest). Plan cấm tháo trigger để redaction; chưa có correction/redaction function được thiết kế + migration + system-job allowlist, nên purge sẽ hoặc fail trigger hoặc phải mở lỗ hổng immutability.
2. PITR/backup sẽ tái sinh dữ liệu trước purge; cần backup lifecycle policy/report riêng trước khi retention có hiệu lực thật.
3. Chưa có job principal SYSTEM hẹp + allowlist cho retention; worker hiện deny các job ngoài `iam_outbox_audit`.
4. Đây là thay đổi material về privacy/DB lifecycle, vượt phạm vi plan đã duyệt → phải cập nhật plan và xin duyệt trước khi implement.

## 5. Phạm vi C10 (được phép làm)

- `scripts/p3/check-privacy-evidence.mjs` + `.test.mjs`: canary/scan harness fail-closed cho response/log/export/event/signed URL/DB read-path.
- `packages/inventory/src/lib/services/p3-privacy.integration.spec.ts`: matrix tests hiện trạng — PII canary không lọt ra API/export/event; Staff omission; evidence authz/expiry; immutability trigger vẫn chặn UPDATE/DELETE; retention/cutoff tests ghi **PREPARED — IMPLEMENTATION PENDING** (không skip giả xanh, không fake success).
- Ghi rõ kết quả vào `docs/p3/VERIFICATION.md`; tiêu chí privacy/retention của SS-1322 giữ **OPEN/NOT VERIFIED**.

## 6. Điều kiện để đóng criterion trong tương lai (cần duyệt scope mới)

1. Thiết kế redaction/correction cho từng bảng immutable (function SQL mới + audit + test rollback/replay), không drop trigger.
2. Retention job bounded/cursor/checkpoint/retry, principal SYSTEM riêng + allowlist job, dry-run mode, hold query chính thức.
3. Backup lifecycle report + bằng chứng storage deletion/reconcile; không tuyên retention khi backup còn giữ PII.
4. Chạy trên DB disposable với seed canary đủ state (before/after cutoff, hold, replay), và trên môi trường vận hành thật mới được tuyên đạt.
