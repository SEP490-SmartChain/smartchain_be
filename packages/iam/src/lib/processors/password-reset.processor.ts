import { randomUUID } from 'node:crypto';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { DelayedError, type Job, UnrecoverableError } from 'bullmq';

import { ApplicationError } from '@smartchain/shared';

import { AuthClock } from '../adapters/auth-clock';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import { PASSWORD_RESET_DELIVERY_SUPPRESSED } from '../domain/password-reset.errors';
import {
  PASSWORD_RESET_JOB,
  PASSWORD_RESET_QUEUE,
  PASSWORD_RESET_TTL_SECONDS,
  type ResetCommand,
} from '../domain/password-reset.types';
import { PasswordResetRepository } from '../repositories/password-reset.repository';
import {
  DeliverResult,
  PasswordResetDeliveryService,
} from '../services/password-reset-delivery.service';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64_REGEX = /^[0-9a-f]{64}$/i;

const SAFE_ERROR_CODES = new Set([
  'AUTH.PASSWORD_RESET_RATE_LIMITED',
  'AUTH.PASSWORD_RESET_UNAVAILABLE',
  'AUTH.PASSWORD_RESET_JOB_INVALID',
  'AUTH.PASSWORD_RESET_DELIVERY_FAILED',
  'AUTH.PASSWORD_RESET_STATE_CONFLICT',
  'AUTH.PASSWORD_RESET_JOB_LOCK_MISSING',
  'EMAIL.SEND_FAILED',
  'EMAIL.TIMEOUT',
  'INTERNAL.UNEXPECTED_ERROR',
]);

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

  async process(job: Job<ResetCommand>, token?: string): Promise<void> {
    const start = process.hrtime.bigint();
    let command: ResetCommand;

    try {
      command = this.validateCommand(job.name, job.data);
    } catch {
      const safeCode = 'AUTH.PASSWORD_RESET_JOB_INVALID';
      this.logger.error(
        JSON.stringify({
          event: 'password_reset_job_failed',
          deliveryId: null,
          requestId: null,
          tenantId: null,
          phase: 'validation',
          code: safeCode,
          retryable: false,
        }),
      );
      throw new UnrecoverableError(safeCode);
    }

    try {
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
      const expiresAt = new Date(
        requestedAtMs + PASSWORD_RESET_TTL_SECONDS * 1000,
      );

      const issuedToken = this.crypto.issue(commandWithTarget);
      const tokenHash = this.crypto.hash(issuedToken);

      const prepared = await this.repository.prepare({
        command: commandWithTarget,
        tokenHash,
        expiresAt,
        now: this.clock.now(),
      });

      if (prepared.outcome !== 'ready') {
        if (prepared.outcome === 'failed') {
          this.logger.error(
            JSON.stringify({
              event: 'password_reset_job_failed',
              deliveryId: command.deliveryId,
              requestId: command.requestId,
              tenantId: target.tenantId,
              phase: 'prepare',
              code: 'AUTH.PASSWORD_RESET_DELIVERY_FAILED',
              retryable: false,
            }),
          );
          throw new UnrecoverableError('AUTH.PASSWORD_RESET_DELIVERY_FAILED');
        }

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
      const claimResult = await this.repository.claim(
        target,
        command.deliveryId,
        leaseId,
      );

      if (claimResult.status === 'busy') {
        if (!token) {
          throw new Error('AUTH.PASSWORD_RESET_JOB_LOCK_MISSING');
        }
        await job.moveToDelayed(
          Date.now() + claimResult.retryAfterMs + 1000,
          token,
        );
        throw new DelayedError();
      }

      if (claimResult.status === 'terminal') {
        if (claimResult.deliveryStatus === 'FAILED') {
          this.logger.error(
            JSON.stringify({
              event: 'password_reset_job_failed',
              deliveryId: command.deliveryId,
              requestId: command.requestId,
              tenantId: target.tenantId,
              phase: 'claim',
              code: 'AUTH.PASSWORD_RESET_DELIVERY_FAILED',
              retryable: false,
            }),
          );
          throw new UnrecoverableError('AUTH.PASSWORD_RESET_DELIVERY_FAILED');
        }
        this.logger.log(
          JSON.stringify({
            event: 'password_reset_job_completed',
            deliveryId: command.deliveryId,
            requestId: command.requestId,
            tenantId: target.tenantId,
            outcome: claimResult.deliveryStatus.toLowerCase(),
          }),
        );
        return;
      }

      if (claimResult.status === 'conflict') {
        throw new UnrecoverableError('AUTH.PASSWORD_RESET_STATE_CONFLICT');
      }

      // Claim successful. Separate pre-send/SMTP from DB finalize.
      let deliverResult: DeliverResult;
      try {
        deliverResult = await this.deliveryService.deliver(
          commandWithTarget,
          issuedToken,
          prepared.expiresAt,
          leaseId,
        );
      } catch (deliverError: unknown) {
        const isSmtpPhase =
          Boolean(
            typeof deliverError === 'object' &&
              deliverError !== null &&
              (deliverError as { __phase?: string }).__phase === 'smtp',
          ) ||
          Boolean(
            typeof deliverError === 'object' &&
              deliverError !== null &&
              'code' in deliverError &&
              typeof (deliverError as { code?: string }).code === 'string' &&
              ((deliverError as { code: string }).code.startsWith('EMAIL.') ||
                (deliverError as { code: string }).code ===
                  'AUTH.PASSWORD_RESET_DELIVERY_FAILED'),
          );

        if (!isSmtpPhase) {
          // Pre-send error (state conflict, lease expired, or transient DB error)
          const durationMs = Number(
            (process.hrtime.bigint() - start) / 1_000_000n,
          );
          const isAppErr = deliverError instanceof ApplicationError;
          const errorCode = isAppErr
            ? deliverError.code
            : 'AUTH.PASSWORD_RESET_STATE_CONFLICT';
          const isRetryable = isAppErr ? deliverError.retryable : false;

          this.logger.error(
            JSON.stringify({
              event: 'password_reset_job_failed',
              deliveryId: command.deliveryId,
              requestId: command.requestId,
              tenantId: target.tenantId,
              phase: 'pre-send',
              code: errorCode,
              retryable: isRetryable,
              durationMs,
            }),
          );

          if (isRetryable) {
            throw new Error(errorCode);
          }
          throw new UnrecoverableError(errorCode);
        }

        // SMTP phase error
        const durationMs = Number(
          (process.hrtime.bigint() - start) / 1_000_000n,
        );

        const isAppError = deliverError instanceof ApplicationError;
        const isRetryable = isAppError
          ? deliverError.retryable
          : Boolean(
              typeof deliverError === 'object' &&
                deliverError !== null &&
                (deliverError as { retryable?: boolean }).retryable,
            );
        const rawCode = isAppError
          ? deliverError.code
          : typeof deliverError === 'object' &&
              deliverError !== null &&
              'code' in deliverError
            ? String((deliverError as { code?: string }).code)
            : 'EMAIL.SEND_FAILED';
        const errorCode = SAFE_ERROR_CODES.has(rawCode)
          ? rawCode
          : 'EMAIL.SEND_FAILED';

        const attemptsMade = job.attemptsMade ?? 0;
        const maxAttempts = job.opts?.attempts ?? 1;
        const isLastAttempt = attemptsMade + 1 >= maxAttempts;
        const isFinal = !isRetryable || isLastAttempt;

        this.logger.error(
          JSON.stringify({
            event: 'password_reset_job_failed',
            deliveryId: command.deliveryId,
            requestId: command.requestId,
            tenantId: target.tenantId,
            phase: 'smtp',
            code: errorCode,
            retryable: isRetryable && !isLastAttempt,
            durationMs,
          }),
        );

        try {
          const recorded = await this.repository.recordFailure(
            target,
            command.deliveryId,
            leaseId,
            errorCode,
            isFinal,
          );
          if (!recorded) {
            const state = await this.repository.getDeliveryState(
              target,
              command.deliveryId,
            );
            this.logger.warn(
              JSON.stringify({
                event: 'password_reset_record_failure_conflict',
                deliveryId: command.deliveryId,
                requestId: command.requestId,
                tenantId: target.tenantId,
                phase: 'record_failure',
                currentStatus: state?.status ?? null,
              }),
            );
            throw new UnrecoverableError('AUTH.PASSWORD_RESET_STATE_CONFLICT');
          }
        } catch (repoErr) {
          if (repoErr instanceof UnrecoverableError) {
            throw repoErr;
          }
          this.logger.error(
            JSON.stringify({
              event: 'password_reset_repo_error',
              deliveryId: command.deliveryId,
              requestId: command.requestId,
              tenantId: target.tenantId,
              phase: 'record_failure',
              code: 'AUTH.PASSWORD_RESET_DELIVERY_FAILED',
            }),
          );
        }

        if (isFinal) {
          throw new UnrecoverableError(errorCode);
        }
        throw new Error(errorCode);
      }

      if (deliverResult.outcome === 'busy') {
        if (!token) {
          throw new Error('AUTH.PASSWORD_RESET_JOB_LOCK_MISSING');
        }
        await job.moveToDelayed(
          Date.now() + deliverResult.retryAfterMs + 1000,
          token,
        );
        throw new DelayedError();
      }

      if (deliverResult.outcome === 'suppressed') {
        let suppressed = false;
        try {
          suppressed = await this.repository.markSuppressed(
            target,
            command.deliveryId,
            leaseId,
            PASSWORD_RESET_DELIVERY_SUPPRESSED,
          );
        } catch {
          // ignore to readback state below
        }

        if (!suppressed) {
          const state = await this.repository.getDeliveryState(
            target,
            command.deliveryId,
          );
          if (state?.status !== 'SUPPRESSED' && state?.status !== 'SENT') {
            this.logger.error(
              JSON.stringify({
                event: 'password_reset_state_conflict',
                deliveryId: command.deliveryId,
                requestId: command.requestId,
                tenantId: target.tenantId,
                phase: 'finalize',
                code: 'AUTH.PASSWORD_RESET_STATE_CONFLICT',
              }),
            );
            throw new UnrecoverableError('AUTH.PASSWORD_RESET_STATE_CONFLICT');
          }
        }

        const durationMs = Number(
          (process.hrtime.bigint() - start) / 1_000_000n,
        );
        this.logger.log(
          JSON.stringify({
            event: 'password_reset_job_completed',
            deliveryId: command.deliveryId,
            requestId: command.requestId,
            tenantId: target.tenantId,
            outcome: 'suppressed',
            durationMs,
          }),
        );
        return;
      }

      // deliverResult.outcome === 'sent': SMTP accepted
      let sentSuccess = false;
      try {
        sentSuccess = await this.repository.markSent(
          target,
          command.deliveryId,
          leaseId,
        );
      } catch {
        this.logger.error(
          JSON.stringify({
            event: 'password_reset_finalize_error',
            deliveryId: command.deliveryId,
            requestId: command.requestId,
            tenantId: target.tenantId,
            phase: 'finalize',
            smtpAccepted: true,
            code: 'AUTH.PASSWORD_RESET_STATE_CONFLICT',
          }),
        );
        throw new UnrecoverableError('AUTH.PASSWORD_RESET_STATE_CONFLICT');
      }

      if (!sentSuccess) {
        let state: { status: string; leaseId: string | null } | null = null;
        try {
          state = await this.repository.getDeliveryState(
            target,
            command.deliveryId,
          );
        } catch {
          // ignore
        }

        if (state?.status !== 'SENT') {
          this.logger.error(
            JSON.stringify({
              event: 'password_reset_state_conflict',
              deliveryId: command.deliveryId,
              requestId: command.requestId,
              tenantId: target.tenantId,
              phase: 'finalize',
              smtpAccepted: true,
              code: 'AUTH.PASSWORD_RESET_STATE_CONFLICT',
            }),
          );
          throw new UnrecoverableError('AUTH.PASSWORD_RESET_STATE_CONFLICT');
        }
      }

      const durationMs = Number((process.hrtime.bigint() - start) / 1_000_000n);
      this.logger.log(
        JSON.stringify({
          event: 'password_reset_job_completed',
          deliveryId: command.deliveryId,
          requestId: command.requestId,
          tenantId: target.tenantId,
          outcome: 'sent',
          durationMs,
        }),
      );
    } catch (err: unknown) {
      if (
        err instanceof DelayedError ||
        (err as Error)?.name === 'DelayedError'
      ) {
        throw err;
      }
      if (err instanceof UnrecoverableError) {
        if (SAFE_ERROR_CODES.has(err.message)) {
          throw err;
        }
        throw new UnrecoverableError('INTERNAL.UNEXPECTED_ERROR');
      }
      if (err instanceof ApplicationError) {
        if (!SAFE_ERROR_CODES.has(err.code)) {
          throw new UnrecoverableError('INTERNAL.UNEXPECTED_ERROR');
        }
        if (
          err.category === 'CONFLICT' ||
          err.category === 'VALIDATION' ||
          !err.retryable
        ) {
          throw new UnrecoverableError(err.code);
        }
        throw new Error(err.code);
      }
      if (err instanceof Error && SAFE_ERROR_CODES.has(err.message)) {
        throw new Error(err.message);
      }
      throw new UnrecoverableError('INTERNAL.UNEXPECTED_ERROR');
    }
  }

  private validateCommand(jobName: string, data: unknown): ResetCommand {
    if (jobName !== PASSWORD_RESET_JOB) {
      throw new UnrecoverableError('AUTH.PASSWORD_RESET_JOB_INVALID');
    }

    if (!data || typeof data !== 'object') {
      throw new UnrecoverableError('AUTH.PASSWORD_RESET_JOB_INVALID');
    }

    const command = data as Record<string, unknown>;

    if (command.version !== 1) {
      throw new UnrecoverableError('AUTH.PASSWORD_RESET_JOB_INVALID');
    }

    if (
      typeof command.deliveryId !== 'string' ||
      !UUID_REGEX.test(command.deliveryId)
    ) {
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

    if (typeof command.requestedAt !== 'string') {
      throw new UnrecoverableError('AUTH.PASSWORD_RESET_JOB_INVALID');
    }

    const requestedAtMs = Date.parse(command.requestedAt);
    if (Number.isNaN(requestedAtMs) || !Number.isFinite(requestedAtMs)) {
      throw new UnrecoverableError('AUTH.PASSWORD_RESET_JOB_INVALID');
    }

    const nowMs = this.clock.now().getTime();
    if (requestedAtMs > nowMs + 60_000) {
      throw new UnrecoverableError('AUTH.PASSWORD_RESET_JOB_INVALID');
    }

    if (
      typeof command.selectorDigest !== 'string' ||
      !HEX64_REGEX.test(command.selectorDigest)
    ) {
      throw new UnrecoverableError('AUTH.PASSWORD_RESET_JOB_INVALID');
    }

    if (command.target !== null) {
      if (
        typeof command.target !== 'object' ||
        command.target === null ||
        typeof (command.target as Record<string, unknown>).userId !==
          'string' ||
        !UUID_REGEX.test(
          (command.target as Record<string, unknown>).userId as string,
        ) ||
        typeof (command.target as Record<string, unknown>).tenantId !==
          'string' ||
        !UUID_REGEX.test(
          (command.target as Record<string, unknown>).tenantId as string,
        )
      ) {
        throw new UnrecoverableError('AUTH.PASSWORD_RESET_JOB_INVALID');
      }
    }

    return command as unknown as ResetCommand;
  }
}
