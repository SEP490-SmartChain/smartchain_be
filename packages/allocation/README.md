# @orca/allocation

Nx tags: `type:feature`, `scope:allocation`

Chọn kho xuất theo tồn kho thực, sinh đơn con khi hàng nằm rải rác, đẩy đơn con vào hàng đợi, phân bổ lại COD theo tỷ lệ, lưu vết lý do quyết định. Ánh xạ FE-25 → FE-29.

Quyết định sản phẩm 2026-11-18: phân bổ kho không ước tính cước trước đóng gói. Quy tắc `TOTAL_COST` cũ dùng lựa chọn kho gần nhất có tồn đủ điều kiện; `EXPIRY_FIRST`, FEFO, kiểm tra năng lực kho và giới hạn ba kiện vẫn áp dụng. Thiếu bảng giá/cost basis không tạo hold ở bước này. Snapshot chi phí lịch sử vẫn đọc được. Báo giá hãng dùng số đo thực sau đóng gói, do `@orca/dispatch` xử lý; xem [quyết định giá API](../../docs/API-DIRECT-FREIGHT-PRICING.md).

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

Luồng Sprint 5, API, nguồn SRS/Jira, cấu hình và cách kiểm thử trên DB dùng một lần:
[SPRINT5-ALLOCATION-PICKING.md](../../docs/SPRINT5-ALLOCATION-PICKING.md).

## Sprint 6 handover confirmation

Signing a draft manifest requires an explicit physical `confirmedParcelCount` (integer 1–100), a nonblank trimmed signer name and a verified private photograph of the signed handover document. The carrier-issued receipt reference is optional. The count must match current locked manifest membership; mismatch returns `PACK.PARCEL_COUNT_MISMATCH` without changing the manifest, parcels or outbox. Send the same operation UUID and payload again after a timeout; definite validation/business rejection allows correction and a new operation. Existing clients must supply this required count.

Picking pages select only displayed reference fields and reservation quantities. The 500-line page contract and row-level authorization stay unchanged; the write-side parcel/wave graph is loaded only for commands that need it. The 501-line real database regression covers cursor continuity and shortage evidence.

Pick confirmation results also contain `fulfillmentOrderId` and `fulfillmentStatus` (`PICKING` or
`PICKED`), computed from all remaining assigned holds in the same transaction as consumption.
The UI hands off to packing only on server-confirmed `PICKED`, by fulfillment UUID and assigned
warehouse rather than seller-scoped order codes. Stored legacy scan results are preserved;
replays without these additive fields do not trigger automatic packing navigation.

Physical evidence, optional carrier receipts, safe draft removal and concurrent retry contract: [handover evidence](../../docs/HANDOVER-EVIDENCE.md).

Manifest printing distinguishes a draft form for handwritten collection details/signatures from a signed warehouse confirmation record. The latter prints the saved carrier representative, optional receipt reference and warehouse confirmation timestamp (Vietnam time); handwritten signatures remain on the stored evidence photograph. Apply `20261106010000_manifest_signer_snapshot` before deploying the API: it adds the representative snapshot and restores historical names only from unambiguous handover events matching the warehouse, manifest and photograph. Missing historical data remains null; no signatures are synthesized. Warehouse confirmation remains separate from carrier pickup/delivery status.
