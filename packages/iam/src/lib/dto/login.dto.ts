import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  Length,
  Matches,
} from 'class-validator';

import { i18nMessage } from '@orca/shared';

export class LoginDto {
  @ApiProperty({ format: 'email', maxLength: 254 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail({}, { message: i18nMessage('auth.validEmail') })
  @Length(3, 254, { message: i18nMessage('auth.validEmail') })
  email!: string;

  @ApiProperty({ minLength: 8, maxLength: 128, format: 'password' })
  @IsString({ message: i18nMessage('validation.string') })
  @Length(8, 128, { message: i18nMessage('auth.passwordLength') })
  password!: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean({ message: i18nMessage('auth.boolean') })
  rememberSession = false;

  @ApiPropertyOptional({
    default: false,
    description:
      'Optional short automation session: refresh expires with the existing access-token lifetime. Default browser sessions remain unchanged.',
  })
  @IsOptional()
  @IsBoolean({ message: i18nMessage('auth.boolean') })
  shortSession?: boolean;

  @ApiPropertyOptional({
    description:
      'Optional account disambiguation; never an authenticated tenant context',
  })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @Length(1, 100, { message: i18nMessage('auth.workspaceSlug') })
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: i18nMessage('auth.workspaceSlug'),
  })
  workspaceSlug?: string;
}
