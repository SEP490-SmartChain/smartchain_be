import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { type Job, UnrecoverableError } from 'bullmq';

import { ApplicationError } from '@smartchain/shared';

import { AuthClock } from '../adapters/auth-clock';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import {
  PASSWORD_RESET_JOB,
  PASSWORD_RESET_QUEUE,
  PASSWORD_RESET_TTL_SECONDS,
  type ResetCommand,
  type ResetOwner,
} from '../domain/password-reset.types';
import { PasswordResetMailer } from '../ports/password-reset-mailer.port';
import { PasswordResetRepository } from '../repositories/password-reset.repository';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64_REGEX = /^[0-9a-f]{64}$/i;
const JOB_INVALID = 'AUTH.PASSWORD_RESET_JOB_INVALID';

const SAFE_ERROR_CODES = new Set([
  'AUTH.PASSWORD_RESET_UNAVAILABLE',
  JOB_INVALID,
  'EMAIL.SEND_FAILED',
  'EMAIL.TIMEOUT',
  'INTERNAL.UNEXPECTED_ERROR',
]);

@Processor(PASSWORD_RESET_QUEUE)
@Injectable()
export class PasswordResetProcessor extends WorkerHost {
  private readonly logger = new Logger(PasswordResetProcessor.name);

  constructor(
    private readonly repository: PasswordResetRepository,
    private readonly crypto: PasswordResetCrypto,
    private readonly mailer: PasswordResetMailer,
    private readonly clock: AuthClock,
  ) {
    super();
  }

  async process(job: Job<ResetCommand>): Promise<void> {
    let command: ResetCommand;
    try {
      command = this.parseCommand(job.name, job.data);
    } catch {
      this.logger.error(
        JSON.stringify({
          event: 'password_reset_job_failed',
          code: JOB_INVALID,
        }),
      );
      throw new UnrecoverableError(JOB_INVALID);
    }

    try {
      // No eligible account was found at request time — nothing to deliver.
      if (command.target === null) {
        this.log('completed', command, { skipped: 'no_target' });
        return;
      }
      const target: ResetOwner = command.target;

      const expiresAt = new Date(
        Date.parse(command.requestedAt) + PASSWORD_RESET_TTL_SECONDS * 1000,
      );
      if (expiresAt.getTime() <= this.clock.now().getTime()) {
        this.log('completed', command, { skipped: 'expired' });
        return;
      }

      const token = this.crypto.issue({ ...command, target });
      const result = await this.repository.createResetToken({
        owner: target,
        deliveryId: command.deliveryId,
        tokenHash: this.crypto.hash(token),
        expiresAt,
        selectorDigest: command.selectorDigest,
      });

      if (result.outcome === 'suppressed') {
        this.log('completed', command, { skipped: 'suppressed' });
        return;
      }

      await this.mailer.send({
        deliveryId: command.deliveryId,
        requestId: command.requestId,
        toEmail: result.email,
        resetUrl: this.crypto.buildLink(token),
        expiresAt,
      });

      this.log('completed', command, { outcome: 'sent' });
    } catch (err: unknown) {
      throw this.toWorkerError(err, command);
    }
  }

  private toWorkerError(err: unknown, command: ResetCommand): Error {
    const code =
      err instanceof ApplicationError && SAFE_ERROR_CODES.has(err.code)
        ? err.code
        : 'INTERNAL.UNEXPECTED_ERROR';
    const retryable = err instanceof ApplicationError && err.retryable;

    this.log('failed', command, { code, retryable });

    // Retryable errors bubble up as a plain Error so BullMQ applies the queue's
    // configured attempts + exponential backoff; everything else is terminal.
    return retryable ? new Error(code) : new UnrecoverableError(code);
  }

  private log(
    event: 'completed' | 'failed',
    command: ResetCommand,
    extra: Record<string, unknown>,
  ): void {
    const line = JSON.stringify({
      event: `password_reset_job_${event}`,
      deliveryId: command.deliveryId,
      requestId: command.requestId,
      tenantId: command.target?.tenantId ?? null,
      ...extra,
    });
    if (event === 'failed') {
      this.logger.error(line);
    } else {
      this.logger.log(line);
    }
  }

  private parseCommand(jobName: string, data: unknown): ResetCommand {
    const isUuid = (value: unknown): value is string =>
      typeof value === 'string' && UUID_REGEX.test(value);

    if (jobName !== PASSWORD_RESET_JOB || !data || typeof data !== 'object') {
      throw new UnrecoverableError(JOB_INVALID);
    }
    const raw = data as Record<string, unknown>;

    const requestedAtMs =
      typeof raw['requestedAt'] === 'string'
        ? Date.parse(raw['requestedAt'])
        : NaN;
    const target = raw['target'] as Record<string, unknown> | null;

    if (
      raw['version'] !== 1 ||
      !isUuid(raw['deliveryId']) ||
      typeof raw['requestId'] !== 'string' ||
      raw['requestId'].length < 1 ||
      raw['requestId'].length > 128 ||
      /[\r\n]/.test(raw['requestId']) ||
      Number.isNaN(requestedAtMs) ||
      requestedAtMs > this.clock.now().getTime() + 60_000 ||
      typeof raw['selectorDigest'] !== 'string' ||
      !HEX64_REGEX.test(raw['selectorDigest']) ||
      (target !== null &&
        (typeof target !== 'object' ||
          !isUuid(target['userId']) ||
          (target['tenantId'] !== null && !isUuid(target['tenantId']))))
    ) {
      throw new UnrecoverableError(JOB_INVALID);
    }

    return raw as unknown as ResetCommand;
  }
}
