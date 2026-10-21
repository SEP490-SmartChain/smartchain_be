import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AiInferenceLogStore, type AiInferenceLogRecord } from '@orca/db';
import { ApplicationError, PackagingAi } from '@orca/shared';

import { AiDailyQuota } from './ai-daily-quota';
import { aiEnabled, aiModel } from './ai-gateway.config';
import type {
  AiPackagingResult,
  AuthorizedPackagingImage,
  PackagingInference,
} from './ai-gateway.types';
import {
  AiProviderError,
  ClaudePackagingProvider,
  validatePackagingImage,
} from './claude-packaging.provider';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Internal optional inference only. This service has no HTTP transport and no
 * business write API. Receiving authorization/acceptance belongs to SS-1095.
 */
@Injectable()
export class AiGatewayService extends PackagingAi {
  constructor(
    private readonly config: ConfigService,
    private readonly quota: AiDailyQuota,
    private readonly logs: AiInferenceLogStore,
    private readonly provider: ClaudePackagingProvider,
  ) {
    super();
  }

  override isEnabled(): boolean {
    return aiEnabled(this.config);
  }

  override async readPackaging(
    input: AuthorizedPackagingImage,
  ): Promise<AiPackagingResult> {
    if (!aiEnabled(this.config))
      return { status: 'DISABLED', manualEntryAvailable: true };
    try {
      validatePackagingImage(input);
      if (
        ![
          input.actorOwnerRef,
          input.tenantId,
          input.warehouseId,
          input.sourceRefId,
        ].every((id) => UUID.test(id)) ||
        typeof input.sourceVersion !== 'string' ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(input.sourceVersion) ||
        !Number.isFinite(Date.parse(input.sourceVersion)) ||
        new Date(input.sourceVersion).toISOString() !== input.sourceVersion
      )
        throw new Error('Invalid AI source context.');
    } catch {
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'PLATFORM.AI_INPUT_INVALID',
        message:
          'An authorized receiving context and a supported packaging image are required.',
      });
    }
    // Copy once so a caller cannot change bytes while quota/log operations wait.
    const image = { ...input, bytes: Uint8Array.from(input.bytes) };
    let record: AiInferenceLogRecord;
    try {
      const model = aiModel(this.config);
      if (!(await this.quota.consume()))
        return { status: 'QUOTA_EXCEEDED', manualEntryAvailable: true };
      record = {
        inference_id: randomUUID(),
        phase: 'STARTED',
        outcome: 'STARTED',
        purpose: 'PACKAGING_LOT_EXPIRY',
        actor_owner_ref: image.actorOwnerRef,
        tenant_id: image.tenantId,
        warehouse_id: image.warehouseId,
        source_ref_id: image.sourceRefId,
        source_version: image.sourceVersion,
        model,
        prompt_version: 'packaging-v1',
      };
      // Fail closed before spending money if the attempt cannot be recorded.
      await this.logs.append(record);
    } catch {
      return { status: 'UNAVAILABLE', manualEntryAvailable: true };
    }
    const started = performance.now();
    let result: PackagingInference;
    try {
      result = await this.provider.infer(image);
    } catch (error: unknown) {
      try {
        await this.logs.append({
          ...record,
          phase: 'FINISHED',
          outcome:
            error instanceof AiProviderError
              ? error.outcome
              : 'PROVIDER_UNAVAILABLE',
          duration_ms: Math.round(performance.now() - started),
        });
      } catch {
        /* STARTED remains as evidence; never expose an unlogged suggestion. */
      }
      return { status: 'UNAVAILABLE', manualEntryAvailable: true };
    }
    try {
      await this.logs.append({
        ...record,
        phase: 'FINISHED',
        outcome: 'SUCCEEDED',
        duration_ms: Math.round(performance.now() - started),
        input_tokens: result.inputTokens,
        output_tokens: result.outputTokens,
      });
    } catch {
      // The write may have committed. Do not fabricate a provider failure or
      // replace an uncertain terminal outcome with a second terminal record.
      return { status: 'UNAVAILABLE', manualEntryAvailable: true };
    }
    return {
      status: 'PENDING',
      inferenceId: record.inference_id,
      model: record.model,
      requiresHumanReview: true,
      suggestion: result.suggestion,
    };
  }
}
