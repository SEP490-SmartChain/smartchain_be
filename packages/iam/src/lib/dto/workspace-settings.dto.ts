import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

import { i18nMessage } from '@smartchain/shared';

export class UpdateWorkspaceSettingsDto {
  @ApiPropertyOptional({
    description: 'Workspace display name',
    minLength: 3,
    maxLength: 150,
    example: 'ABC Logistics Enterprise',
  })
  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @MinLength(3, {
    message: i18nMessage('validation.minLength', { min: 3 }),
  })
  @MaxLength(150, {
    message: i18nMessage('validation.maxLength', { max: 150 }),
  })
  name?: string;

  @ApiPropertyOptional({
    description:
      'Tenant-scoped workspace logo object key returned by the upload presign API, or null to remove the logo',
    example:
      'tenants/00000000-0000-4000-8000-000000000001/workspace/logo/logo.webp',
    nullable: true,
    maxLength: 512,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString({ message: i18nMessage('validation.string') })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @MaxLength(512, {
    message: i18nMessage('validation.maxLength', { max: 512 }),
  })
  logoKey?: string | null;
}

export class WorkspaceSettingsResponseDto {
  @ApiProperty({ format: 'uuid' }) tenantId!: string;
  @ApiProperty({ minLength: 3, maxLength: 150 }) name!: string;
  @ApiProperty({ nullable: true }) logoKey!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: Date;
}
