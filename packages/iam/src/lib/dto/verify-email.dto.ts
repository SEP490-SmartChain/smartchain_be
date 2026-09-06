import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsNumberString, Length } from 'class-validator';
import { i18nMessage } from '@smartchain/shared';

export class VerifyEmailDto {
  @ApiProperty({
    example: 'user@example.com',
    description: 'Email người dùng cần xác thực',
  })
  @IsEmail({}, { message: i18nMessage('validation.email') })
  @IsNotEmpty({ message: i18nMessage('validation.required') })
  readonly email!: string;

  @ApiProperty({
    example: '849201',
    description: 'Mã OTP 6 chữ số nhận từ Email',
  })
  @IsNotEmpty({ message: i18nMessage('validation.required') })
  @Length(6, 6, { message: i18nMessage('validation.otpLength') })
  @IsNumberString({}, { message: i18nMessage('validation.otpDigits') })
  readonly otp!: string;
}
