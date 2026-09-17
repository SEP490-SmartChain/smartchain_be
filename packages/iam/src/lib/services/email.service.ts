import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as handlebars from 'handlebars';
import * as path from 'path';

import { SmtpEmailTransport } from '../adapters/smtp-email-transport';
import {
  STAFF_INVITATION_SUBJECT,
  staffInvitationTemplate,
} from '../templates/staff-invitation.template';

export interface SendInvitationEmailOptions {
  toEmail: string;
  fullName: string;
  inviteUrl: string;
  expiresAtUtc: string;
}

export interface SendOtpEmailOptions {
  toEmail: string;
  otp: string;
  fullName?: string;
  expiresInMinutes?: number;
}

const DEFAULT_OTP_TEMPLATE = `
<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><title>Verify Email</title></head>
<body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <h2 style="color: #2563eb;">SmartChain Email Verification</h2>
  <p>Hello {{fullName}},</p>
  <p>Your 6-digit verification code is:</p>
  <div style="font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #1e40af; background-color: #eff6ff; padding: 16px; text-align: center; border-radius: 8px; margin: 20px 0;">
    {{otp}}
  </div>
  <p>This code will expire in {{expiresInMinutes}} minutes.</p>
  <p>If you did not request this verification, please ignore this email.</p>
</body>
</html>
`.trim();

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly compiledTemplates = new Map<
    string,
    handlebars.TemplateDelegate
  >();

  constructor(private readonly transport: SmtpEmailTransport) {}

  private getCompiledTemplate(
    templateName: string,
  ): handlebars.TemplateDelegate {
    const cached = this.compiledTemplates.get(templateName);
    if (cached) {
      return cached;
    }

    const candidatePaths = [
      path.resolve(
        process.cwd(),
        'packages/iam/src/lib/templates',
        `${templateName}.hbs`,
      ),
      path.resolve(__dirname, '../templates', `${templateName}.hbs`),
      path.resolve(__dirname, 'templates', `${templateName}.hbs`),
    ];

    for (const templatePath of candidatePaths) {
      try {
        if (fs.existsSync(templatePath)) {
          const source = fs.readFileSync(templatePath, 'utf8');
          const compiled = handlebars.compile(source);
          this.compiledTemplates.set(templateName, compiled);
          return compiled;
        }
      } catch (err) {
        this.logger.warn(`Failed to read template at ${templatePath}: ${err}`);
      }
    }

    if (templateName === 'verify-otp') {
      const compiled = handlebars.compile(DEFAULT_OTP_TEMPLATE);
      this.compiledTemplates.set(templateName, compiled);
      return compiled;
    }

    throw new Error(
      `[EmailService] Email template '${templateName}.hbs' not found.`,
    );
  }

  private renderTemplate(
    templateName: string,
    data: Record<string, unknown>,
  ): string {
    const compiled = this.getCompiledTemplate(templateName);
    return compiled(data);
  }

  async sendInvitationEmail(
    options: SendInvitationEmailOptions,
  ): Promise<void> {
    const { toEmail, fullName, inviteUrl, expiresAtUtc } = options;

    const htmlContent = staffInvitationTemplate({
      fullName,
      inviteUrl,
      expiresAtUtc,
    });

    await this.transport.sendMail({
      to: toEmail,
      subject: STAFF_INVITATION_SUBJECT,
      html: htmlContent,
    });

    this.logger.log(`[EmailService] Sent invitation email to ${toEmail}`);
  }

  async sendOtpEmail(options: SendOtpEmailOptions): Promise<void> {
    const { toEmail, otp, fullName = 'User', expiresInMinutes = 10 } = options;

    const htmlContent = this.renderTemplate('verify-otp', {
      fullName,
      otp,
      expiresInMinutes,
    });

    await this.transport.sendMail({
      to: toEmail,
      subject: `[SmartChain] Your Verification Code: ${otp}`,
      html: htmlContent,
    });

    this.logger.log(`[EmailService] Sent OTP verification email`);
  }
}
