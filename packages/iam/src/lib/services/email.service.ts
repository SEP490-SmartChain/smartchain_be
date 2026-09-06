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

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly transporter: nodemailer.Transporter;

  constructor(private readonly configService: ConfigService) {
    this.transporter = nodemailer.createTransport({
      host: this.configService.get<string>('SMTP_HOST', 'localhost'),
      port: this.configService.get<number>('SMTP_PORT', 1025),
      secure: false,
    });
  }

  private renderTemplate(
    templateName: string,
    data: Record<string, unknown>,
  ): string {
    const candidatePaths = [
      path.join(__dirname, '..', 'templates', `${templateName}.hbs`),
      path.join(__dirname, 'templates', `${templateName}.hbs`),
      path.resolve(
        process.cwd(),
        'packages/iam/src/lib/templates',
        `${templateName}.hbs`,
      ),
      path.resolve(
        process.cwd(),
        'dist/packages/iam/src/lib/templates',
        `${templateName}.hbs`,
      ),
    ];

    for (const templatePath of candidatePaths) {
      try {
        if (fs.existsSync(templatePath)) {
          const source = fs.readFileSync(templatePath, 'utf8');
          const compiledTemplate = handlebars.compile(source);
          return compiledTemplate(data);
        }
      } catch (err) {
        this.logger.warn(`Failed to read template at ${templatePath}: ${err}`);
      }
    }

    return `
      <!DOCTYPE html>
      <html>
      <head><meta charset="utf-8" /></head>
      <body style="font-family: Arial, sans-serif; padding: 20px; background-color: #f9fafb;">
        <div style="max-width: 500px; margin: 0 auto; background: #ffffff; border-radius: 16px; padding: 32px; border: 1px solid #f3f4f6;">
          <div style="text-align: center; font-size: 24px; font-weight: bold; color: #2563eb;">SmartChain</div>
          <h2 style="color: #111827; font-size: 20px;">Email Verification</h2>
          <p style="color: #4b5563;">Hello <strong>${data['fullName'] ?? 'User'}</strong>,</p>
          <p style="color: #4b5563;">Here is your verification OTP code:</p>
          <div style="background: #eff6ff; border: 1px dashed #bfdbfe; border-radius: 12px; padding: 20px; text-align: center; font-size: 36px; font-weight: 800; letter-spacing: 10px; color: #1e40af; margin: 24px 0;">${data['otp']}</div>
          <p style="font-size: 13px; color: #6b7280;">This OTP is valid for ${data['expiresInMinutes'] ?? 10} minutes.</p>
        </div>
      </body>
      </html>
    `;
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
        subject: `[SmartChain] Your Email Verification OTP Code: ${otp}`,
        html: htmlContent,
      });

      this.logger.log(
        `[EmailService] Verification OTP email sent successfully to: ${toEmail}`,
      );
    } catch (error) {
      const isDev = ['development', 'test'].includes(
        this.configService.get<string>('NODE_ENV', 'development'),
      );

      this.logger.warn(
        `[EmailService] Could not send OTP email (${error instanceof Error ? error.message : 'Unknown error'}). Verification OTP code for ${toEmail} is: [ ${otp} ]`,
      );

      if (!isDev) {
        throw new ApplicationError({
          category: 'DEPENDENCY_UNAVAILABLE',
          code: 'EMAIL.SERVICE_UNAVAILABLE',
          message: 'Email service is temporarily unavailable.',
          messageKey: 'common.dependencyUnavailable',
        });
      }
    }
  }
}
