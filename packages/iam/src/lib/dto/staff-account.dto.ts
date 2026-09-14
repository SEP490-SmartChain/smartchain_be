import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

import { CursorPaginationQueryDto, i18nMessage } from '@smartchain/shared';

import { AUTH_ROLES, type AuthRole } from '../domain/auth.types';
import {
  STAFF_ACCOUNT_STATUSES,
  type StaffAccountStatus,
} from '../domain/staff-account.types';

const STAFF_ROLES = AUTH_ROLES.filter((role) => role !== 'SUPER_ADMIN');

export class StaffAccountListQueryDto extends CursorPaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  override cursor: string | undefined = undefined;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(100, {
    message: i18nMessage('validation.maxLength', { max: 100 }),
  })
  search?: string;

  @ApiPropertyOptional({ enum: STAFF_ROLES })
  @IsOptional()
  @IsEnum(STAFF_ROLES, { message: i18nMessage('validation.enum') })
  role?: AuthRole;

  @ApiPropertyOptional({ enum: STAFF_ACCOUNT_STATUSES })
  @IsOptional()
  @IsEnum(STAFF_ACCOUNT_STATUSES, {
    message: i18nMessage('validation.enum'),
  })
  status?: StaffAccountStatus;
}

export class ChangeStaffAccountStatusDto {
  @ApiProperty({
    enum: STAFF_ACCOUNT_STATUSES,
    description: 'ACTIVE unlocks the account; LOCKED locks it.',
  })
  @IsEnum(STAFF_ACCOUNT_STATUSES, {
    message: i18nMessage('validation.enum'),
  })
  status!: StaffAccountStatus;
}
