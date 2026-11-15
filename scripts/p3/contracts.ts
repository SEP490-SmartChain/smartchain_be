/**
 * P3 canonical wire-contract source of truth (build/test tooling only).
 *
 * Every type below is derived from production source:
 * - request shapes from public `@orca/inventory` DTO classes (runtime validated
 *   by the same class-validator decorators the API uses);
 * - response shapes from the actual Nest controllers, so the wire contract is
 *   the service/controller projection rather than a hand-copied Swagger model.
 *
 * This module is intentionally runtime-free: it only uses `import type`, so the
 * artifact generator and fixture factory can execute it without resolving the
 * Nest application graph. It must never be imported by production code.
 */
import type {
  CountAssignmentDto,
  CountObservationDto,
  CountPlanDto,
  DispositionConfirmDto,
  DispositionRequestDto,
  PutbackConfirmDto,
  PutbackRequestDto,
  PutbackRetargetDto,
  RecallLotDto,
  RecallNotifyDto,
  ReturnArrivalDto,
  ReturnAuthorizeDto,
  ReturnInspectDto,
  ReturnRequestDto,
  ReturnReviewDto,
  ReturnStockDto,
  WorkflowCommandDto,
  WorkflowEvidenceDto,
  WorkflowListQueryDto,
  WorkflowReviewDto,
} from '@orca/inventory';
import type { InventoryWorkflowController } from '../../apps/api/src/app/inventory/inventory-workflow.controller';
import type { LotTraceController } from '../../apps/api/src/app/inventory/lot-trace.controller';
import type { ReturnWorkflowController } from '../../apps/api/src/app/inventory/return-workflow.controller';

/**
 * Request contracts for every P3 mutation/list operation. Keys are stable and
 * used by the generated wire artifact, fixture catalog and FE request types.
 */
export type P3Requests = {
  countPlan: CountPlanDto;
  countAssignment: CountAssignmentDto;
  countObservation: CountObservationDto;
  countReview: WorkflowReviewDto;
  countCommand: WorkflowCommandDto;
  countEvidence: WorkflowEvidenceDto;
  workflowListQuery: WorkflowListQueryDto;
  disposalRequest: DispositionRequestDto;
  disposalReview: WorkflowReviewDto;
  disposalExecute: DispositionConfirmDto;
  putbackRequest: PutbackRequestDto;
  putbackRetarget: PutbackRetargetDto;
  putbackConfirm: PutbackConfirmDto;
  returnRequest: ReturnRequestDto;
  returnAuthorize: ReturnAuthorizeDto;
  returnArrival: ReturnArrivalDto;
  returnInspect: ReturnInspectDto;
  returnReview: ReturnReviewDto;
  returnStock: ReturnStockDto;
  recall: RecallLotDto;
  recallNotify: RecallNotifyDto;
};

type ControllerResult<C, M extends keyof C> = C[M] extends (
  ...args: never[]
) => infer R
  ? Awaited<R>
  : never;

/** Response contracts derived from the real controller return projections. */
export type P3Responses = {
  countPage: ControllerResult<InventoryWorkflowController, 'counts'>;
  countOptions: ControllerResult<InventoryWorkflowController, 'countOptions'>;
  countPlanResult: ControllerResult<InventoryWorkflowController, 'createCount'>;
  countCommandResult: ControllerResult<InventoryWorkflowController, 'observe'>;
  countEvidenceUpload: ControllerResult<
    InventoryWorkflowController,
    'countEvidence'
  >;
  evidenceDownload: ControllerResult<
    InventoryWorkflowController,
    'countDownload'
  >;
  disposalPage: ControllerResult<InventoryWorkflowController, 'disposals'>;
  disposalCommandResult: ControllerResult<
    InventoryWorkflowController,
    'requestDisposal'
  >;
  disposalEvidenceUpload: ControllerResult<
    InventoryWorkflowController,
    'disposalEvidence'
  >;
  putbackPage: ControllerResult<InventoryWorkflowController, 'putbacks'>;
  putbackOptions: ControllerResult<
    InventoryWorkflowController,
    'putbackOptions'
  >;
  putbackCommandResult: ControllerResult<
    InventoryWorkflowController,
    'requestPutback'
  >;
  returnPage: ControllerResult<ReturnWorkflowController, 'list'>;
  returnEligiblePage: ControllerResult<ReturnWorkflowController, 'eligible'>;
  returnBins: ControllerResult<ReturnWorkflowController, 'bins'>;
  returnCommandResult: ControllerResult<ReturnWorkflowController, 'request'>;
  returnEvidenceUpload: ControllerResult<ReturnWorkflowController, 'evidence'>;
  returnEvidenceDownload: ControllerResult<
    ReturnWorkflowController,
    'download'
  >;
  tracePage: ControllerResult<LotTraceController, 'forward'>;
  parcelTracePage: ControllerResult<LotTraceController, 'backward'>;
  affectedPage: ControllerResult<LotTraceController, 'affected'>;
  recallResult: ControllerResult<LotTraceController, 'recall'>;
  recallNotifyResult: ControllerResult<LotTraceController, 'notify'>;
};

export type P3Contract = {
  requests: P3Requests;
  responses: P3Responses;
};

/** Source files whose bytes are hashed into the generated artifact manifest. */
export const P3_SOURCE_FILES = [
  'packages/inventory/src/lib/dto/inventory-workflow.dto.ts',
  'packages/inventory/src/lib/dto/return-workflow.dto.ts',
  'apps/api/src/app/inventory/inventory-workflow.controller.ts',
  'apps/api/src/app/inventory/return-workflow.controller.ts',
  'apps/api/src/app/inventory/lot-trace.controller.ts',
  'packages/inventory/src/lib/services/lot-trace.service.ts',
  'packages/inventory/src/lib/services/lot-recall.service.ts',
] as const;
