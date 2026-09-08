import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsNotEmpty,
  IsString,
  Length,
  Matches,
} from 'class-validator';

import { i18nMessage } from '@smartchain/shared';

export class VerifyEmailDto {
  @ApiProperty({
    example: 'user@example.com',
    description: 'User email address to verify',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail({}, { message: i18nMessage('auth.validEmail') })
  @IsNotEmpty({ message: i18nMessage('validation.required') })
  readonly email!: string;

  @ApiProperty({
    example: '849201',
    description: '6-digit OTP verification code received via email',
  })
  @IsNotEmpty({ message: i18nMessage('validation.required') })
  @IsString({ message: i18nMessage('validation.string') })
  @Length(6, 6, { message: i18nMessage('validation.otpLength') })
  @Matches(/^\d{6}$/, { message: i18nMessage('validation.otpDigits') })
  readonly otp!: string;
}
