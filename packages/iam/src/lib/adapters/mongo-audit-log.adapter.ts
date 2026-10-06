import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditLogSchema } from '@smartchain/db';
import { ApplicationError } from '@smartchain/shared';
import mongoose from 'mongoose';

import { AuditLogEntry, AuditLogPort } from '../ports/audit-log.port';

const MAX_AUDIT_RETRIES = 3;
const INITIAL_RETRY_DELAY_MS = 100;

@Injectable()
export class MongoAuditLogAdapter extends AuditLogPort {
  private readonly logger = new Logger(MongoAuditLogAdapter.name);
  private readonly mongoUrl: string | undefined;

  constructor(configService: ConfigService) {
    super();
    this.mongoUrl = configService.get<string>('MONGO_URL');
  }

  private isMongooseConnected(): boolean {
    return Number(mongoose.connection.readyState) === 1;
  }

  private async ensureConnection(): Promise<boolean> {
    if (this.isMongooseConnected()) {
      return true;
    }
    if (!this.mongoUrl) {
      this.logger.warn(
        'MONGO_URL is not configured; audit log cannot be persisted to MongoDB.',
      );
      return false;
    }
    try {
      await mongoose.connect(this.mongoUrl);
      return this.isMongooseConnected();
    } catch (err) {
      this.logger.error(
        `Failed to connect to MongoDB for audit logging: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  async record(entry: AuditLogEntry): Promise<void> {
    const isConnected = await this.ensureConnection();
    if (!isConnected) {
      this.logger.error({
        event: 'AUDIT_LOG_PERSISTENCE_FAILED',
        reason: 'MONGODB_UNAVAILABLE',
        tenantId: entry.tenantId,
        userId: entry.userId,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        outboxEventId: entry.outboxEventId,
      });
      throw new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'PLATFORM.AUDIT_LOG_UNAVAILABLE',
        message: 'MongoDB is unavailable for persisting audit log.',
        retryable: true,
      });
    }

    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_AUDIT_RETRIES; attempt++) {
      try {
        const AuditModel =
          (mongoose.models['AuditLog'] as
            | mongoose.Model<unknown>
            | undefined) || mongoose.model('AuditLog', AuditLogSchema);

        const auditDoc = new AuditModel({
          owner_scope: entry.ownerScope ?? 'TENANT',
          tenant_id: entry.tenantId,
          user_id: entry.userId,
          action: entry.action,
          entity_type: entry.entityType,
          entity_id: entry.entityId,
          before: entry.before,
          after: entry.after,
          ip: entry.ip,
          outbox_event_id: entry.outboxEventId,
          created_at: new Date(),
        });

        await auditDoc.save();
        return;
      } catch (err: unknown) {
        // Idempotent deduplication: duplicate outbox_event_id means it was already recorded
        const isDuplicateKey =
          (typeof err === 'object' &&
            err !== null &&
            'code' in err &&
            (err as { code: unknown }).code === 11000) ||
          (err instanceof Error &&
            err.name === 'MongoServerError' &&
            (err as unknown as { code?: number }).code === 11000);

        if (isDuplicateKey) {
          this.logger.log({
            event: 'AUDIT_LOG_DUPLICATE_IGNORED',
            tenantId: entry.tenantId,
            outboxEventId: entry.outboxEventId,
            message:
              'Audit log entry with this outboxEventId already exists (idempotent deduplication).',
          });
          return;
        }

        lastError = err;
        this.logger.warn(
          `Failed to persist audit log (attempt ${attempt}/${MAX_AUDIT_RETRIES}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        if (attempt < MAX_AUDIT_RETRIES) {
          const delay = INITIAL_RETRY_DELAY_MS * Math.pow(2, attempt - 1);
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }

    this.logger.error({
      event: 'AUDIT_LOG_EXHAUSTED_RETRIES',
      tenantId: entry.tenantId,
      userId: entry.userId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      outboxEventId: entry.outboxEventId,
      errorName: lastError instanceof Error ? lastError.name : 'UnknownError',
    });
    throw new ApplicationError({
      category: 'DEPENDENCY_UNAVAILABLE',
      code: 'PLATFORM.AUDIT_LOG_EXHAUSTED',
      message: 'Failed to write audit log to MongoDB after retries.',
      retryable: true,
      cause: lastError,
    });
  }
}
