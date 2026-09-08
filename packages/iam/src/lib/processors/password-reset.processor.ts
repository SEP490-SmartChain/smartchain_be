import { randomUUID } from 'node:crypto';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { type Job, UnrecoverableError } from 'bullmq';

import { AuthClock } from '../adapters/auth-clock';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import { PASSWORD_RESET_DELIVERY_SUPPRESSED } from '../domain/password-reset.errors';
import {
  PASSWORD_RESET_QUEUE,
  PASSWORD_RESET_TTL_SECONDS,
  type ResetCommand,
} from '../domain/password-reset.types';
import { PasswordResetRepository } from '../repositories/password-reset.repository';
import { PasswordResetDeliveryService } from '../services/password-reset-delivery.service';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64_REGEX = /^[0-9a-f]{64}$/i;

@Processor(PASSWORD_RESET_QUEUE)
@Injectable()
export class PasswordResetProcessor extends WorkerHost {
  private readonly logger = new Logger(PasswordResetProcessor.name);

  constructor(
    private readonly deliveryService: PasswordResetDeliveryService,
    private readonly repository: PasswordResetRepository,
    private readonly crypto: PasswordResetCrypto,
    private readonly clock: AuthClock,
  ) {
    super();
  }

  async process(job: Job<ResetCommand>): Promise<void> {
    const start = process.hrtime.bigint();
    const command = job.data;

    this.validateCommand(command);

    if (command.target === null) {
      this.logger.log(
        JSON.stringify({
          event: 'password_reset_job_completed',
          deliveryId: command.deliveryId,
          requestId: command.requestId,
          tenantId: null,
          skipped: 'no_target',
        }),
      );
      return;
    }

    const target = command.target;
    const commandWithTarget = {
      ...command,
      target,
    };

    const requestedAtMs = Date.parse(command.requestedAt);
    const now = this.clock.now();
    const expiresAt = new Date(
      requestedAtMs + PASSWORD_RESET_TTL_SECONDS * 1000,
    );

    if (now.getTime() >= expiresAt.getTime()) {
      this.logger.log(
        JSON.stringify({
          event: 'password_reset_job_completed',
          deliveryId: command.deliveryId,
          requestId: command.requestId,
          tenantId: target.tenantId,
          skipped: 'expired',
        }),
      );
      return;
    }

    const token = this.crypto.issue(commandWithTarget);
    const tokenHash = this.crypto.hash(token);

    const prepared = await this.repository.prepare({
      command: commandWithTarget,
      tokenHash,
      expiresAt,
      now,
    });

    if (
      prepared.outcome === 'sent' ||
      prepared.outcome === 'failed' ||
      prepared.outcome === 'suppressed'
    ) {
      this.logger.log(
        JSON.stringify({
          event: 'password_reset_job_completed',
          deliveryId: command.deliveryId,
          requestId: command.requestId,
          tenantId: target.tenantId,
          skipped: prepared.outcome,
        }),
      );
      return;
    }

    const leaseId = randomUUID();
    const claimed = await this.repository.claim(
      target,
      command.deliveryId,
      leaseId,
      this.clock.now(),
    );

    if (!claimed) {
      this.logger.warn(
        JSON.stringify({
          event: 'password_reset_claim_failed',
          deliveryId: command.deliveryId,
          requestId: command.requestId,
          tenantId: target.tenantId,
        }),
      );
      throw new Error('AUTH.PASSWORD_RESET_LEASE_ACTIVE');
    }

    const attemptsMade = job.attemptsMade ?? 0;
    const maxAttempts = job.opts?.attempts ?? 1;
    const isLastAttempt = attemptsMade + 1 >= maxAttempts;

    try {
      const outcome = await this.deliveryService.deliver(
        commandWithTarget,
        token,
        expiresAt,
      );

      if (outcome === 'sent') {
        await this.repository.markSent(
          target,
          command.deliveryId,
          leaseId,
          this.clock.now(),
        );
      } else if (outcome === 'suppressed') {
        await this.repository.markSuppressed(
          target,
          command.deliveryId,
          leaseId,
          PASSWORD_RESET_DELIVERY_SUPPRESSED,
        );
      }

      const durationMs = Number((process.hrtime.bigint() - start) / 1_000_000n);
      this.logger.log(
        JSON.stringify({
          event: 'password_reset_job_completed',
          deliveryId: command.deliveryId,
          requestId: command.requestId,
          tenantId: target.tenantId,
          outcome,
          durationMs,
        }),
      );
    } catch (error: unknown) {
      const durationMs = Number((process.hrtime.bigint() - start) / 1_000_000n);

      const isAppError =
        typeof error === 'object' && error !== null && 'code' in error;
      const isRetryable =
        isAppError && 'retryable' in error
          ? Boolean((error as { retryable?: boolean }).retryable)
          : false;
      const errorCode = isAppError
        ? String((error as { code?: string }).code)
        : 'INTERNAL.UNEXPECTED_ERROR';

      const isFinal = !isRetryable || isLastAttempt;

      this.logger.error(
        JSON.stringify({
          event: 'password_reset_job_failed',
          deliveryId: command.deliveryId,
          requestId: command.requestId,
          tenantId: target.tenantId,
          code: errorCode,
          retryable: isRetryable && !isLastAttempt,
          durationMs,
        }),
      );

      try {
        await this.repository.recordFailure(
          target,
          command.deliveryId,
          leaseId,
          errorCode,
          isFinal,
        );
      } catch (repoErr) {
        this.logger.error(
          `Failed to record failure in repository for deliveryId=${command.deliveryId}: ${repoErr}`,
        );
      }

      if (isFinal) {
        throw new UnrecoverableError(errorCode);
      }

      throw new Error(errorCode);
    }
  }

  private validateCommand(command: ResetCommand): void {
    if (!command || typeof command !== 'object') {
      throw new UnrecoverableError('AUTH.PASSWORD_RESET_JOB_INVALID');
    }

    if (command.version !== 1) {
      throw new UnrecoverableError('AUTH.PASSWORD_RESET_JOB_INVALID');
    }

    if (!command.deliveryId || !UUID_REGEX.test(command.deliveryId)) {
      throw new UnrecoverableError('AUTH.PASSWORD_RESET_JOB_INVALID');
    }

    if (
      typeof command.requestId !== 'string' ||
      command.requestId.length < 1 ||
      command.requestId.length > 128 ||
      /[\r\n]/.test(command.requestId)
    ) {
      throw new UnrecoverableError('AUTH.PASSWORD_RESET_JOB_INVALID');
    }

    const requestedAtMs = Date.parse(command.requestedAt);
    if (Number.isNaN(requestedAtMs)) {
      throw new UnrecoverableError('AUTH.PASSWORD_RESET_JOB_INVALID');
    }

    const nowMs = this.clock.now().getTime();
    if (requestedAtMs > nowMs + 60_000) {
      throw new UnrecoverableError('AUTH.PASSWORD_RESET_JOB_INVALID');
    }

    if (!command.selectorDigest || !HEX64_REGEX.test(command.selectorDigest)) {
      throw new UnrecoverableError('AUTH.PASSWORD_RESET_JOB_INVALID');
    }

    if (command.target !== null) {
      if (
        typeof command.target !== 'object' ||
        typeof command.target.userId !== 'string' ||
        !command.target.userId ||
        typeof command.target.tenantId !== 'string' ||
        !command.target.tenantId
      ) {
        throw new UnrecoverableError('AUTH.PASSWORD_RESET_JOB_INVALID');
      }
    }
  }
}
