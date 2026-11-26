# Kế hoạch chỉnh sửa: Đối soát COD 3PL → Chi trả tuần (T2 – T3 – T4)

## Trạng thái triển khai — 22/11/2026

- Backend A1–A3, B, C, D, E1 và theo dõi thu hồi cước riêng E3 đã được triển khai.
- A4 tạo notification intent `reconciliation.batch_due` CN 18:00, dedup theo lô/tuần; UI có cảnh báo lô chưa chốt/ngoại lệ và hạn chốt. Chưa có consumer gửi email kế toán; không coi outbox intent là email đã gửi.
- E2 chưa triển khai: thiếu file mẫu đối soát thật GHN/GHTK. CSV v1 được giữ nguyên.
- Chọn N giao dịch/lô. SePay chỉ dùng notification PRODUCTION đã xác thực, chưa khớp invoice; biên nhận tay do Accountant xác nhận và giữ nguồn chứng từ.
- COD khiếu nại nhiều dòng yêu cầu `codResolutions` theo từng dòng; không tự phân bổ tổng tiền giữa seller. Credit theo kỳ vọng + ADJUST = COD đã thống nhất. Thu hồi cước cho case trộn COD/cước cần phân bổ riêng, không đoán từ tổng tiền.
- Giai đoạn D áp dụng cửa sổ T4 00:00 đến trước T2 06:00 kế tiếp; thời điểm chuyển phải sau duyệt. `isLate` phản ánh chuyển sau T4.
- Frontend đã nối chứng từ tay/SePay, phân bổ COD theo dòng, báo cáo COD tồn, cảnh báo lô/hạn chốt và pending reconciliation trên bảng kê; chưa áp migration vào DB dự án. Contract và hướng dẫn triển khai nằm ở README billing/reconciliation và DB handoff.

### Kết quả kiểm chứng

- Backend: `npm run check:local` xanh (19 project test); `db:validate` và `db:generate` thành công. API build cuối đã bao gồm lịch chốt mới.
- PostgreSQL 16 dùng một lần: replay migration trên DB mới và DB nâng cấp, toàn bộ SQL regression; thiếu tiền, dùng trùng chứng từ, COD resolution + ADJUST, counter bất biến và SePay production/sandbox đều được kiểm tra.
- Payout Prisma/RLS integration: 15/15 test xanh. Các integration khác bị skip khi không có hạ tầng vẫn giữ nguyên điều kiện bảo vệ; không coi chúng là đã chạy.
- Frontend: TypeScript, lint (0 error; còn warning có sẵn), format và production build xanh; toàn bộ 1.632 test xanh, không skip. Máy không có Yarn nên `yarn verify` không chạy được; đã chạy các kiểm tra tương đương bằng npm riêng lẻ.
- Không kiểm thử chuyển khoản thật, file native GHN/GHTK hoặc gửi email thực tế; không áp migration vào DB dự án. Hai container test đã được dọn.

Các phần dưới đây giữ nguyên phân tích và đề xuất ban đầu để đối chiếu.

Nguồn đối chiếu: BWF-08 (Report3 2.2.3), UC-125, UC-130–134, UC-137–143, BR-39, BR-52.
Code hiện tại đã đọc: `packages/reconciliation/**`, migration `20261121090000_reconciliation_booked_cost`,
`packages/billing/src/lib/services/{weekly-payout,payout-command}.service.ts`,
`packages/billing/src/lib/{payout-worker.module,domain/payout-calendar}.ts`,
`apps/mock3pl/src/app/mock3pl.service.ts`.

## 1. Lịch tuần mục tiêu (giờ Asia/Ho_Chi_Minh)

| Mốc                       | Việc                                                                                          | Ai                 | Hiện trạng code                                                                                                                  |
| ------------------------- | --------------------------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Trong tuần → **CN 23:59** | Hãng gửi file + chuyển tiền COD. Kế toán upload, rà dòng lệch, **chốt lô** → ghi `COD_CREDIT` | Kế toán            | Có upload/đối chiếu/chốt; **không có hạn chót, không đối chiếu tiền về ngân hàng**                                               |
| **T2 06:00**              | Cutoff, sinh bảng kê tuần (COD đã chốt − phí chưa tất toán)                                   | Hệ thống           | Có (`payout-monday`, `0 6 * * 1`) — sinh `DRAFT`                                                                                 |
| **T2**                    | **Gửi** bảng kê cho người bán                                                                 | Hệ thống / Kế toán | Kế toán phải bấm `send` tay; quên gửi → T4 00:00 bảng kê `CLOSED`, toàn bộ dòng `DEFERRED`, người bán **không được trả tuần đó** |
| **T3 → 23:59**            | Người bán xác nhận hoặc khiếu nại từng dòng                                                   | Seller Owner       | Có (`confirm`, `dispute`, hạn `reviewDeadlineAt` = T4 00:00)                                                                     |
| **T4 00:00**              | Tự xác nhận dòng không khiếu nại; dòng khiếu nại hoãn                                         | Hệ thống           | Có (`payout-tuesday-deadline`, `0 0 * * 3`)                                                                                      |
| **T4**                    | Kế toán duyệt, chuyển khoản tay, ghi nhận chứng từ                                            | Kế toán            | Có, nhưng **chỉ cho phép đúng T4**; trễ sang T5 thì không ghi nhận được                                                          |

## 2. Lỗi / thiếu sót còn lại

### P1 — sai nghiệp vụ tiền

1. **COD được ghi có mà chưa xác minh tiền hãng đã về** (BWF-08: "Verified remitted COD"). `orca_recon_complete_batch` đặt `verified_at` và ghi `COD_CREDIT` chỉ dựa trên CSV. File sai/giả → ORCA trả người bán tiền chưa nhận.
2. **Kiện lệch COD bị kẹt vĩnh viễn.** Dòng `COD_MISMATCH` / `COLLECTION_REMITTANCE_MISMATCH` không bao giờ được ghi có; khiếu nại hãng `RESOLVED` chỉ lưu `agreedVnd`, không có bút toán. Người bán mất tiền COD của kiện đó nếu hãng không gửi lại trong file sau.
3. **Bảng kê T2 không được gửi tự động** (BWF-08: "the system generates and sends"). Rủi ro bảng kê `DRAFT` hết hạn → seller không được trả, không có cảnh báo.

### P2 — hở giữa đối soát và chi trả

4. **Không có hạn chót chốt lô trước cutoff T2.** Lô chốt sau T2 06:00 thì COD lặng lẽ sang tuần sau; không ai được báo.
5. **`orca_payout_pending` kiểm tra đối soát vô tác dụng**: điều kiện "posting chưa có ledger entry" không bao giờ đúng vì hai insert nằm cùng transaction. Không kiểm tra lô `PROCESSING` có kiện của seller.
6. **Không có báo cáo COD tồn đọng**: kiện `DELIVERED` có COD nhưng chưa xuất hiện trong file nào sau N ngày → không phát hiện hãng giữ tiền.
7. **Duyệt/chuyển tiền chỉ hợp lệ đúng T4** (`approve` kiểm `getUTCDay() === 3`, `pay` kiểm `transferredAt` là T4). Chuyển khoản thực tế trễ sang T5 (ngân hàng lỗi, ngày lễ) không có đường ghi nhận.
8. **Chỉ đọc được CSV của Mock 3PL.** File quyết toán thật GHN/GHTK bị từ chối (`UNSUPPORTED_HEADER`).

### P3

9. Lệch cước `OVERCHARGED`/`UNDERCHARGED` khiếu nại thắng không có bút toán thu hồi phía hãng (chỉ cần theo dõi nội bộ, không ảnh hưởng seller).
10. Thiếu cảnh báo cho kế toán khi lô có dòng `INVALID`/`NOT_FOUND` chưa xử lý gần hạn chót.

## 3. Kế hoạch chỉnh sửa

### Giai đoạn A — Nối đối soát vào lịch tuần (P1 #3, P2 #4 #5)

- **A1. Tự gửi bảng kê T2.** Trong `WeeklyPayoutService.generate`, sau khi tạo statement: chuyển `SENT` + `sentAt` ngay (ghi outbox `payout.sent` để gửi thông báo seller). Giữ `send` tay cho trường hợp tái sinh/revision. Cập nhật policy SQL nếu worker chưa được phép set `SENT`.
- **A2. Hạn chót chốt lô.** Thêm `RECON_BATCH_DEADLINE` = CN 23:59 vào `payout-calendar.ts` (`payoutWeek().reconDeadlineAt`). API `GET settlement-batches` trả thêm `dueForWeek`, `isLate`.
- **A3. Thay điều kiện chết trong `orca_payout_pending`** (migration mới): bỏ nhánh `reconciliation_postings` vô tác dụng; **không chặn** sinh bảng kê khi còn lô `PROCESSING` (một lô có nhiều seller), mà ghi `payout_statements.pending_recon_batch_count` để UI hiển thị "còn N lô chưa chốt, COD sẽ vào tuần sau".
- **A4. Cảnh báo kế toán** (worker, CN 18:00): lô `PROCESSING` hoặc còn dòng `NOT_FOUND/AMBIGUOUS/INVALID` → notification `reconciliation.batch_due`.

### Giai đoạn B — Xác minh tiền hãng về (P1 #1)

- **B1. Liên kết lô với giao dịch ngân hàng.** Bảng mới `reconciliation_batch_remittances(batch_id, bank_source_namespace, bank_reference, amount_vnd, received_at, evidence_ref)` + unique `(bank_source_namespace, bank_reference)` để một giao dịch không dùng cho hai lô.
- **B2. Nguồn chứng từ:** giao dịch SePay đi vào tài khoản ORCA (đã có `payment_notifications`) hoặc biên nhận ngân hàng thủ công (UC-127). Kế toán chọn giao dịch khi chốt lô.
- **B3. `orca_recon_complete_batch` bắt buộc:** tổng `net_vnd` dương của các dòng được ghi có ≤ tổng tiền đã liên kết; nếu thiếu → `REMITTANCE_NOT_VERIFIED`. Chỉ khi đủ mới đặt `verified_at` và ghi `COD_CREDIT`.
- Cần chốt: một lô ↔ nhiều giao dịch (hãng chuyển nhiều lần) — đề xuất cho phép N giao dịch.

### Giai đoạn C — Giải phóng COD lệch (P1 #2)

- **C1.** Khi khiếu nại hãng chuyển `RESOLVED` với `agreedVnd` cho dòng COD: tạo `reconciliation_postings(effect_kind='COD_CREDIT', effect_version=1)` theo số đã thống nhất, **chỉ khi** có chứng từ tiền về (dùng lại B1) — nếu kiện đã được ghi có ở lô khác thì unique constraint chặn như hiện tại.
- **C2.** Nếu số thống nhất khác `expected_cod`: ghi `ADJUST` (`sourceType='CARRIER_DISPUTE'`) để giải thích chênh lệch, và thêm `'CARRIER_DISPUTE'` vào `isPayoutProceeds` nếu nghiệp vụ coi là tiền trả được.
- **C3.** Sửa README reconciliation (hiện ghi "Resolution records the outcome only").

### Giai đoạn D — Linh hoạt ngày chuyển tiền (P2 #7)

- Cho phép `approve`/`pay` từ T4 đến trước cutoff T2 tuần sau; `transferredAt` ≥ `approvedAt`. Ghi `isLate=true` khi khác T4 để báo cáo. Cần bạn xác nhận vì đây là nới quy tắc "chuyển tiền thứ 4".

### Giai đoạn E — Báo cáo & định dạng hãng (P2 #6 #8, P3)

- **E1.** Báo cáo "COD chưa đối soát": kiện `DELIVERED`, `cod_amount_vnd > 0`, không có `COD_CREDIT`, quá `COD_AGING_DAYS` (mặc định 7) — theo hãng, theo seller.
- **E2.** Adapter định dạng file GHN/GHTK → map về `SettlementRow` v1. **Chặn bởi tài liệu:** cần file mẫu đối soát thật (thư mục `docs/API giao hàng/` hiện chưa có). Không đoán định dạng.
- **E3.** Theo dõi thu hồi cước khiếu nại thắng (bảng nội bộ, không đụng sổ seller).

## 4. Kiểm thử

- SQL: mở rộng `ss-1288-settlement-streaming.sql`, `reconciliation-booked-cost.sql`; thêm `recon-remittance-verification.sql` (thiếu tiền → từ chối chốt; một giao dịch không dùng cho 2 lô; COD dispute resolved → 1 posting).
- Jest: `weekly-payout.service.spec.ts` (auto `SENT`, cờ lô chưa chốt), `payout-calendar` (hạn CN 23:59), `payout-command.service.spec.ts` (giai đoạn D).
- Integration: `ledger-payout.integration.spec.ts` — kịch bản đầy đủ: upload CN → chốt có chứng từ → T2 bảng kê gửi tự động → T3 khiếu nại 1 dòng → T4 auto-confirm, duyệt, chuyển → dòng khiếu nại sang tuần sau.
- `npm run check:local`; FE `yarn verify` cho màn hình đối soát/bảng kê.

## 5. Thứ tự đề xuất

A (nhỏ, nối lịch tuần ngay) → B (chặn rủi ro tiền lớn nhất) → C (phụ thuộc B) → D (cần bạn chốt) → E (E2 chờ tài liệu hãng).

## 6. Cần bạn chốt

1. T2 tự gửi bảng kê hay vẫn để kế toán bấm gửi (kèm nhắc việc)?
2. Hạn chót chốt lô: CN 23:59 có phù hợp lịch hãng chuyển COD?
3. Có nới ngày chuyển tiền ra ngoài T4 (giai đoạn D) không?
