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

  private renderTemplate(
    templateName: string,
    data: Record<string, unknown>,
  ): string {
    const candidatePaths = [
      path.resolve(
        process.cwd(),
        'packages/iam/src/lib/templates',
        `${templateName}.hbs`,
      ),
      path.resolve(__dirname, 'templates', `${templateName}.hbs`),
      path.resolve(__dirname, '../templates', `${templateName}.hbs`),
      path.resolve(
        __dirname,
        '../../packages/iam/src/lib/templates',
        `${templateName}.hbs`,
      ),
      path.resolve(
        __dirname,
        '../../../packages/iam/src/lib/templates',
        `${templateName}.hbs`,
      ),
      path.resolve(
        process.cwd(),
        'dist/packages/iam/src/lib/templates',
        `${templateName}.hbs`,
      ),
      path.resolve(
        process.cwd(),
        'dist/apps/api/templates',
        `${templateName}.hbs`,
      ),
    ];

    for (const templatePath of candidatePaths) {
      try {
        if (fs.existsSync(templatePath)) {
          const source = fs.readFileSync(templatePath, 'utf8');
          const compiledTemplate = handlebars.compile(source);
          this.logger.log(
            `[EmailService] Loaded template '${templateName}' from: ${templatePath}`,
          );
          return compiledTemplate(data);
        }
      } catch (err) {
        this.logger.warn(`Failed to read template at ${templatePath}: ${err}`);
      }
    }

    throw new Error(
      `[EmailService] Email template '${templateName}.hbs' not found in templates directory. Searched: ${candidatePaths.join(', ')}`,
    );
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
      const errorMsg = error instanceof Error ? error.message : String(error);
      const isDev = ['development', 'test'].includes(
        this.configService.get<string>('NODE_ENV', 'development'),
      );

      this.logger.warn(
        `[EmailService] Could not send email via SMTP (${errorMsg}). Verification OTP code for ${toEmail} is: [ ${otp} ]`,
      );

      if (!isDev) {
        throw new ApplicationError({
          category: 'DEPENDENCY_UNAVAILABLE',
          code: 'EMAIL.SERVICE_UNAVAILABLE',
          message: `Failed to send verification email via SMTP: ${errorMsg}`,
          messageKey: 'common.dependencyUnavailable',
        });
      }
    }
  }
}
