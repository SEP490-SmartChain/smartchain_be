import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../decorators/api-envelope.decorator';
import { SendVerificationDto } from '../dto/send-verification.dto';
import {
  SendVerificationResponseData,
  VerifyEmailResponseData,
} from '../dto/verification-response.dto';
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
  @ApiOperation({
    summary: 'Send email verification OTP code',
    description:
      'Sends a 6-digit verification OTP code to the specified email address if not already registered to a workspace.',
  })
  @ApiOkEnvelope(SendVerificationResponseData, {
    description: 'Verification OTP sent successfully',
  })
  @ApiErrorEnvelope(400, 'Invalid email address or required parameter missing')
  @ApiErrorEnvelope(
    409,
    'This email is already registered to an existing workspace',
  )
  @ApiErrorEnvelope(
    429,
    'Cooldown active. Please wait 60 seconds before requesting another code',
  )
  async sendVerification(@Body() dto: SendVerificationDto) {
    return this.verificationService.sendVerificationOtp(dto.email);
  }

  @PublicRoute()
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify email with 6-digit OTP',
    description:
      'Verifies the 6-digit OTP code sent to user email and authorizes registration for 15 minutes.',
  })
  @ApiOkEnvelope(VerifyEmailResponseData, {
    description: 'Email verified successfully',
  })
  @ApiErrorEnvelope(400, 'Invalid or expired OTP code')
  async verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.verificationService.verifyOtp(dto.email, dto.otp);
  }
}
