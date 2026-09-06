import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty } from 'class-validator';
import { i18nMessage } from '@smartchain/shared';

export class SendVerificationDto {
  @ApiProperty({
    example: 'user@example.com',
    description: 'Địa chỉ Email người dùng nhận mã xác thực OTP',
  })
  @IsEmail({}, { message: i18nMessage('validation.email') })
  @IsNotEmpty({ message: i18nMessage('validation.required') })
  readonly email!: string;
}
