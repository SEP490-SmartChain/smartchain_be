import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TenantStatus } from '@prisma/client';
import { i18nMessage } from '@smartchain/shared';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Validate,
  type ValidationArguments,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';

@ValidatorConstraint({ name: 'isValidStatusReason', async: false })
export class IsValidStatusReasonConstraint
  implements ValidatorConstraintInterface
{
  validate(reason: unknown, args: ValidationArguments): boolean {
    const obj = args.object as { status?: TenantStatus };
    if (typeof reason !== 'string') return false;
    const trimmed = reason.trim();
    if (obj.status === TenantStatus.ACTIVE) {
      return trimmed.length >= 10 && trimmed.length <= 500;
    }
    if (obj.status === TenantStatus.SUSPENDED) {
      return trimmed.length >= 5 && trimmed.length <= 500;
    }
    return trimmed.length >= 5 && trimmed.length <= 500;
  }

  defaultMessage(args: ValidationArguments): string {
    const obj = args.object as { status?: TenantStatus };
    if (obj.status === TenantStatus.ACTIVE) {
      return 'Restoration reason must be at least 10 characters and at most 500 characters.';
    }
    return 'Suspension reason must be at least 5 characters and at most 500 characters.';
  }
}

export class UpdateTenantStatusDto {
  @ApiProperty({
    description: 'Target operational status for the workspace',
    enum: TenantStatus,
    example: TenantStatus.SUSPENDED,
  })
  @IsEnum(TenantStatus, { message: i18nMessage('validation.enum') })
  status!: TenantStatus;

  @ApiProperty({
    description:
      'Justification for the status change (min 5 chars for suspension, min 10 chars for restoration)',
    example: 'Overdue billing for more than 60 days without response.',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @MaxLength(500, {
    message: i18nMessage('validation.maxLength', { max: 500 }),
  })
  @Validate(IsValidStatusReasonConstraint)
  reason!: string;

  @ApiPropertyOptional({
    description: 'Internal administrator notes regarding this decision',
    example: 'Escalated by finance team; tenant contacted via email twice.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(1000, {
    message: i18nMessage('validation.maxLength', { max: 1000 }),
  })
  internalNote?: string;
}
