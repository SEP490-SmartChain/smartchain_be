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
        entry,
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
          tenant_id: entry.tenantId,
          user_id: entry.userId,
          action: entry.action,
          entity_type: 'tenant',
          entity_id: entry.tenantId,
          before: entry.before,
          after: entry.after,
          ip: entry.ip,
          created_at: new Date(),
        });

        await auditDoc.save();
        return;
      } catch (err) {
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
      entry,
      error:
        lastError instanceof Error
          ? { message: lastError.message, stack: lastError.stack }
          : String(lastError),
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
