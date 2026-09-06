import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty } from 'class-validator';
import { i18nMessage } from '@smartchain/shared';

export class SendVerificationDto {
  @ApiProperty({
    example: 'user@example.com',
    description: 'User email address to receive verification OTP code',
  })
  @IsEmail({}, { message: i18nMessage('auth.validEmail') })
  @IsNotEmpty({ message: i18nMessage('validation.required') })
  readonly email!: string;
}
