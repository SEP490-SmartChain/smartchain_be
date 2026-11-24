import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import {
  ApplicationError,
  EvidenceStorage,
  RealtimeEventBusPort,
  UploadRateLimiter,
  type EvidenceObject,
} from '@orca/shared';

import type {
  ClaimCommandResult,
  ClaimDocument,
  ClaimSourceOption,
} from '../domain/claim-contract';
import { claimError, rethrowClaimError } from '../domain/claim-error';
import type {
  ClaimCreateDto,
  ClaimDecisionDto,
  ClaimEvidenceDto,
  ClaimInvestigationDto,
  ClaimVersionDto,
} from '../dto/claim.dto';

interface StoredEvidence extends EvidenceObject {
  readonly id: string;
  readonly verifiedAt: string | null;
}
@Injectable()
export class ClaimsService {
  constructor(
    private readonly db: PrismaService,
    private readonly storage: EvidenceStorage,
    private readonly limiter: UploadRateLimiter,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}
  private async query<T>(
    context: OrcaDatabaseContext,
    statement: Prisma.Sql,
  ): Promise<T> {
    return this.db
      .withOrcaActor(context, async (tx) => {
        const [row] = await tx.$queryRaw<{ value: T }[]>(statement);
        if (!row)
          throw new ApplicationError({
            category: 'UNEXPECTED',
            code: 'CLAIM.RESULT_MISSING',
            messageKey: 'claim.RESULT_MISSING',
            message: 'Claim result is unavailable.',
          });
        return row.value;
      })
      .catch(rethrowClaimError);
  }
  async list(context: OrcaDatabaseContext, after?: string, status?: string) {
    const rows = await this.query<ClaimDocument[]>(
      context,
      Prisma.sql`SELECT public.orca_claim_list(${after ?? null}::uuid,${status ?? null}) AS value`,
    );
    return {
      items: rows.slice(0, 50),
      nextCursor: rows.length > 50 ? (rows[49]?.id ?? null) : null,
    };
  }
  async options(context: OrcaDatabaseContext, search?: string, after?: string) {
    const rows = await this.query<ClaimSourceOption[]>(
      context,
      Prisma.sql`SELECT public.orca_claim_options(${search ?? ''},${after ?? null}::uuid) AS value`,
    );
    return {
      items: rows.slice(0, 50),
      nextCursor:
        rows.length > 50 ? (rows[49]?.fulfillmentItemId ?? null) : null,
    };
  }
  async get(id: string, context: OrcaDatabaseContext): Promise<ClaimDocument> {
    const row = await this.query<ClaimDocument | null>(
      context,
      Prisma.sql`SELECT public.orca_claim_json(${id}::uuid) AS value`,
    );
    if (!row) throw claimError('NOT_FOUND');
    return row;
  }
  private command(
    kind: string,
    id: string,
    operationId: string,
    payload: object,
    context: OrcaDatabaseContext,
  ) {
    return this.query<ClaimCommandResult>(
      context,
      Prisma.sql`SELECT public.orca_claim_command(${kind},${id}::uuid,${operationId}::uuid,${JSON.stringify(payload)}::jsonb) AS value`,
    );
  }
  create(input: ClaimCreateDto, context: OrcaDatabaseContext) {
    return this.command(
      'OPEN',
      input.operationId,
      input.operationId,
      {
        fulfillmentItemId: input.fulfillmentItemId,
        affectedQty: input.affectedQty,
        incidentType: input.incidentType,
        declaredCostVnd: input.declaredCostVnd ?? null,
        returnOrderId: input.returnOrderId ?? null,
        note: input.note,
      },
      context,
    ).then((res) => {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `claim-opened:${res.id}`,
          topic: 'claim.opened',
          tenantId: context.tenantId ?? null,
          warehouseId: context.warehouseId ?? null,
          payload: { claimId: res.id, incidentType: input.incidentType },
        })
        .catch(() => undefined);
      return res;
    });
  }
  investigate(
    id: string,
    input: ClaimInvestigationDto,
    context: OrcaDatabaseContext,
  ) {
    return this.command(
      'INVESTIGATE',
      id,
      input.operationId,
      {
        expectedVersion: input.expectedVersion,
        responsibility: input.responsibility,
        complete: input.complete,
        note: input.note,
      },
      context,
    ).then((res) => {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `claim-investigated:${id}:${input.operationId}`,
          topic: 'claim.investigated',
          tenantId: context.tenantId ?? null,
          payload: { claimId: id, responsibility: input.responsibility },
        })
        .catch(() => undefined);
      return res;
    });
  }
  decide(id: string, input: ClaimDecisionDto, context: OrcaDatabaseContext) {
    return this.command(
      input.decision,
      id,
      input.operationId,
      { expectedVersion: input.expectedVersion, note: input.note },
      context,
    ).then((res) => {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `claim-decided:${id}:${input.operationId}`,
          topic: 'claim.decided',
          tenantId: context.tenantId ?? null,
          payload: { claimId: id, decision: input.decision },
        })
        .catch(() => undefined);
      return res;
    });
  }
  private photo(
    kind: string,
    id: string,
    evidenceId: string,
    input: object,
    context: OrcaDatabaseContext,
  ) {
    return this.query<StoredEvidence>(
      context,
      Prisma.sql`SELECT public.orca_claim_evidence_operation(${kind},${id}::uuid,${evidenceId}::uuid,${JSON.stringify(input)}::jsonb) AS value`,
    );
  }
  async presign(
    id: string,
    input: ClaimEvidenceDto,
    context: OrcaDatabaseContext,
  ) {
    // SQL authorizes before the storage/rate-limit dependencies are touched.
    const object = await this.photo(
      'PRESIGN',
      id,
      input.evidenceId,
      input,
      context,
    );
    const claim = await this.get(id, context);
    const actor =
      context.actorScope === 'TENANT'
        ? context.sellerUserId
        : context.platformUserId;
    const limit = await this.limiter.consume(claim.tenantId, actor);
    if (!limit.isAllowed)
      throw new ApplicationError({
        category: 'RATE_LIMIT',
        code: 'CLAIM.EVIDENCE_RATE_LIMITED',
        messageKey: 'claim.EVIDENCE_RATE_LIMITED',
        message: 'Wait before requesting another image upload.',
        retryable: true,
      });
    const signed = await this.storage.signUpload(object);
    await this.photo('CHECK_UPLOAD', id, input.evidenceId, input, context);
    return { id: object.id, ...signed };
  }
  async confirm(
    id: string,
    evidenceId: string,
    input: ClaimVersionDto,
    context: OrcaDatabaseContext,
  ) {
    const object = await this.photo(
      'GET_UPLOAD',
      id,
      evidenceId,
      input,
      context,
    );
    if (object.verifiedAt)
      return { id: object.id, verifiedAt: object.verifiedAt };
    await this.storage.verify(object);
    const verified = await this.photo(
      'CONFIRM',
      id,
      evidenceId,
      input,
      context,
    );
    return { id: verified.id, verifiedAt: verified.verifiedAt };
  }
  async download(id: string, evidenceId: string, context: OrcaDatabaseContext) {
    const object = await this.photo(
      'GET_DOWNLOAD',
      id,
      evidenceId,
      {},
      context,
    );
    const signed = await this.storage.signDownload(object.objectKey);
    await this.photo('GET_DOWNLOAD', id, evidenceId, {}, context);
    return signed;
  }
  async cancel(id: string, evidenceId: string, context: OrcaDatabaseContext) {
    await this.photo('CANCEL', id, evidenceId, {}, context);
    return { id: evidenceId, cancelled: true };
  }
}
