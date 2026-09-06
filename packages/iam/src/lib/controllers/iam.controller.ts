import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { SendVerificationDto } from '../dto/send-verification.dto';
import { VerifyEmailDto } from '../dto/verify-email.dto';
import { PublicRoute } from '../guards/auth.guard';
import { EmailVerificationService } from '../services/email-verification.service';

@ApiTags('auth')
@Controller('v1/auth')
export class IamController {
  constructor(private readonly verificationService: EmailVerificationService) {}

  @PublicRoute()
  @Post('send-verification')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send email verification OTP code' })
  @ApiResponse({
    status: 200,
    description: 'Verification OTP sent successfully',
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid input parameters or cooldown active',
  })
  async sendVerification(@Body() dto: SendVerificationDto) {
    return this.verificationService.sendVerificationOtp(dto.email);
  }

  @PublicRoute()
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify email with 6-digit OTP' })
  @ApiResponse({ status: 200, description: 'Email verified successfully' })
  @ApiResponse({
    status: 400,
    description: 'Invalid or expired OTP code',
  })
  async verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.verificationService.verifyOtp(dto.email, dto.otp);
  }
}
