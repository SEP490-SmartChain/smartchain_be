import { Injectable, Logger } from '@nestjs/common';

export interface StructuredAuditRecord {
  tenantId: string;
  userId?: string;
  action: string;
  entityType: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
}

@Injectable()
export class StructuredAuditLogger {
  private readonly logger = new Logger('AuditLog');

  record(record: StructuredAuditRecord): void {
    this.logger.log({
      audit: true,
      tenant_id: record.tenantId,
      user_id: record.userId ?? null,
      action: record.action,
      entity_type: record.entityType,
      entity_id: record.entityId,
      before: record.before ?? null,
      after: record.after ?? null,
      created_at: new Date().toISOString(),
    });
  }
}
