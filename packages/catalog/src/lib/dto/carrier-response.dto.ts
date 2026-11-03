import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { DeploymentEnvironment, TransportMode } from '@prisma/client';

export class CarrierEndpointDto {
  @ApiProperty({
    description: 'Endpoint UUID',
    example: '8b7764d3-e7a2-4a0b-a19f-7a4891157da4',
  })
  id!: string;

  @ApiProperty({
    description: 'Carrier UUID',
    example: '9a31b672-468f-4d34-93a8-48b299e5a1b3',
  })
  carrierId!: string;

  @ApiProperty({
    description: 'Environment',
    enum: DeploymentEnvironment,
    example: DeploymentEnvironment.SANDBOX,
  })
  environment!: DeploymentEnvironment;

  @ApiProperty({
    description: 'Base URL of carrier API',
    example: 'https://dev-online-gateway.ghn.vn',
  })
  baseUrl!: string;

  @ApiPropertyOptional({
    description: 'API version if applicable',
    example: 'v2',
    nullable: true,
  })
  apiVersion!: string | null;

  @ApiProperty({
    description: 'Whether endpoint is currently enabled',
    example: true,
  })
  isActive!: boolean;

  @ApiProperty({
    description: 'Endpoint creation timestamp in ISO 8601',
    example: '2026-01-01T00:00:00.000Z',
  })
  createdAt!: string;

  @ApiProperty({
    description: 'Endpoint last update timestamp in ISO 8601',
    example: '2026-01-01T00:00:00.000Z',
  })
  updatedAt!: string;
}

export class CarrierServiceDto {
  @ApiProperty({
    description: 'Service UUID',
    example: 'a4b86d91-3e05-4e78-9e12-4fbc716d99a1',
  })
  id!: string;

  @ApiProperty({
    description: 'Carrier UUID',
    example: '9a31b672-468f-4d34-93a8-48b299e5a1b3',
  })
  carrierId!: string;

  @ApiProperty({
    description: 'Carrier service code',
    example: 'STANDARD',
  })
  code!: string;

  @ApiProperty({
    description: 'Carrier service name',
    example: 'Giao chuẩn',
  })
  name!: string;

  @ApiProperty({
    description: 'Transport mode',
    enum: TransportMode,
    example: TransportMode.ROAD,
  })
  transportMode!: TransportMode;

  @ApiProperty({
    description:
      'Volumetric divisor for dimensional weight calculation (e.g. 5000 or 6000)',
    example: 5000,
  })
  volumetricDivisor!: number;

  @ApiPropertyOptional({
    description: 'Maximum package weight in grams',
    example: 20000,
    nullable: true,
  })
  maxWeightG!: number | null;

  @ApiPropertyOptional({
    description: 'Maximum package length in cm',
    example: 150,
    nullable: true,
  })
  maxLengthCm!: number | null;

  @ApiPropertyOptional({
    description: 'Maximum package width in cm',
    example: 100,
    nullable: true,
  })
  maxWidthCm!: number | null;

  @ApiPropertyOptional({
    description: 'Maximum package height in cm',
    example: 100,
    nullable: true,
  })
  maxHeightCm!: number | null;

  @ApiPropertyOptional({
    description: 'Maximum package dimension sum (L+W+H) in cm',
    example: 300,
    nullable: true,
  })
  maxDimensionSumCm!: number | null;

  @ApiProperty({
    description: 'Whether service is active',
    example: true,
  })
  isActive!: boolean;

  @ApiProperty({
    description: 'Service creation timestamp in ISO 8601',
    example: '2026-01-01T00:00:00.000Z',
  })
  createdAt!: string;

  @ApiProperty({
    description: 'Service last update timestamp in ISO 8601',
    example: '2026-01-01T00:00:00.000Z',
  })
  updatedAt!: string;
}

export class CarrierSummaryResponseDto {
  @ApiProperty({
    description: 'Carrier UUID',
    example: '9a31b672-468f-4d34-93a8-48b299e5a1b3',
  })
  id!: string;

  @ApiProperty({
    description: 'Unique carrier code',
    example: 'GHN',
  })
  code!: string;

  @ApiProperty({
    description: 'Carrier display name',
    example: 'Giao Hàng Nhanh',
  })
  name!: string;

  @ApiPropertyOptional({
    description: 'Carrier logo image URL',
    example: 'https://orca.vn/assets/carriers/ghn.png',
    nullable: true,
  })
  logoUrl!: string | null;

  @ApiProperty({
    description: 'Whether carrier is active across the platform',
    example: true,
  })
  isActive!: boolean;

  @ApiProperty({
    description:
      'Monthly parcel volume ORCA agreed with this carrier; used for carrier purchase tariff tier selection',
    minimum: 0,
    example: 120,
  })
  monthlyPurchaseVolumeCount!: number;

  @ApiProperty({
    description: 'Number of configured endpoints for this carrier',
    example: 2,
  })
  endpointsCount!: number;

  @ApiProperty({
    description: 'Number of configured services for this carrier',
    example: 2,
  })
  servicesCount!: number;

  @ApiProperty({
    description: 'Number of tenants currently connected with credentials',
    example: 15,
  })
  connectedTenantsCount!: number | null;

  @ApiProperty({
    description: 'Current operational health status from Redis probe cache',
    enum: ['HEALTHY', 'DEGRADED', 'DOWN', 'UNKNOWN', 'STALE'],
    example: 'HEALTHY',
  })
  healthStatus!: 'HEALTHY' | 'DEGRADED' | 'DOWN' | 'UNKNOWN' | 'STALE';

  @ApiPropertyOptional({
    description: 'Timestamp of the most recent health check in ISO 8601',
    format: 'date-time',
    example: '2026-09-15T12:00:00.000Z',
    nullable: true,
  })
  lastHealthCheckAt!: string | null;

  @ApiPropertyOptional({
    description: 'Latency in milliseconds from recent health probe',
    example: 45.2,
    nullable: true,
  })
  latencyMs!: number | null;

  @ApiProperty({
    description: 'Creation timestamp in ISO 8601',
    example: '2026-01-01T00:00:00.000Z',
  })
  createdAt!: string;

  @ApiProperty({
    description: 'Last update timestamp in ISO 8601',
    example: '2026-01-01T00:00:00.000Z',
  })
  updatedAt!: string;
}

export class CarrierDetailResponseDto extends CarrierSummaryResponseDto {
  @ApiProperty({
    description: 'Configured environment endpoints for this carrier',
    type: [CarrierEndpointDto],
  })
  endpoints!: CarrierEndpointDto[];

  @ApiProperty({
    description: 'Configured shipping services for this carrier',
    type: [CarrierServiceDto],
  })
  services!: CarrierServiceDto[];
}
