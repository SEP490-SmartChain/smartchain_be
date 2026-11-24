import { Injectable } from '@nestjs/common';

import {
  FULFILLMENT_SLA_RISK_FEATURE_VERSION,
  FulfillmentSlaRiskModel,
  type FulfillmentSlaRiskArtifactCheck,
  type FulfillmentSlaRiskArtifactRef,
  type FulfillmentSlaRiskBatchItemOutput,
  type FulfillmentSlaRiskBatchRequest,
} from '@orca/shared';

import {
  loadAndVerifyArtifact,
  loadAndVerifyReleaseDecision,
  type CalibratedProbabilityBin,
} from './fulfillment-sla-risk-artifact';
import { scoreWithArtifact } from './fulfillment-sla-risk.scorer';

@Injectable()
export class FulfillmentSlaRiskProvider extends FulfillmentSlaRiskModel {
  override async verifyArtifact(
    ref: FulfillmentSlaRiskArtifactRef,
  ): Promise<FulfillmentSlaRiskArtifactCheck> {
    if (ref.featureVersion !== FULFILLMENT_SLA_RISK_FEATURE_VERSION) {
      return { valid: false, reason: 'FEATURE_VERSION_UNSUPPORTED' };
    }
    const loaded = await loadAndVerifyArtifact({
      artifactPath: ref.artifactPath,
      expectedDigest: ref.expectedDigest,
      expectedSource: ref.source,
    });
    if (!loaded.ok) {
      return { valid: false, reason: loaded.reason };
    }
    if (ref.requireReleaseDecision) {
      if (!ref.releaseDecisionPath) {
        return { valid: false, reason: 'RELEASE_DECISION_REQUIRED' };
      }
      if (!ref.releaseDecisionDigest) {
        return { valid: false, reason: 'RELEASE_DECISION_DIGEST_REQUIRED' };
      }
      if (!ref.warehouseId) {
        return { valid: false, reason: 'RELEASE_DECISION_WAREHOUSE_REQUIRED' };
      }
    }
    let releaseDecisionDigest: string | undefined;
    if (ref.releaseDecisionPath) {
      const release = await loadAndVerifyReleaseDecision({
        decisionPath: ref.releaseDecisionPath,
        expectedDecisionDigest: ref.releaseDecisionDigest,
        expectedArtifactDigest: loaded.digest,
        expectedSource: loaded.artifact.source,
        expectedModelVersion: loaded.artifact.modelVersion,
        warehouseId: ref.warehouseId,
      });
      if (!release.ok) {
        return { valid: false, reason: release.reason };
      }
      releaseDecisionDigest = release.digest;
    }
    return {
      valid: true,
      source: loaded.artifact.source,
      modelVersion: loaded.artifact.modelVersion,
      digest: loaded.digest,
      ...(releaseDecisionDigest ? { releaseDecisionDigest } : {}),
    };
  }

  override async scoreBatch(
    request: FulfillmentSlaRiskBatchRequest,
  ): Promise<readonly FulfillmentSlaRiskBatchItemOutput[]> {
    if (request.featureVersion !== FULFILLMENT_SLA_RISK_FEATURE_VERSION) {
      throw new Error('Unsupported fulfillment SLA risk featureVersion');
    }
    const loaded = await loadAndVerifyArtifact({
      artifactPath: request.artifact.artifactPath,
      expectedDigest: request.artifact.expectedDigest,
      expectedSource: request.artifact.source,
    });
    if (!loaded.ok) {
      throw new Error(
        `Fulfillment SLA risk artifact unavailable: ${loaded.reason}`,
      );
    }
    let approvedBins: readonly CalibratedProbabilityBin[] | undefined;
    if (request.artifact.requireReleaseDecision) {
      if (
        !request.artifact.releaseDecisionPath ||
        !request.artifact.releaseDecisionDigest ||
        !request.artifact.warehouseId
      ) {
        throw new Error(
          'Fulfillment SLA risk release decision rejected: RELEASE_DECISION_REQUIRED',
        );
      }
    }
    if (request.artifact.releaseDecisionPath) {
      const release = await loadAndVerifyReleaseDecision({
        decisionPath: request.artifact.releaseDecisionPath,
        expectedDecisionDigest: request.artifact.releaseDecisionDigest,
        expectedArtifactDigest: loaded.digest,
        expectedSource: loaded.artifact.source,
        expectedModelVersion: loaded.artifact.modelVersion,
        warehouseId: request.artifact.warehouseId,
      });
      if (!release.ok) {
        throw new Error(
          `Fulfillment SLA risk release decision rejected: ${release.reason}`,
        );
      }
      approvedBins = release.decision.approvedProbabilityBins;
    }
    return request.items.map((item) =>
      scoreWithArtifact(loaded.artifact, loaded.digest, item, approvedBins),
    );
  }
}
