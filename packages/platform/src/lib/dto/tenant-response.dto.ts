import { ApiProperty } from '@nestjs/swagger';
import { TenantStatus } from '@prisma/client';

export class TenantStatsDto {
  @ApiProperty({ description: 'Total users in workspace', example: 5 })
  userCount!: number;

  @ApiProperty({ description: 'Total warehouses configured', example: 2 })
  warehouseCount!: number;

  @ApiProperty({ description: 'Total orders placed', example: 120 })
  orderCount!: number;
}

export class TenantSubscriptionSummaryDto {
  @ApiProperty({
    description: 'Subscription plan code',
    example: 'PRO',
    nullable: true,
  })
  planCode!: string | null;

  @ApiProperty({
    description: 'Subscription plan name',
    example: 'Professional',
    nullable: true,
  })
  planName!: string | null;

  @ApiProperty({
    description: 'Subscription status',
    example: 'ACTIVE',
    nullable: true,
  })
  status!: string | null;

  @ApiProperty({
    description: 'Start date in ISO format',
    example: '2026-01-01T00:00:00.000Z',
    nullable: true,
  })
  startDate!: string | null;

  @ApiProperty({
    description: 'End date in ISO format',
    example: '2027-01-01T00:00:00.000Z',
    nullable: true,
  })
  endDate!: string | null;
}

export class TenantSummaryResponseDto {
  @ApiProperty({
    description: 'Tenant UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  id!: string;

  @ApiProperty({
    description: 'Business or workspace name',
    example: 'Acme Logistics',
  })
  name!: string;

  @ApiProperty({
    description: 'Unique workspace slug identifier',
    example: 'acme-logistics',
  })
  slug!: string;

  @ApiProperty({
    description: 'Tenant operational status',
    enum: TenantStatus,
    example: TenantStatus.ACTIVE,
  })
  status!: TenantStatus;

  @ApiProperty({
    description: 'Company phone number',
    example: '0901234567',
    nullable: true,
  })
  phone!: string | null;

  @ApiProperty({
    description: 'Company tax identification number',
    example: '0101234567',
    nullable: true,
  })
  taxId!: string | null;

  @ApiProperty({
    description: 'Active subscription summary',
    type: TenantSubscriptionSummaryDto,
  })
  subscription!: TenantSubscriptionSummaryDto;

  @ApiProperty({
    description: 'Aggregated workspace stats',
    type: TenantStatsDto,
  })
  stats!: TenantStatsDto;

  @ApiProperty({
    description: 'Creation timestamp in ISO format',
    example: '2026-01-01T00:00:00.000Z',
  })
  createdAt!: string;

  @ApiProperty({
    description: 'Last update timestamp in ISO format',
    example: '2026-01-01T00:00:00.000Z',
  })
  updatedAt!: string;
}

export class TenantSettingDto {
  @ApiProperty({ description: 'Setting key', example: 'COMPANY_PHONE' })
  key!: string;

  @ApiProperty({ description: 'Setting value', example: '0901234567' })
  value!: string;
}

export class TenantUserSummaryDto {
  @ApiProperty({
    description: 'User UUID',
    example: '123e4567-e89b-12d3-a456-426614174001',
  })
  id!: string;

  @ApiProperty({ description: 'User email address', example: 'admin@acme.com' })
  email!: string;

  @ApiProperty({ description: 'User full name', example: 'John Doe' })
  fullName!: string;

  @ApiProperty({ description: 'User status', example: 'ACTIVE' })
  status!: string;

  @ApiProperty({
    description: 'Last login timestamp in ISO format',
    example: '2026-01-02T10:00:00.000Z',
    nullable: true,
  })
  lastLoginAt!: string | null;

  @ApiProperty({
    description: 'User creation timestamp in ISO format',
    example: '2026-01-01T00:00:00.000Z',
  })
  createdAt!: string;
}

export class TenantSubscriptionDetailDto {
  @ApiProperty({
    description: 'Subscription UUID',
    example: '123e4567-e89b-12d3-a456-426614174002',
  })
  id!: string;

  @ApiProperty({ description: 'Plan code', example: 'PRO' })
  planCode!: string;

  @ApiProperty({ description: 'Plan name', example: 'Professional' })
  planName!: string;

  @ApiProperty({ description: 'Subscription status', example: 'ACTIVE' })
  status!: string;

  @ApiProperty({
    description: 'Start date in ISO format',
    example: '2026-01-01T00:00:00.000Z',
  })
  startDate!: string;

  @ApiProperty({
    description: 'End date in ISO format',
    example: '2027-01-01T00:00:00.000Z',
    nullable: true,
  })
  endDate!: string | null;

  @ApiProperty({ description: 'Allocated order quota', example: 10000 })
  orderQuota!: number;

  @ApiProperty({ description: 'Allocated API call quota', example: 100000 })
  apiCallQuota!: number;
}

export class TenantUsageCounterDto {
  @ApiProperty({
    description: 'Billing or usage period (e.g. 2026-09)',
    example: '2026-09',
  })
  period!: string;

  @ApiProperty({
    description: 'Number of orders processed in period',
    example: 450,
  })
  orderCount!: number;

  @ApiProperty({
    description: 'Number of API calls made in period',
    example: 12500,
  })
  apiCallCount!: number;
}

export class TenantDetailResponseDto extends TenantSummaryResponseDto {
  @ApiProperty({
    description: 'Tenant configuration settings',
    type: [TenantSettingDto],
  })
  settings!: TenantSettingDto[];

  @ApiProperty({
    description: 'Workspace users (up to 50)',
    type: [TenantUserSummaryDto],
  })
  users!: TenantUserSummaryDto[];

  @ApiProperty({
    description: 'Subscription history and plan quotas',
    type: [TenantSubscriptionDetailDto],
  })
  subscriptions!: TenantSubscriptionDetailDto[];

  @ApiProperty({
    description: 'Recent usage metrics by period',
    type: [TenantUsageCounterDto],
  })
  usageCounters!: TenantUsageCounterDto[];
}
