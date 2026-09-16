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
    description:
      'Total user accounts across all tenants, or null if query failed',
    example: 156,
    nullable: true,
  })
  totalUsers!: number | null;

  @ApiProperty({
    description: 'Availability status of user metrics',
    enum: ['AVAILABLE', 'UNAVAILABLE'],
    example: 'AVAILABLE',
  })
  status!: 'AVAILABLE' | 'UNAVAILABLE';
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
    description:
      'Total tenant-carrier credentials connected, or null if query failed',
    example: 25,
    nullable: true,
  })
  totalConnectedTenants!: number | null;

  @ApiProperty({
    description: 'Availability status of carrier connection metrics',
    enum: ['AVAILABLE', 'UNAVAILABLE'],
    example: 'AVAILABLE',
  })
  status!: 'AVAILABLE' | 'UNAVAILABLE';

  @ApiProperty({
    description: 'Carrier dispatch error rate percentage in the last 24 hours',
    example: 0.5,
  })
  errorRatePercentage!: number;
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

export class SystemHealthQueueDto {
  @ApiProperty({
    enum: ['UP', 'DEGRADED', 'DOWN'],
    example: 'UP',
    description: 'BullMQ and worker queue health status',
  })
  status!: 'UP' | 'DEGRADED' | 'DOWN';

  @ApiProperty({
    description: 'Number of failed jobs currently in Dead Letter Queue',
    example: 0,
  })
  dlqCount!: number;

  @ApiProperty({
    description: 'Number of active worker job executions currently running',
    example: 2,
  })
  activeWorkersCount!: number;
}

export class SystemHealthStatsDto {
  @ApiProperty({
    enum: ['HEALTHY', 'DEGRADED', 'UNHEALTHY'],
    example: 'HEALTHY',
    description:
      'Composite operational health evaluated across DB, Redis, and queues',
  })
  overallStatus!: 'HEALTHY' | 'DEGRADED' | 'UNHEALTHY';

  @ApiProperty({
    type: SystemHealthComponentDto,
    description: 'PostgreSQL database health status and latency',
  })
  database!: SystemHealthComponentDto;

  @ApiProperty({
    type: SystemHealthComponentDto,
    description: 'Redis cache and message broker health status and latency',
  })
  redis!: SystemHealthComponentDto;

  @ApiProperty({
    type: SystemHealthQueueDto,
    description: 'Background worker and BullMQ queue processing health status',
  })
  queue!: SystemHealthQueueDto;

  @ApiProperty({
    description: 'Process uptime in seconds (Node.js runtime)',
    example: 12450.2,
  })
  uptimeSeconds!: number;

  @ApiProperty({
    description: 'Process uptime in seconds',
    example: 12450.2,
  })
  processUptimeSeconds!: number;

  @ApiProperty({
    description: '30-day rolling service level availability percentage',
    example: 99.95,
  })
  sla30DayAvailabilityPercentage!: number;

  @ApiProperty({
    description: 'Operational warnings for degraded metrics or services',
    type: [String],
    example: [],
  })
  warnings!: string[];

  @ApiProperty({
    format: 'date-time',
    description: 'Timestamp when health was evaluated in ISO 8601',
  })
  checkedAt!: string;
}

export class TopTenantVolumeDto {
  @ApiProperty({
    format: 'uuid',
    example: 'a0000000-0000-0000-0000-000000000001',
  })
  tenantId!: string;

  @ApiProperty({ example: 'Acme Logistics' })
  tenantName!: string;

  @ApiProperty({
    example: 1420,
    description: 'Total job or order volume executed',
  })
  orderVolume!: number;
}

export class SystemVolumeStatsDto {
  @ApiProperty({
    description: 'Total jobs in Dead Letter Queue waiting for remediation',
    example: 0,
  })
  dlqBacklog!: number;

  @ApiProperty({
    description:
      'Job execution throughput per minute measured over the last 15 minutes',
    example: 24.5,
  })
  throughputPerMinute!: number;

  @ApiProperty({
    type: [TopTenantVolumeDto],
    description: 'Top tenants ranked by job execution volume',
  })
  topTenants!: TopTenantVolumeDto[];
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

  @ApiProperty({ type: SystemVolumeStatsDto })
  volume!: SystemVolumeStatsDto;

  @ApiProperty({ type: [RecentTenantDto] })
  recentTenants!: RecentTenantDto[];
}
