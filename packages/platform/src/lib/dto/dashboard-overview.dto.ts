import { ApiProperty } from '@nestjs/swagger';

export class TenantStatsDto {
  @ApiProperty({ description: 'Total registered tenants', example: 42 })
  total!: number;

  @ApiProperty({ description: 'Active tenants', example: 38 })
  active!: number;

  @ApiProperty({ description: 'Suspended tenants', example: 4 })
  suspended!: number;

  @ApiProperty({
    description: 'New tenants registered in the last 7 days',
    example: 5,
  })
  newLast7Days!: number;

  @ApiProperty({
    description: 'New tenants registered in the last 30 days',
    example: 12,
  })
  newLast30Days!: number;
}

export class UserStatsDto {
  @ApiProperty({
    description: 'Total user accounts across all tenants',
    example: 156,
  })
  totalUsers!: number;
}

export class CarrierStatsDto {
  @ApiProperty({ description: 'Total carriers in global catalog', example: 3 })
  totalCarriers!: number;

  @ApiProperty({ description: 'Active carriers', example: 3 })
  activeCarriers!: number;

  @ApiProperty({
    description: 'Total active API endpoints across all carriers',
    example: 6,
  })
  activeEndpointsCount!: number;

  @ApiProperty({
    description: 'Total active shipping services across all carriers',
    example: 6,
  })
  activeServicesCount!: number;

  @ApiProperty({
    description: 'Total tenant-carrier credentials connected',
    example: 25,
  })
  totalConnectedTenants!: number;
}

export class SystemHealthComponentDto {
  @ApiProperty({ enum: ['UP', 'DOWN'], example: 'UP' })
  status!: 'UP' | 'DOWN';

  @ApiProperty({
    description: 'Ping latency in milliseconds',
    example: 3.5,
  })
  latencyMs!: number;
}

export class SystemHealthStatsDto {
  @ApiProperty({
    enum: ['HEALTHY', 'DEGRADED', 'UNHEALTHY'],
    example: 'HEALTHY',
  })
  overallStatus!: 'HEALTHY' | 'DEGRADED' | 'UNHEALTHY';

  @ApiProperty({
    type: SystemHealthComponentDto,
    description: 'PostgreSQL database health status',
  })
  database!: SystemHealthComponentDto;

  @ApiProperty({
    description: 'Process uptime in seconds',
    example: 12450.2,
  })
  uptimeSeconds!: number;

  @ApiProperty({
    format: 'date-time',
    description: 'Timestamp when health was evaluated',
  })
  checkedAt!: string;
}

export class RecentTenantDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Acme Logistics' })
  name!: string;

  @ApiProperty({ example: 'acme-logistics' })
  slug!: string;

  @ApiProperty({
    enum: ['ACTIVE', 'SUSPENDED'],
    example: 'ACTIVE',
  })
  status!: string;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

export class SystemDashboardOverviewResponseDto {
  @ApiProperty({ type: TenantStatsDto })
  tenants!: TenantStatsDto;

  @ApiProperty({ type: UserStatsDto })
  users!: UserStatsDto;

  @ApiProperty({ type: CarrierStatsDto })
  carriers!: CarrierStatsDto;

  @ApiProperty({ type: SystemHealthStatsDto })
  health!: SystemHealthStatsDto;

  @ApiProperty({ type: [RecentTenantDto] })
  recentTenants!: RecentTenantDto[];
}
