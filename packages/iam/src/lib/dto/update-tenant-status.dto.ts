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

export enum SuspensionReasonEnum {
  PAYMENT_DEFAULT = 'PAYMENT_DEFAULT',
  CONTRACT_VIOLATION = 'CONTRACT_VIOLATION',
  ADMIN_REQUEST = 'ADMIN_REQUEST',
}

const VALID_SUSPENSION_REASONS = new Set<string>(
  Object.values(SuspensionReasonEnum),
);

@ValidatorConstraint({ name: 'isValidStatusReason', async: false })
export class IsValidStatusReasonConstraint
  implements ValidatorConstraintInterface
{
  validate(reason: unknown, args: ValidationArguments): boolean {
    const obj = args.object as { status?: TenantStatus };
    if (typeof reason !== 'string') return false;
    const trimmed = reason.trim();

    if (obj.status === TenantStatus.SUSPENDED) {
      return VALID_SUSPENSION_REASONS.has(trimmed);
    }
    if (obj.status === TenantStatus.ACTIVE) {
      return trimmed.length >= 10 && trimmed.length <= 500;
    }
    return trimmed.length >= 5 && trimmed.length <= 500;
  }

  defaultMessage(args: ValidationArguments): string {
    const obj = args.object as { status?: TenantStatus };
    if (obj.status === TenantStatus.SUSPENDED) {
      return i18nMessage('validation.suspensionReasonInvalid');
    }
    return i18nMessage('validation.restorationReasonLength');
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
      'Reason for status change: Must be one of (PAYMENT_DEFAULT, CONTRACT_VIOLATION, ADMIN_REQUEST) for SUSPENDED; or min 10 chars free-text for ACTIVE.',
    example: SuspensionReasonEnum.PAYMENT_DEFAULT,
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
    description:
      'Internal administrator notes regarding this decision (max 500 characters)',
    example: 'Escalated by finance team; tenant contacted via email twice.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(500, {
    message: i18nMessage('validation.maxLength', { max: 500 }),
  })
  internalNote?: string;
}
