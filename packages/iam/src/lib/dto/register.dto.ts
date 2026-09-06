import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Matches,
} from 'class-validator';

import { i18nMessage } from '@smartchain/shared';

export class RegisterBusinessDto {
  @ApiProperty({ minLength: 2, maxLength: 100 })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @IsString({ message: i18nMessage('validation.string') })
  @Length(2, 100, { message: i18nMessage('validation.minLength', { min: 2 }) })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  fullName!: string;

  @ApiProperty({ format: 'email', maxLength: 254 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail({}, { message: i18nMessage('auth.validEmail') })
  @Length(3, 254, { message: i18nMessage('auth.validEmail') })
  email!: string;

  @ApiProperty({ maxLength: 10 })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @IsString({ message: i18nMessage('validation.string') })
  @Matches(/^0[0-9]{9}$/, {
    message: i18nMessage('auth.phoneFormat'),
  })
  phone!: string;

  @ApiProperty({ minLength: 3, maxLength: 255 })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @IsString({ message: i18nMessage('validation.string') })
  @Length(3, 255, { message: i18nMessage('validation.minLength', { min: 3 }) })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  companyName!: string;

  @ApiPropertyOptional({ maxLength: 14 })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @Matches(/^[0-9]{10}$|^[0-9]{14}$/, {
    message: i18nMessage('auth.taxIdFormat'),
  })
  taxId?: string;

  @ApiProperty({ minLength: 8, maxLength: 128, format: 'password' })
  @IsString({ message: i18nMessage('validation.string') })
  @Length(8, 128, { message: i18nMessage('auth.passwordLength') })
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[\W_])\S+$/, {
    message: i18nMessage('auth.passwordComplexity'),
  })
  password!: string;
}

export class RegisterBusinessResponseData {
  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty()
  tenantSlug!: string;
}
