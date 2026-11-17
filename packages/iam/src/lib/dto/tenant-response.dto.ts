import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { SellerServiceStatus, TenantStatus } from '@prisma/client';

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
    description: 'Subscription start date in ISO format',
    example: '2026-01-01T00:00:00.000Z',
    nullable: true,
  })
  startDate!: string | null;

  @ApiProperty({
    description: 'Subscription expiration or renewal date in ISO format',
    example: '2027-01-01T00:00:00.000Z',
    nullable: true,
  })
  endDate!: string | null;
}

export class TenantQuotaDto {
  @ApiProperty({
    description: 'Number of orders processed in current period',
    example: 450,
  })
  ordersUsed!: number;

  @ApiProperty({
    description: 'Allocated order quota for current period',
    example: 10000,
  })
  ordersTotal!: number;

  @ApiProperty({
    description: 'Number of API calls made in current period',
    example: 12500,
  })
  apiCallsUsed!: number;

  @ApiProperty({
    description: 'Allocated API call quota for current period',
    example: 100000,
  })
  apiCallsTotal!: number;
}

export class TenantSummaryResponseDto {
  @ApiPropertyOptional({ enum: SellerServiceStatus })
  serviceStatus?: SellerServiceStatus;
  @ApiProperty({
    description: 'Workspace UUID identifier',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  id!: string;

  @ApiProperty({
    description: 'Business or workspace organization name',
    example: 'Acme Logistics',
  })
  name!: string;

  @ApiProperty({
    description: 'Workspace slug identifier',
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
    description: 'Email address of the registered Tenant Administrator',
    example: 'admin@acme.com',
    nullable: true,
  })
  adminEmail!: string | null;

  @ApiProperty({
    description: 'Active subscription summary',
    type: TenantSubscriptionSummaryDto,
  })
  subscription!: TenantSubscriptionSummaryDto;

  @ApiProperty({
    description:
      'Realtime quota and usage metrics for the current billing period',
    type: TenantQuotaDto,
  })
  quota!: TenantQuotaDto;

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

export class TenantSuspensionInfoDto {
  @ApiProperty({
    description: 'Suspension timestamp in ISO format',
    example: '2026-02-01T10:00:00.000Z',
  })
  suspendedAt!: string;

  @ApiProperty({
    description:
      'Email or identifier of the platform admin who suspended the workspace',
    example: 'superadmin@orca.vn',
  })
  suspendedBy!: string;

  @ApiProperty({
    description: 'Reason for suspending the workspace',
    example: 'Billing overdue for 60 days.',
  })
  reason!: string;

  @ApiProperty({
    description: 'Internal administrator note',
    example: 'Contacted billing point of contact twice with no reply.',
    nullable: true,
  })
  internalNote!: string | null;
}

export class TenantRestorationInfoDto {
  @ApiProperty({
    description: 'Restoration timestamp in ISO format',
    example: '2026-02-05T10:00:00.000Z',
  })
  unsuspendedAt!: string;

  @ApiProperty({
    description:
      'Email or identifier of the platform admin who unsuspended the workspace',
    example: 'superadmin@orca.vn',
  })
  unsuspendedBy!: string;

  @ApiProperty({
    description: 'Reason for workspace reactivation',
    example: 'Payment received in full and verified by finance team.',
  })
  reason!: string;
}

export class TenantAggregatesDto {
  @ApiProperty({
    description: 'Number of active warehouses configured',
    example: 3,
  })
  activeWarehouseCount!: number;

  @ApiProperty({
    description: 'Number of orders placed in the current calendar month',
    example: 120,
  })
  currentMonthOrderCount!: number;

  @ApiProperty({
    description:
      'Number of integrated carriers with ACTIVE or CONNECTED status',
    example: 2,
  })
  connectedCarrierCount!: number;
}

export class TenantDetailResponseDto extends TenantSummaryResponseDto {
  @ApiProperty({
    description: 'Registered company phone number',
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
    description: 'Suspension details if the workspace is currently suspended',
    type: TenantSuspensionInfoDto,
    nullable: true,
  })
  suspension!: TenantSuspensionInfoDto | null;

  @ApiProperty({
    description:
      'Restoration details if the workspace was previously reactivated',
    type: TenantRestorationInfoDto,
    nullable: true,
  })
  restoration!: TenantRestorationInfoDto | null;

  @ApiProperty({
    description:
      'Aggregated resource and operational statistics for the workspace',
    type: TenantAggregatesDto,
  })
  aggregates!: TenantAggregatesDto;
}
