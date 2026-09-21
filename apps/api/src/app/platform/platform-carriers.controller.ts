import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CarrierDetailResponseDto,
  CarrierListQueryDto,
  CarrierManagementService,
  CarrierSummaryResponseDto,
} from '@smartchain/catalog';
import { RequireRoles } from '@smartchain/iam';
import type { CursorPaginatedData } from '@smartchain/shared';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

@ApiTags('Platform - Carriers')
@ApiBearerAuth()
@RequireRoles('SUPER_ADMIN')
@ApiErrorEnvelope(400, 'Validation failed')
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Requires SUPER_ADMIN role')
@Controller('v1/platform/carriers')
export class PlatformCarriersController {
  constructor(private readonly carrierService: CarrierManagementService) {}

  @Get()
  @ApiOperation({
    summary:
      'List all global 3PL carriers with cursor pagination, search, and active status filter',
  })
  @ApiPaginatedEnvelope(CarrierSummaryResponseDto, 'Paginated list of carriers')
  async listCarriers(
    @Query() query: CarrierListQueryDto,
  ): Promise<CursorPaginatedData<CarrierSummaryResponseDto>> {
    return this.carrierService.listCarriers(query);
  }

  @Get(':id')
  @ApiOperation({
    summary:
      'Get detailed carrier information including endpoints and shipping services',
  })
  @ApiOkEnvelope(CarrierDetailResponseDto, {
    description: 'Detailed carrier configuration',
  })
  @ApiErrorEnvelope(400, 'Invalid UUID parameter')
  @ApiErrorEnvelope(404, 'Carrier not found')
  async getCarrierById(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<CarrierDetailResponseDto> {
    return this.carrierService.getCarrierById(id);
  }
}
