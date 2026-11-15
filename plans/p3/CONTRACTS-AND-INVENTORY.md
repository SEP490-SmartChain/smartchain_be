# P3 — inventory và hợp đồng khóa ở Wave 1

Trạng thái: đặc tả để duyệt cùng [PLAN.md](../../PLAN.md). Source snapshot xem plan. Các artifact/code ở mục 4 là **deliverable dự kiến**, chưa được tạo hoặc chạy.

## 1. Inventory source

| Boundary               | Nguồn thực thi                                                                                                                                     | Quy tắc                                                          |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| DB                     | `packages/db/prisma/schema.prisma`, migrations liên quan                                                                                           | Prisma generated client/transaction; không collection map tự đặt |
| Count/disposal/putback | `packages/inventory/src/lib/dto/inventory-workflow.dto.ts`, `services/inventory-workflow.service.ts`, `domain/workflow-command.ts` dưới cùng `lib` | Giữ helper journal/version/role hiện hữu                         |
| Return/QC/stock        | `packages/inventory/src/lib/dto/return-workflow.dto.ts`, `services/return-workflow.service.ts`, `services/return-stock.service.ts`                 | Original fulfillment-item-lot provenance, scoped state machine   |
| Trace/recall           | `packages/inventory/src/lib/services/lot-trace.service.ts`, `lot-recall.service.ts`                                                                | Projection riêng; FEFO chung; transactional replacement          |
| HTTP                   | `apps/api/src/app/inventory/inventory-workflow.controller.ts`, `return-workflow.controller.ts`, `lot-trace.controller.ts`                          | Auth → live scope → DTO → service → envelope                     |
| OpenAPI                | `apps/api/src/app/common/openapi/api-envelope.decorator.ts`, response DTOs ở inventory app                                                         | Dùng decorator sẵn có, không viết envelope mới                   |
| Reverse dispatch       | `packages/dispatch/src/lib/services/dispatch.service.ts`, `repositories/dispatch.repository.ts`                                                    | `RETURN` direction, booking/cancel uncertainty phải reconcile    |
| Failed-return ingest   | `packages/inventory/src/lib/returns-worker.module.ts`, SQL functions trong migrations                                                              | Scoped system job; bounded queue sweep, không bypass RLS         |
| FE                     | `src/features/inventory/api/inventoryWorkflowApi.ts`, `lotTraceApi.ts`, return API source hiện hữu                                                 | `apiClient`, Zod, stable operation ID và scope revision          |

Prisma entities cần inventory: `InventoryStock`, `InventoryOperationRecord`, `InventoryReservation`, `InventoryTransaction`, `ProductLot`, `FulfillmentItemLot`, `Shipment`, `ReturnOrder`, `ReturnLine`, `StockDispositionRequest`, `CycleCount`, `CycleCountLine`, `CycleCountOperation`, `CycleCountStockClaim`, outbox/audit và các reference liên quan. Không sao chép schema thành entity interfaces viết tay; test dùng `Prisma.*GetPayload` hoặc select có `satisfies Prisma.*Select` khi cần typed DB fixture.

## 2. HTTP inventory trong scope

Prefix ngoài cùng `/api`; controller prefix dưới đây đã có `v1`. FE `apiClient` xử lý prefix chung. Không gắn `/api` hai lần. `:warehouseId` ở path là resource scope cần authorize từ principal, không phải quyền do client cấp.

Ký hiệu:

- `Command = { operationId: UUIDv4, expectedVersion: integer >= 1 }`.
- `Result = { id: UUID, version: number, status: string }`.
- `Evidence = { contentType: image/png|image/jpeg|image/webp, fileSizeBytes: 12..5242880, sha256: 64 lower-hex }`.
- `Review = Command & { decision: APPROVE|REJECT, reason: string 3..1000 }`.
- `Page<T> = { items: T[], nextCursor: UUID|null }` **trong `data` của success envelope**. Giữ contract hiện hữu dù phần khác trong repo dùng `meta.pagination`.
- UUID/enum/min/max phải có runtime validation; kiểu `string` trong TS không chứng minh UUID hợp lệ.

### 2.1 Cycle count

Base `v1/warehouses/:warehouseId/inventory-workflows`.

| Method/path                   | Input                                                                                                                  | `data` output / invariant                                                           |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| GET `counts/options`          | Auth + warehouse                                                                                                       | `{bins:[{id,code,barcode?:string\|null}],staff:[{id,fullName}],skuCodes:string[]}`  |
| POST `counts`                 | `CountPlanDto`: operationId, binIds? (≤50), skuCodes? (≤100; each ≤64), countWindowStart?/End? ISO, assigneeId, reason | `Result & {lineCount:number}`; valid scoped bins/staff/window, overlap claim atomic |
| GET `counts`                  | cursor? UUID                                                                                                           | `Page<WorkflowCountDto>`; Staff projection omit expected/variance                   |
| POST `counts/:id/assignment`  | `Command + assigneeId + reason`                                                                                        | `Result`; live assignment và audit                                                  |
| POST `counts/:id/observation` | `Command + lineId + binScan + skuScan + lotScan + observedQty + evidence`                                              | `Result`; observedQty integer 0..1e6; lotScan empty chỉ non-lot                     |
| POST `counts/:id/review`      | `Review`                                                                                                               | `Result`; Manager, đúng version/reason                                              |
| POST `counts/:id/resnapshot`  | `Review` theo DTO hiện có                                                                                              | `Result`; giữ lịch sử round, invalidates stale observation đúng contract            |
| POST `counts/:id/post`        | `Command`                                                                                                              | `Result`; Manager và current approval, một ledger effect                            |
| POST `counts/:id/evidence`    | Query `lineId` UUIDv4 bắt buộc + body `Evidence`                                                                       | `{method:'PUT',uploadUrl,expiresInSeconds,headers}` scoped upload                   |
| GET `counts/evidence/:id`     | Auth + id                                                                                                              | Signed download projection của controller; kiểm live scope/expiry                   |

Count fields: `id`, `version`, `status`, `reviewReason`, `round`, `snapshotAt`, `assignedToPlatformUserId`, `createReason`, `countWindowStart`, `countWindowEnd`, `lines`. Status hiện tại: `PLANNED|COUNTING|REVIEW|APPROVED|POSTED`. FE cho phép một số metadata optional để tương thích; không âm thầm siết required nếu payload hiện hành chưa bảo đảm.

Line fields: `id`, `sku`, `lotCode?`, `binCode?`, `observedQty:number|null`, `reviewStatus:PENDING|APPROVED|REJECTED`, `hasEvidence`. Chỉ Manager được nhận `expectedQty`, `varianceQty`, `variancePercent`; Staff không được nhận cả key với null/undefined sau JSON. Tạo fixture Staff từ projection allowlist, không chỉ ẩn UI.

### 2.2 Return

Base `v1/warehouses/:warehouseId/returns`.

| Method/path                       | Input                                                                                                                                           | Output / invariant                                               |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| GET `bins`                        | Auth/scope                                                                                                                                      | Bin options đúng origin warehouse                                |
| GET `eligible`                    | Query DTO/controller hiện hành                                                                                                                  | Delivered provenance còn eligible, không leak seller khác        |
| GET root                          | cursor?                                                                                                                                         | Page return projections trong `return-workflow-response.dto.ts`  |
| POST root                         | operationId, fulfillmentOrderId, reason, lines[1..100] `{fulfillmentItemLotId,qty:1..1e6}`, pickup `{name,phone,address,provinceCode,wardCode}` | `Result`; ≤7 ngày và cumulative cap, concurrency safe            |
| POST `:id/authorize`              | `Command + parcel:{weightG:1..50000,lengthCm/widthCm/heightCm:1..200}`                                                                          | `Result`; Ops, reverse origin/payer đúng contract                |
| POST `:id/arrival`                | `Command + parcelScan`                                                                                                                          | `Result`; Staff physical confirmation                            |
| POST `:id/lines/:lineId/evidence` | `Evidence`                                                                                                                                      | Private signed upload contract                                   |
| GET `:id/lines/:lineId/evidence`  | Auth/scope                                                                                                                                      | Private signed download contract                                 |
| POST `:id/inspection`             | `Command + lineId + receivedQty + classification:ACCEPTED\|DAMAGED\|UNKNOWN + evidence`                                                         | `Result`; receivedQty 1..1e6, QC/SLA/audit                       |
| POST `:id/review`                 | `Command + lineId + decision:APPROVE\|CORRECT + reason`                                                                                         | `Result`; Manager; khác enum count review                        |
| POST `:id/stock`                  | `Command + lineId + toBinId + destination:SELLABLE\|QUARANTINE + binScan + skuScan + lotScan`                                                   | `Result`; original lot, scoped physical receipt, no auto dispose |

Cancel entry có sẵn: `POST /api/v1/shipments/:id/cancel`, Ops/Admin, controller trả `{result}` qua envelope hiện hành. Tuy nhiên SQL `orca_request_waybill_cancel` trong migration `20261020120000_waybill_cancel_request` chỉ nhận OUTBOUND và chưa có migration override. `DispatchRepository.claimCancel`/`hasCancelIntent` lọc `packingRecordId`, trong khi reverse job truyền `returnOrderId`. Đây là gap reverse cancel đã xác minh; không suy worker đã hỗ trợ RETURN chỉ vì có method `cancel`.

D03 mở rộng có điều kiện entry/correlation hiện hữu: giữ OUTBOUND behavior, bind RETURN đúng case/tenant/warehouse/direction, kiểm reverse chưa handover/arrival, giữ lease/version và uncertain outcome. Relay scan cũng phải nhận RETURN có return reference mà không đòi packing record. Hủy waybill không tự hủy case, hoàn tiền hay đổi stock. `orca_dispatch_void_freight` hiện tra `packing_record_id`/`outbound-freight`, nên phải đối chiếu reverse fee source và reversal policy trước reuse. Các status/error và billing effects được Codex chốt trước work order; không tự đặt state/endpoint mới.

### 2.3 Trace/recall

Base `v1/warehouses/:warehouseId/trace`.

| Method/path                   | Input/role               | Output                                                                   |
| ----------------------------- | ------------------------ | ------------------------------------------------------------------------ |
| GET `lots/:id`                | cursor?, Ops             | `Page<TraceRow>`                                                         |
| GET `parcels/:id`             | cursor?, Ops/Manager     | `Page<TraceRow>`; code hiện dùng fulfillmentOrderId cho parcel reference |
| GET `lots/:id/affected`       | cursor?, Ops             | `Page<AffectedRow>` + audited export                                     |
| POST `lots/:id/recall`        | `Command + reason`, Ops  | `Result & {releasedQty,reallocatedQty,recoveryCount}`                    |
| POST `lots/:id/notifications` | `Command + cursor?`, Ops | `{queued,examined,nextCursor}`                                           |

`TraceRow` source projection: `id`, `lotId`, `lotCode`, `lotStatus`, `lotVersion`, `sku`, `binCode`, `allocatedQty`, `pickedQty`, `returnedQty`, `fulfillmentOrderId`, `orderId`, `status`, `picks:[{id,qty,pickedAt,pickerId}]`, `shipments:[{id,trackingNumber,deliveredAt,status}]`. Dates JSON ISO; nullable fields suy từ service/select/Prisma, không tự thay null bằng empty string.

`AffectedRow = {id,orderId,parcelId,name,phone,qty}`. Name/phone đã mask tại BE projection, không phải FE mới che. `parcelId` hiện là fulfillment-order reference, không thay bằng shipment ID vì thấy tên giống nhau. CSV phải neutralize formula input và paginate hết phạm vi được phép.

Recall giữ cùng tenant/warehouse và eligibility; giải phóng unpicked holds, cấp lại eligible stock theo FEFO, picked/shortage tạo recovery exception. Không tự biến exception thành stock mới, không tự cấp từ kho khác để làm đẹp kết quả.

### 2.4 Màn 4 regression: disposal/putback

Cùng base inventory-workflows. Các routes giữ nguyên, không giao thêm lane riêng sửa chung service:

| Method | Paths                                                       | DTO/source                                                     |
| ------ | ----------------------------------------------------------- | -------------------------------------------------------------- |
| GET    | `disposals`, `putbacks`, `putback-options`                  | Workflow list + projection controller/service                  |
| POST   | `disposals`                                                 | `DispositionRequestDto`                                        |
| POST   | `disposals/:id/review`, `disposals/:id/revoke`              | Review/command theo controller                                 |
| POST   | `disposals/:id/evidence`, `disposals/:id/execute`           | Evidence / `DispositionConfirmDto`                             |
| GET    | `disposals/evidence/:id`                                    | Scoped evidence download                                       |
| POST   | `putbacks`, `putbacks/:id/retarget`, `putbacks/:id/confirm` | `PutbackRequestDto`, `PutbackRetargetDto`, `PutbackConfirmDto` |

Consent/policy, live authority và physical confirmation phải giữ. DTO output chi tiết và errors của nhóm regression này được C01 trích từ controller/response DTO hiện hữu trước giao scenario; không tự thêm business route. Mọi route static có thể match dynamic cần đăng ký trước và có HTTP regression.

### 2.5 HTTP errors

Envelope sẵn có: success `{success:true,data,meta:{timestamp,path,requestId}}`; failure `{success:false,error:{code,message,statusCode,details?},meta}`. Không lộ SQL/stack/cause/raw provider payload.

| Tình huống                                | Nguồn contract cần giữ                                                                                    |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Invalid DTO/UUID                          | Global validation/exception filter; HTTP 400 theo runtime đã xác minh                                     |
| Chưa xác thực                             | Auth guard, HTTP 401                                                                                      |
| Sai role/scope/live grant                 | `AUTH.FORBIDDEN` ở IAM guard hoặc `INVENTORY.FORBIDDEN` ở service, HTTP 403; test đúng layer              |
| Resource không thấy trong scope           | `INVENTORY.NOT_FOUND` khi service phát sinh, HTTP 404; không buộc mọi read trả 404 nếu hiện là empty page |
| Stale/state/idempotency/quantity conflict | `inventoryError` hiện phân loại CONFLICT, HTTP 409; giữ code cụ thể source                                |
| 422 hoặc mã khác                          | Chỉ document nếu filter/domain thực phát sinh; không chép danh sách lỗi mẫu V2 vào mọi endpoint           |

C03 phải chụp status + code thực bằng test với global pipes/filter rồi ghi decorators theo từng endpoint. Không đổi semantics chỉ để khớp Swagger.

## 3. Events, worker và canonical dictionary

| Contract                                       | Producer / payload đã đọc                                                                            | Invariant / consumer cần đối chiếu C01                                                                     |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `return.requested`, `return.reverse_requested` | ReturnWorkflowService; `{version:1,returnOrderId}`; outbox tenant/warehouse/aggregate return         | Reverse booking worker đọc đúng ID, idempotent side effect; không gửi pickup PII trong event mở rộng tùy ý |
| `lot.recalled`                                 | LotRecallService; `{version:1,lotId,operationId,releasedQty,reallocatedQty,recoveryCount}`           | Transaction cùng stock changes và journal                                                                  |
| `recall.exported`                              | LotTraceService; `{version:1,actorId,warehouseId,cursor,rowIds}`; PLATFORM audit                     | Không chứa raw contact; audit mỗi page theo source                                                         |
| `recall.customer_notification`                 | `{lotId,parcelId,orderId,qty}`; deterministic event id theo lot/parcel                               | Dedupe, server-selected recipient; signed delivery retry                                                   |
| `q.returns.ingest` / job `ingest`              | `ReturnsWorkerModule`, payload `{}`                                                                  | Scoped `returns_ingest` / `returns.create`; SLA sweep, tối đa 100 source mỗi tick, bounded retry           |
| `shipment.returned` → ingest → billing/fanout  | SQL functions `orca_failed_return_next`, `orca_ingest_failed_return`; dispatch/tracking/outbox paths | C01 trích exact payload/version/consumer từ code/migration; không bịa từ tên event                         |

Không thêm event/RPC mới theo template. Những hàng còn consumer/payload chưa freeze là blocker của work order liên quan, không cho DeepSeek tự hoàn thiện hợp đồng.

| Canonical field                   | Nghĩa và điều cấm                                                                  |
| --------------------------------- | ---------------------------------------------------------------------------------- |
| `operationId`                     | UUIDv4 ổn định cho một ý định; unknown outcome retry cùng key và payload           |
| `expectedVersion`                 | CAS request; không đổi thành `expectedRevision`                                    |
| `version`                         | Version response/entity; không dùng làm operation key                              |
| `assigneeId`                      | Input plan/assignment; response là `assignedToPlatformUserId`, không rename cả hai |
| `warehouseId`                     | Resource scope authorize bằng principal và live grant                              |
| `tenantId`                        | Seller identity từ trusted context/provenance; không tin client body               |
| `fulfillmentItemLotId`            | Return provenance; không lotId/productId thay thế                                  |
| `parcelId` / `fulfillmentOrderId` | Giữ semantics thực tế của trace projection; không đồng nhất `shipment.id`          |
| `observedQty`                     | 0 hợp lệ; null là chưa đếm, không dùng truthiness                                  |
| `expectedQty` / variance          | Manager-only response; Staff omission là security assertion                        |
| `classification` / `destination`  | QC ACCEPTED/DAMAGED/UNKNOWN khác SELLABLE/QUARANTINE                               |
| `decision`                        | Count APPROVE/REJECT khác return APPROVE/CORRECT                                   |
| `nextCursor`                      | UUID hoặc null; không dùng offset hoặc đổi envelope                                |
| `sha256`                          | Evidence bytes digest; không thay bằng digest của filename/JSON metadata           |

## 4. Compiler lock và canonical fixtures — C02

### 4.1 Thiết kế được duyệt cùng plan

`scripts/p3/contracts.ts` là **test/build tooling** của BE, lấy types từ public `@orca/inventory` và Prisma generated client. Nó không được import ngược vào production domain. Nếu cần public view type mới, Master export từ inventory sau khi khóa shape; shared package không import ngược inventory.

Ví dụ bắt buộc giữ nguyên nguyên tắc type derivation:

```ts
import type { CountPlanDto, CountObservationDto, CountAssignmentDto, ReturnRequestDto, ReturnStockDto, RecallLotDto, LotTraceService } from '@orca/inventory';

export type P3Commands = {
  countPlan: CountPlanDto;
  countAssignment: CountAssignmentDto;
  countObservation: CountObservationDto;
  returnRequest: ReturnRequestDto;
  returnStock: ReturnStockDto;
  recall: RecallLotDto;
};

export type TraceResult = Awaited<ReturnType<LotTraceService['trace']>>;
export type AffectedResult = Awaited<ReturnType<LotTraceService['affected']>>;

export const makeCanonicalCountPlan = (overrides: Partial<P3Commands['countPlan']> = {}): P3Commands['countPlan'] => ({
  operationId: '11111111-1111-4111-8111-111111111111',
  assigneeId: '22222222-2222-4222-8222-222222222222',
  binIds: ['33333333-3333-4333-8333-333333333333'],
  skuCodes: ['P3-SYNTHETIC-SKU'],
  reason: 'Periodic count fixture',
  ...overrides,
});

export const canonicalEvidence = {
  contentType: 'image/png',
  fileSizeBytes: 12,
  sha256: '0'.repeat(64),
} satisfies P3Commands['countObservation']['evidence'];
```

Evidence ví dụ trên chỉ là **shape fixture**, không là PNG hợp lệ đã upload. Connected fixture phải tạo bytes PNG thật, size và checksum thực; không dùng digest giả để qua storage validation. DB fixtures cấp UUID từ seed/runId cho mỗi scenario để không replay nhầm giữa tests.

C02 mở rộng map cho toàn bộ request/response P3 trong mục 2 bằng type alias/DTO source, không `Record<string, any>` hay double-cast `unknown as T`. Response OpenAPI DTO phải `implements` source-derived view khi khả thi và test key/nullability/enum đầy đủ.

### 4.2 Artifacts và pipeline

1. Master tạo `scripts/p3/contracts.ts`, `scripts/p3/contract-fixtures.ts`, `scripts/p3/contracts.spec.ts`, `scripts/p3/tsconfig.json`, `scripts/p3/check-contracts.mjs` với paths/Nx boundaries đúng cấu hình hiện hữu.
2. Generator/checker dùng TypeScript tooling đã có để xuất concrete wire declarations từ source-owned DTO/service projections (không chứa imports Nest/Prisma) vào BE `docs/p3/contracts/p3-wire.generated.ts`; Master đồng bộ đúng bytes sang FE `src/features/inventory/api/p3-wire.generated.ts`. Không generate trace types từ Swagger baseline đang generic; OpenAPI equivalence được kiểm sau C03. Giữ endpoint-specific nullable/optional và enum, không chuyển mọi type thành `unknown`/`string` để “generate thành công”.
3. Fixtures JSON xuất ở BE `docs/p3/contracts/canonical-fixtures.json`, FE `tests/fixtures/p3-canonical-contracts.json`; có checksum và source SHA trong manifest. Hai repo compile/test độc lập, không cần sibling source tại runtime.
4. BE fixture validation dùng DTO decorators/global rules và service projections; FE `tests/p3-contracts.test.mjs` parse chính các Zod schema production và kiểm request typed theo wire declarations. C07 đổi các P3 API input rộng thành type phù hợp; runtime input vẫn validate.
5. Checker không chỉ so hai file copy. Phải regenerate từ source rồi compare; negative test đổi tên/type/nullability/required field phải fail. Dùng compile fixtures/`@ts-expect-error` có mục tiêu trong test để xác minh expected rejection, không suppression production.
6. Shared contract changes trong Wave 2 trả về C02/Master, regenerate và chạy lại cả hai repo trước resume gói phụ thuộc. Fixture mới theo scenario có thể dùng factory/overrides, không tự sao chép cấu trúc shared entity.

### 4.3 Nghiệm thu C02

- DTO/request và DB shape có source-owned type; compile bắt field sai, payload không bị `any` hóa.
- FE parser chấp nhận actual permitted projection, từ chối fixture sai; Staff field leak bị test phát hiện dù schema Manager có optional fields.
- Gate 1 kiểm source-derived DTO/service projections, runtime DTO validation và FE parser fixtures; chưa yêu cầu Swagger trace hoàn chỉnh vì C03 sửa schema đó sau Gate 1. HTTP/OpenAPI/FE equivalence đầy đủ bắt buộc ở C03/Gate 2 và C12.
- Generated artifacts deterministic, stale detection fail đúng, hai checkout cùng contract hash.
- Node runtime/compiler invocation được script kiểm trên máy thật; không khẳng định đoạn TS trong Markdown tự nó đã compile.
