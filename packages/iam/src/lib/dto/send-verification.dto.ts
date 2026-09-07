import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty } from 'class-validator';

import { i18nMessage } from '@smartchain/shared';

export class SendVerificationDto {
  @ApiProperty({
    example: 'user@example.com',
    description: 'User email address to receive verification OTP code',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail({}, { message: i18nMessage('auth.validEmail') })
  @IsNotEmpty({ message: i18nMessage('validation.required') })
  readonly email!: string;
}
