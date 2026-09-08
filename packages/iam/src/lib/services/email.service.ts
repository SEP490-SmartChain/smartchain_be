import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as handlebars from 'handlebars';
import * as nodemailer from 'nodemailer';
import * as path from 'path';

import { ApplicationError } from '@smartchain/shared';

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
  private readonly transporter: nodemailer.Transporter;
  private readonly compiledTemplates = new Map<
    string,
    handlebars.TemplateDelegate
  >();

  constructor(private readonly configService: ConfigService) {
    const rawHost = this.configService.get<string>('SMTP_HOST', '127.0.0.1');
    const port =
      Number(this.configService.get<number>('SMTP_PORT', 1025)) || 1025;
    const host = rawHost === 'localhost' ? '127.0.0.1' : rawHost;

    this.logger.log(
      `[EmailService] Initializing transporter with host=${host}, port=${port}`,
    );

    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure: false,
      ignoreTLS: true,
      family: 4,
    } as nodemailer.TransportOptions);
  }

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
          this.logger.log(
            `[EmailService] Compiled and cached template '${templateName}' from: ${templatePath}`,
          );
          return compiled;
        }
      } catch (err) {
        this.logger.warn(`Failed to read template at ${templatePath}: ${err}`);
      }
    }

    if (templateName === 'verify-otp') {
      const compiled = handlebars.compile(DEFAULT_OTP_TEMPLATE);
      this.compiledTemplates.set(templateName, compiled);
      this.logger.log(
        `[EmailService] Compiled and cached default fallback template for '${templateName}'`,
      );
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

  async sendOtpEmail(options: SendOtpEmailOptions): Promise<void> {
    const { toEmail, otp, fullName = 'User', expiresInMinutes = 10 } = options;

    try {
      const from = this.configService.get<string>(
        'SMTP_FROM',
        'no-reply@smartchain.local',
      );

      const htmlContent = this.renderTemplate('verify-otp', {
        fullName,
        otp,
        expiresInMinutes,
      });

      await this.transporter.sendMail({
        from,
        to: toEmail,
        subject: `[SmartChain] Your Verification Code: ${otp}`,
        html: htmlContent,
      });

      this.logger.log(
        `[EmailService] Sent OTP verification email to ${toEmail}`,
      );
    } catch (error) {
      this.logger.error(
        `[EmailService] Failed to send email to ${toEmail}: ${error}`,
      );
      throw new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'EMAIL.SEND_FAILED',
        message: `Failed to send email verification to ${toEmail}`,
        messageKey: 'auth.emailSendFailed',
        cause: error,
        retryable: true,
      });
    }
  }
}
