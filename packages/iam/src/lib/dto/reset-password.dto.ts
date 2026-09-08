import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, Length, Matches } from 'class-validator';

import { i18nMessage } from '@smartchain/shared';

export class ResetPasswordDto {
  @ApiProperty({
    description: 'Password reset token in format <deliveryId>.<signature>',
    example: '5rckX6WKt9PeqwAP2HzJlz.dGhpcy1pcy1hLXNhbXBsZS1zaWduYXR1cmU',
  })
  @IsString({ message: i18nMessage('validation.string') })
  @IsNotEmpty({ message: i18nMessage('validation.required') })
  @Matches(/^[0-9a-fA-F-]{36}\.[A-Za-z0-9_=-]+$/, {
    message: i18nMessage('auth.passwordResetInvalidToken'),
  })
  token!: string;

  @ApiProperty({ minLength: 8, maxLength: 128, format: 'password' })
  @IsString({ message: i18nMessage('validation.string') })
  @Length(8, 128, { message: i18nMessage('auth.passwordLength') })
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[\W_])\S+$/, {
    message: i18nMessage('auth.passwordComplexity'),
  })
  newPassword!: string;
}

export class ResetPasswordResponseData {
  @ApiProperty({ example: 'auth.passwordResetSuccess' })
  readonly messageKey!: 'auth.passwordResetSuccess';
}
