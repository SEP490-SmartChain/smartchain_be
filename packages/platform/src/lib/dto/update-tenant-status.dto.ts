import { ApiProperty } from '@nestjs/swagger';
import { TenantStatus } from '@prisma/client';
import { IsEnum } from 'class-validator';

export class UpdateTenantStatusDto {
  @ApiProperty({
    description: 'Updated operational status for the tenant',
    enum: TenantStatus,
    example: TenantStatus.SUSPENDED,
  })
  @IsEnum(TenantStatus)
  status!: TenantStatus;
}
