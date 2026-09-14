import { Injectable, Logger } from '@nestjs/common';

import {
  TenantNotificationPort,
  type TenantStatusNotificationParams,
} from '../ports/tenant-notification.port';
import { SmtpEmailTransport } from './smtp-email-transport';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function maskEmail(email: string): string {
  const atIndex = email.indexOf('@');
  if (atIndex <= 1) return '***';
  const namePart = email.slice(0, atIndex);
  const domainPart = email.slice(atIndex);
  if (namePart.length <= 2) {
    return `${namePart[0]}***${domainPart}`;
  }
  return `${namePart[0]}***${namePart[namePart.length - 1]}${domainPart}`;
}

@Injectable()
export class SmtpTenantNotificationAdapter extends TenantNotificationPort {
  private readonly logger = new Logger(SmtpTenantNotificationAdapter.name);

  constructor(private readonly emailTransport: SmtpEmailTransport) {
    super();
  }

  async notifyStatusChanged(
    params: TenantStatusNotificationParams,
  ): Promise<void> {
    const { toEmail, tenantName, tenantId, status, reason } = params;
    const safeTenantName = escapeHtml(tenantName);
    const safeReason = escapeHtml(reason);
    const masked = maskEmail(toEmail);

    const isSuspended = status === 'SUSPENDED';
    const subject = isSuspended
      ? `[SmartChain] Workspace "${safeTenantName}" has been suspended`
      : `[SmartChain] Workspace "${safeTenantName}" has been restored`;

    const htmlContent = isSuspended
      ? `<div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333;">
          <h2 style="color: #dc2626;">Workspace Suspension Notice</h2>
          <p>Dear Administrator of <strong>${safeTenantName}</strong>,</p>
          <p>Your workspace has been <strong>SUSPENDED</strong> by the platform administration.</p>
          <div style="background-color: #fef2f2; border-left: 4px solid #ef4444; padding: 12px 16px; margin: 16px 0;">
            <strong>Reason for suspension:</strong><br/>
            ${safeReason}
          </div>
          <p>All active sessions have been revoked and API access has been temporarily blocked.</p>
          <p>If you believe this is in error, please contact SmartChain support immediately.</p>
        </div>`
      : `<div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333;">
          <h2 style="color: #16a34a;">Workspace Restored</h2>
          <p>Dear Administrator of <strong>${safeTenantName}</strong>,</p>
          <p>Your workspace has been successfully <strong>RESTORED</strong> to active status.</p>
          <div style="background-color: #f0fdf4; border-left: 4px solid #22c55e; padding: 12px 16px; margin: 16px 0;">
            <strong>Reason for restoration:</strong><br/>
            ${safeReason}
          </div>
          <p>You may now log in and resume normal operations.</p>
        </div>`;

    try {
      await this.emailTransport.sendMail({
        to: toEmail,
        subject,
        html: htmlContent,
      });
      this.logger.log(
        `Status notification email sent to ${masked} for workspace ${tenantId} (${status})`,
      );
    } catch (err) {
      // Mask email and do not leak raw upstream error
      const safeErrorMsg =
        err instanceof Error ? err.message : 'Unknown mail delivery failure';
      this.logger.warn(
        `Failed to send status notification email to ${masked}: ${safeErrorMsg}`,
      );
    }
  }
}
