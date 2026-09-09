import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, Length } from 'class-validator';

import { i18nMessage } from '@smartchain/shared';

export class RequestPasswordResetDto {
  @ApiProperty({ format: 'email', maxLength: 254 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail({}, { message: i18nMessage('auth.validEmail') })
  @Length(3, 254, { message: i18nMessage('auth.validEmail') })
  readonly email!: string;
}

export class RequestPasswordResetResponseData {
  @ApiProperty({ example: 'auth.passwordResetRequested' })
  readonly messageKey!: 'auth.passwordResetRequested';
}
