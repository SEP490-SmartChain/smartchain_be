import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MinLength,
  MaxLength,
  IsArray,
  ArrayMinSize,
  Matches,
  ValidateIf,
} from 'class-validator';

import { CursorPaginationQueryDto, i18nMessage } from '@smartchain/shared';

import { AUTH_ROLES, type AuthRole } from '../domain/auth.types';
import {
  ADMIN_STAFF_ACCOUNT_STATUSES,
  STAFF_ACCOUNT_STATUSES,
  type AdminStaffAccountStatus,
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
    enum: ADMIN_STAFF_ACCOUNT_STATUSES,
    description: 'ACTIVE unlocks the account; LOCKED locks it.',
  })
  @IsEnum(ADMIN_STAFF_ACCOUNT_STATUSES, {
    message: i18nMessage('validation.enum'),
  })
  status!: AdminStaffAccountStatus;
}

// Roles a TENANT_ADMIN may invite — TENANT_ADMIN cannot invite another TENANT_ADMIN
const INVITABLE_ROLES = ['DISPATCHER', 'ACCOUNTANT'] as const;
export type InvitableRole = (typeof INVITABLE_ROLES)[number];

export class CreateStaffAccountDto {
  @ApiProperty({ format: 'email' })
  @IsEmail({}, { message: i18nMessage('validation.email') })
  email!: string;

  @ApiProperty({ minLength: 2, maxLength: 100 })
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(2, {
    message: i18nMessage('validation.minLength', { min: 2 }),
  })
  @MaxLength(100, {
    message: i18nMessage('validation.maxLength', { max: 100 }),
  })
  fullName!: string;

  @ApiProperty({ enum: INVITABLE_ROLES })
  @IsEnum(INVITABLE_ROLES, { message: i18nMessage('validation.enum') })
  roleCode!: InvitableRole;

  @ApiProperty({
    description: 'List of permission scopes to grant to the staff account',
    type: [String],
    example: ['orders.view', 'inventory.manage'],
  })
  @IsArray({ message: i18nMessage('validation.array') })
  @ArrayMinSize(1, {
    message: i18nMessage('validation.arrayMinSize', { min: 1 }),
  })
  @IsString({ each: true, message: i18nMessage('validation.string') })
  permissionScopes!: string[];
}

export class UpdateStaffProfileDto {
  @ApiPropertyOptional({
    description: 'Full name of the staff member',
    minLength: 2,
    maxLength: 100,
    example: 'Nguyen Van A',
  })
  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(2, {
    message: i18nMessage('validation.minLength', { min: 2 }),
  })
  @MaxLength(100, {
    message: i18nMessage('validation.maxLength', { max: 100 }),
  })
  fullName?: string;

  @ApiPropertyOptional({
    description: 'Phone number in Vietnam format, or null to clear',
    example: '0901234567',
    maxLength: 10,
    nullable: true,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString({ message: i18nMessage('validation.string') })
  @Matches(/^0[0-9]{9}$/, {
    message: i18nMessage('auth.phoneFormat'),
  })
  phone?: string | null;

  @ApiPropertyOptional({
    description: 'Avatar URL or S3 object key, or null to clear',
    example: 'https://cdn.example.test/avatars/avatar.webp',
    nullable: true,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString({ message: i18nMessage('validation.string') })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @MaxLength(2048, {
    message: i18nMessage('validation.maxLength', { max: 2048 }),
  })
  @Matches(
    /^(https?:\/\/.+|tenants\/[a-f0-9-]+\/users\/[a-f0-9-]+\/avatars\/.+)$/,
    {
      message:
        'avatarUrl phải là HTTP/HTTPS URL hợp lệ hoặc S3 object key dạng tenants/<tenantId>/users/<userId>/avatars/...',
    },
  )
  avatarUrl?: string | null;
}
