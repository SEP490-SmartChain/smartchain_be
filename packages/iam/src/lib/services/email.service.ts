import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import * as fs from 'fs';
import * as path from 'path';
import * as handlebars from 'handlebars';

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
    const templatePath = path.join(
      __dirname,
      '..',
      'templates',
      `${templateName}.hbs`,
    );
    const source = fs.readFileSync(templatePath, 'utf8');
    const compiledTemplate = handlebars.compile(source);
    return compiledTemplate(data);
  }

  async sendOtpEmail(options: SendOtpEmailOptions): Promise<void> {
    const {
      toEmail,
      otp,
      fullName = 'Người dùng',
      expiresInMinutes = 10,
    } = options;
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
      subject: `[SmartChain] Mã OTP xác thực Email của bạn: ${otp}`,
      html: htmlContent,
    });

    this.logger.log(
      `[EmailService] Đã gửi OTP Email thành công tới: ${toEmail}`,
    );
  }
}
