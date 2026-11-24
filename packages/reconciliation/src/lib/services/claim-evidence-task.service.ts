import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import {
  ApplicationError,
  EvidenceStorage,
  RealtimeEventBusPort,
  UploadRateLimiter,
  type EvidenceObject,
  type EvidenceUploadUrl,
} from '@orca/shared';

import { rethrowClaimError } from '../domain/claim-error';
import type { ClaimEvidenceDto, ClaimVersionDto } from '../dto/claim.dto';

export interface ClaimEvidenceTask {
  readonly claimId: string;
  readonly fulfillmentOrderId: string;
  readonly sequenceNo: number;
  readonly incidentType: 'LOST' | 'DAMAGED';
  readonly status: 'OPEN' | 'INVESTIGATING';
  readonly version: number;
  readonly canSubmitEvidence: boolean;
}

interface StoredTaskEvidence extends EvidenceObject {
  readonly id: string;
  readonly tenantId: string;
  readonly verifiedAt: string | null;
  readonly version: number;
  readonly intentCreated: boolean;
  readonly createdAt: string;
}

function signedHeaders(
  signed: EvidenceUploadUrl,
  input: ClaimEvidenceDto,
): Readonly<Record<'Content-Type' | 'x-amz-checksum-sha256', string>> {
  const expectedChecksum = Buffer.from(input.sha256, 'hex').toString('base64');
  if (
    signed.method !== 'PUT' ||
    signed.headers['Content-Type'] !== input.contentType ||
    signed.headers['x-amz-checksum-sha256'] !== expectedChecksum
  ) {
    throw new ApplicationError({
      category: 'DEPENDENCY_UNAVAILABLE',
      code: 'UPLOAD.STORAGE_UNAVAILABLE',
      message:
        'The evidence upload signer returned an invalid signature contract.',
      messageKey: 'common.dependencyUnavailable',
      retryable: true,
    });
  }
  return {
    'Content-Type': signed.headers['Content-Type'],
    'x-amz-checksum-sha256': signed.headers['x-amz-checksum-sha256'],
  };
}

@Injectable()
export class ClaimEvidenceTaskService {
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

  async list(
    context: OrcaDatabaseContext,
    warehouseId: string,
    after?: string,
  ) {
    const tasks = await this.query<ClaimEvidenceTask[]>(
      context,
      Prisma.sql`SELECT public.orca_claim_evidence_task_list(${warehouseId}::uuid,${after ?? null}::uuid) AS value`,
    );
    const items = tasks.slice(0, 50);
    return {
      items,
      nextAfter: tasks.length > 50 ? (items[49]?.claimId ?? null) : null,
    };
  }

  private operation(
    kind: 'PRESIGN' | 'CHECK_UPLOAD' | 'GET_UPLOAD' | 'CONFIRM',
    warehouseId: string,
    claimId: string,
    evidenceId: string,
    request: object,
    context: OrcaDatabaseContext,
  ) {
    return this.query<StoredTaskEvidence>(
      context,
      Prisma.sql`SELECT public.orca_claim_evidence_task_operation(${kind},${warehouseId}::uuid,${claimId}::uuid,${evidenceId}::uuid,${JSON.stringify(request)}::jsonb) AS value`,
    );
  }

  private presignPreflight(
    warehouseId: string,
    claimId: string,
    evidenceId: string,
    request: object,
    context: OrcaDatabaseContext,
  ) {
    return this.query<{ tenantId: string }>(
      context,
      Prisma.sql`SELECT public.orca_claim_evidence_task_presign_preflight(${warehouseId}::uuid,${claimId}::uuid,${evidenceId}::uuid,${JSON.stringify(request)}::jsonb) AS value`,
    );
  }

  private cancelPresign(
    claimId: string,
    object: StoredTaskEvidence,
    context: OrcaDatabaseContext,
  ) {
    return this.query<boolean>(
      context,
      Prisma.sql`SELECT public.orca_claim_evidence_task_cancel_presign(${claimId}::uuid,${object.id}::uuid,${object.tenantId}::uuid,${object.createdAt}::timestamptz) AS value`,
    );
  }

  async presign(
    claimId: string,
    warehouseId: string,
    input: ClaimEvidenceDto,
    context: OrcaDatabaseContext,
  ) {
    // A read-only scope check must pass before consuming rate-limit quota.
    const preflight = await this.presignPreflight(
      warehouseId,
      claimId,
      input.evidenceId,
      input,
      context,
    );
    const actor =
      context.actorScope === 'TENANT'
        ? context.sellerUserId
        : context.platformUserId;
    let limit: Awaited<ReturnType<UploadRateLimiter['consume']>>;
    try {
      limit = await this.limiter.consume(preflight.tenantId, actor);
    } catch (cause) {
      throw new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'CLAIM.EVIDENCE_RATE_LIMITER_UNAVAILABLE',
        messageKey: 'common.dependencyUnavailable',
        message: 'Evidence uploads are temporarily unavailable.',
        retryable: true,
        cause,
      });
    }
    if (!limit.isAllowed)
      throw new ApplicationError({
        category: 'RATE_LIMIT',
        code: 'CLAIM.EVIDENCE_RATE_LIMITED',
        messageKey: 'claim.EVIDENCE_RATE_LIMITED',
        message: 'Wait before requesting another image upload.',
        details: { retryAfter: limit.retryAfterSeconds },
        retryable: true,
      });

    // The write gateway rechecks authorization, scope, version and idempotency.
    const object = await this.operation(
      'PRESIGN',
      warehouseId,
      claimId,
      input.evidenceId,
      input,
      context,
    );
    try {
      const signed = await this.storage.signUpload(object);
      const headers = signedHeaders(signed, input);
      // Recheck scope and atomically mark issuance before releasing a signed URL.
      // The DB marker protects this shared intent from a concurrent failed signer.
      await this.operation(
        'CHECK_UPLOAD',
        warehouseId,
        claimId,
        input.evidenceId,
        input,
        context,
      );
      return {
        id: object.id,
        method: signed.method,
        uploadUrl: signed.uploadUrl,
        expiresInSeconds: signed.expiresInSeconds,
        headers,
      };
    } catch (error) {
      if (object.intentCreated)
        await this.cancelPresign(claimId, object, context);
      throw error;
    }
  }

  async confirm(
    claimId: string,
    warehouseId: string,
    evidenceId: string,
    input: ClaimVersionDto,
    context: OrcaDatabaseContext,
  ) {
    const object = await this.operation(
      'GET_UPLOAD',
      warehouseId,
      claimId,
      evidenceId,
      input,
      context,
    );
    if (object.verifiedAt)
      return {
        id: object.id,
        verifiedAt: object.verifiedAt,
        version: object.version,
      };

    await this.storage.verify(object);
    // CONFIRM repeats authorization after the potentially slow object-store read.
    const verified = await this.operation(
      'CONFIRM',
      warehouseId,
      claimId,
      evidenceId,
      input,
      context,
    );
    void this.realtime
      ?.emitDomainSignal({
        dedupKey: `claim-evidence:${claimId}:${evidenceId}`,
        topic: 'claim.evidence_submitted',
        tenantId: verified.tenantId,
        warehouseId,
        payload: {
          claimId,
          evidenceId: verified.id,
          warehouseId,
        },
      })
      .catch(() => undefined);
    return {
      id: verified.id,
      verifiedAt: verified.verifiedAt,
      version: verified.version,
    };
  }
}
