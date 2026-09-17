import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { UnrecoverableError } from 'bullmq';
import type { Job } from 'bullmq';

import { ApplicationError } from '@smartchain/shared';

import { AuthClock } from '../adapters/auth-clock';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import {
  PASSWORD_RESET_JOB,
  type ResetCommand,
} from '../domain/password-reset.types';
import { PasswordResetMailer } from '../ports/password-reset-mailer.port';
import { PasswordResetRepository } from '../repositories/password-reset.repository';
import { PasswordResetProcessor } from './password-reset.processor';

describe('PasswordResetProcessor', () => {
  const testSecret =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const fixedNow = new Date('2026-09-09T10:00:00.000Z');

  let repository: jest.Mocked<PasswordResetRepository>;
  let mailer: jest.Mocked<PasswordResetMailer>;
  let crypto: PasswordResetCrypto;
  let processor: PasswordResetProcessor;

  const tenantId = randomUUID();
  const userId = randomUUID();

  function commandOf(overrides: Partial<ResetCommand> = {}): ResetCommand {
    return {
      version: 1,
      deliveryId: randomUUID(),
      requestId: 'req-1',
      requestedAt: fixedNow.toISOString(),
      selectorDigest: crypto.emailDigest('user@example.com'),
      target: { userId, tenantId },
      ...overrides,
    };
  }

  function jobOf(command: ResetCommand): Job<ResetCommand> {
    return {
      name: PASSWORD_RESET_JOB,
      data: command,
    } as unknown as Job<ResetCommand>;
  }

  beforeEach(() => {
    repository = {
      findTarget: jest.fn(),
      createResetToken: jest.fn(),
      consumeResetToken: jest.fn(),
      verifyResetToken: jest.fn(),
    };
    mailer = { send: jest.fn().mockResolvedValue(undefined) };
    crypto = new PasswordResetCrypto({
      secret: testSecret,
      webOrigin: 'http://localhost:2324',
    });
    const clock = {
      now: jest.fn().mockReturnValue(fixedNow),
    } as unknown as AuthClock;

    processor = new PasswordResetProcessor(repository, crypto, mailer, clock);
  });

  it('creates a hashed token and sends a link containing the token when the account is eligible', async () => {
    repository.createResetToken.mockResolvedValue({
      outcome: 'created',
      email: 'user@example.com',
    });
    const command = commandOf();

    await processor.process(jobOf(command));

    const tokenHash = repository.createResetToken.mock.calls[0]?.[0].tokenHash;
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({
        deliveryId: command.deliveryId,
        toEmail: 'user@example.com',
        resetUrl: expect.stringContaining(`token=${command.deliveryId}.`),
      }),
    );
  });

  it('accepts a platform-owned target (tenantId null) as a valid job shape', async () => {
    const platformUserId = randomUUID();
    repository.createResetToken.mockResolvedValue({
      outcome: 'created',
      email: 'admin@example.com',
    });

    await processor.process(
      jobOf(commandOf({ target: { userId: platformUserId, tenantId: null } })),
    );

    expect(repository.createResetToken).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: { userId: platformUserId, tenantId: null },
      }),
    );
  });

  it('does nothing when no eligible account was found at request time', async () => {
    await processor.process(jobOf(commandOf({ target: null })));

    expect(repository.createResetToken).not.toHaveBeenCalled();
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('does not send when the token would already be expired', async () => {
    const stale = new Date(fixedNow.getTime() - 3_600_000).toISOString();

    await processor.process(jobOf(commandOf({ requestedAt: stale })));

    expect(repository.createResetToken).not.toHaveBeenCalled();
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('does not send when the repository suppresses the delivery', async () => {
    repository.createResetToken.mockResolvedValue({ outcome: 'suppressed' });

    await processor.process(jobOf(commandOf()));

    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('drops a job with an invalid shape as unrecoverable', async () => {
    const job = {
      name: PASSWORD_RESET_JOB,
      data: { version: 2 },
    } as unknown as Job<ResetCommand>;

    await expect(processor.process(job)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });

  it('rethrows a retryable mailer failure so BullMQ retries', async () => {
    repository.createResetToken.mockResolvedValue({
      outcome: 'created',
      email: 'user@example.com',
    });
    mailer.send.mockRejectedValue(
      new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'EMAIL.TIMEOUT',
        message: 'timeout',
        retryable: true,
      }),
    );

    const error = await processor.process(jobOf(commandOf())).catch((e) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(UnrecoverableError);
    expect((error as Error).message).toBe('EMAIL.TIMEOUT');
  });

  it('marks a non-retryable failure as unrecoverable', async () => {
    repository.createResetToken.mockResolvedValue({
      outcome: 'created',
      email: 'user@example.com',
    });
    mailer.send.mockRejectedValue(
      new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'EMAIL.SEND_FAILED',
        message: 'perm',
        retryable: false,
      }),
    );

    await expect(processor.process(jobOf(commandOf()))).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });
});
