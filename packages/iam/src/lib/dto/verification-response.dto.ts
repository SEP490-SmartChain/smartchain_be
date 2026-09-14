import { ApiProperty } from '@nestjs/swagger';

export class SendVerificationResponseData {
  @ApiProperty({
    example: 'auth.otpSentSuccess',
    description: 'Localization key for successful OTP dispatch',
  })
  messageKey!: string;
}

export class VerifyEmailResponseData {
  @ApiProperty({
    example: 'auth.emailVerifiedSuccess',
    description: 'Localization key for successful email verification',
  })
  messageKey!: string;
}
