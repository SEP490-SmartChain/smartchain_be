import { Controller, Get } from '@nestjs/common';
import { ApiProperty, ApiTags } from '@nestjs/swagger';

import { PublicRoute } from '@smartchain/iam';

import type { HealthResponse } from '@smartchain/shared';

import { ApiOkEnvelope } from './common/openapi/api-envelope.decorator';

class HealthDataDto implements HealthResponse {
  @ApiProperty({ enum: ['ok', 'degraded', 'down'], example: 'ok' })
  status!: 'ok' | 'degraded' | 'down';

  @ApiProperty({ format: 'date-time' })
  timestamp!: string;

  @ApiProperty({ description: 'Process uptime in seconds', example: 42.5 })
  uptime!: number;
}

@ApiTags('system')
@Controller('health')
export class HealthController {
  @PublicRoute()
  @Get()
  @ApiOkEnvelope(HealthDataDto, { description: 'Service health status' })
  check(): HealthDataDto {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    };
  }
}
