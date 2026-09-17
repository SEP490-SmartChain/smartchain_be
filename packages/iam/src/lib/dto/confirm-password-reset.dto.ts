import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length, Matches } from 'class-validator';

import { i18nMessage } from '@smartchain/shared';

export class ConfirmPasswordResetDto {
  @ApiProperty({ minLength: 10, maxLength: 512 })
  @IsString({ message: i18nMessage('validation.string') })
  @Length(10, 512, { message: i18nMessage('auth.passwordResetTokenFormat') })
  readonly token!: string;

  @ApiProperty({ minLength: 8, maxLength: 128, format: 'password' })
  @IsString({ message: i18nMessage('validation.string') })
  @Length(8, 128, { message: i18nMessage('auth.passwordLength') })
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[\W_])\S+$/, {
    message: i18nMessage('auth.passwordComplexity'),
  })
  readonly newPassword!: string;

  @ApiProperty({ minLength: 8, maxLength: 128, format: 'password' })
  @IsString({ message: i18nMessage('validation.string') })
  @Length(8, 128, { message: i18nMessage('auth.passwordLength') })
  readonly confirmNewPassword!: string;
}

export class ConfirmPasswordResetResponseData {
  @ApiProperty({ example: 'auth.passwordResetConfirmed' })
  readonly messageKey!: 'auth.passwordResetConfirmed';
}

export class VerifyResetTokenQueryDto {
  @ApiProperty({ minLength: 10, maxLength: 512 })
  @IsString({ message: i18nMessage('validation.string') })
  @Length(10, 512, { message: i18nMessage('auth.passwordResetTokenFormat') })
  readonly token!: string;
}

export class VerifyResetTokenResponseData {
  @ApiProperty({ example: true })
  readonly valid!: boolean;
}
