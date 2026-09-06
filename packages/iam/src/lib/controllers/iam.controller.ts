import { Controller, Post, Body, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { EmailVerificationService } from '../services/email-verification.service';
import { SendVerificationDto } from '../dto/send-verification.dto';
import { VerifyEmailDto } from '../dto/verify-email.dto';

@ApiTags('Authentication')
@Controller('auth')
export class IamController {
  constructor(private readonly verificationService: EmailVerificationService) {}

  @Post('send-verification')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Gửi mã OTP xác thực tới Email' })
  @ApiResponse({ status: 200, description: 'Gửi OTP thành công' })
  @ApiResponse({
    status: 400,
    description: 'Đang trong thời gian chờ gửi lại (Cooldown 60s)',
  })
  async sendVerification(@Body() dto: SendVerificationDto) {
    return this.verificationService.sendVerificationOtp(dto.email);
  }

  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Xác thực mã OTP 6 số' })
  @ApiResponse({ status: 200, description: 'Xác thực Email thành công' })
  @ApiResponse({
    status: 400,
    description: 'Mã OTP không đúng hoặc đã hết hạn',
  })
  async verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.verificationService.verifyOtp(dto.email, dto.otp);
  }
}
