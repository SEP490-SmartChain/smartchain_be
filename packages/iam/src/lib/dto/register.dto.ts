import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

import { i18nMessage } from '@smartchain/shared';

export class RegisterBusinessDto {
  @ApiProperty({ minLength: 2, maxLength: 100 })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(2, { message: i18nMessage('validation.minLength', { min: 2 }) })
  @MaxLength(100, {
    message: i18nMessage('validation.maxLength', { max: 100 }),
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  fullName!: string;

  @ApiProperty({ maxLength: 255, format: 'email' })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @Matches(/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/, {
    message: i18nMessage('auth.validEmail'),
  })
  @MaxLength(255, {
    message: i18nMessage('validation.maxLength', { max: 255 }),
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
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
  @MinLength(3, { message: i18nMessage('validation.minLength', { min: 3 }) })
  @MaxLength(255, {
    message: i18nMessage('validation.maxLength', { max: 255 }),
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  companyName!: string;

  @ApiPropertyOptional({ maxLength: 14 })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @Matches(/^[0-9]{10}$|^[0-9]{14}$/, {
    message: i18nMessage('auth.taxIdFormat'),
  })
  taxId?: string;

  @ApiProperty({ minLength: 8, format: 'password' })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(8, { message: i18nMessage('auth.passwordLength') })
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
