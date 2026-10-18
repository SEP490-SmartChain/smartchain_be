import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiTags } from '@nestjs/swagger';

import {
  CloseServiceTariffDto,
  ListServiceTariffsDto,
  ReviseServiceTariffDto,
  ServiceTariffService,
  UpdateServiceTariffDto,
  WriteServiceTariffDto,
} from '@orca/billing';
import { CurrentUser, RequireRoles, type AuthPrincipal } from '@orca/iam';

import {
  ApiCreatedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

class ServiceTariffLineResponse {
  @ApiProperty() feeType!: string;
  @ApiProperty() unit!: string;
  @ApiProperty() lowerBound!: string;
  @ApiProperty({ nullable: true }) upperBound!: string | null;
  @ApiProperty() unitPriceVnd!: string;
  @ApiProperty({ enum: ['CEIL_VND'] }) rounding!: string;
}
class ServiceTariffResponse {
  @ApiProperty() id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() versionNo!: number;
  @ApiProperty() status!: string;
  @ApiProperty() effectiveFrom!: string;
  @ApiProperty({ nullable: true }) effectiveTo!: string | null;
  @ApiProperty() updatedAt!: string;
  @ApiProperty({ type: [ServiceTariffLineResponse] })
  lines!: ServiceTariffLineResponse[];
}

@ApiTags('Service tariffs')
@ApiBearerAuth()
@RequireRoles('ORCA_ADMIN', 'ORCA_ACCOUNTANT')
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Current platform tariff role required')
@ApiErrorEnvelope(
  409,
  'Stale draft, duplicate version or overlapping effective window',
)
@Controller('v1/commercial/service-tariffs')
export class ServiceTariffsController {
  constructor(private readonly tariffs: ServiceTariffService) {}

  @Get()
  @ApiPaginatedEnvelope(ServiceTariffResponse)
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: ListServiceTariffsDto,
  ) {
    return this.tariffs.list(actor, query);
  }
  @Post()
  @ApiCreatedEnvelope(ServiceTariffResponse)
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Body() input: WriteServiceTariffDto,
  ) {
    return this.tariffs.write(actor, input);
  }
  @Put(':id')
  @ApiOkEnvelope(ServiceTariffResponse)
  update(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: UpdateServiceTariffDto,
  ) {
    return this.tariffs.write(actor, input, id);
  }
  @Post(':id/publish')
  @HttpCode(200)
  @ApiOkEnvelope(ServiceTariffResponse)
  publish(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: ReviseServiceTariffDto,
  ) {
    return this.tariffs.publish(actor, id, input);
  }
  @Post(':id/close')
  @HttpCode(200)
  @ApiOkEnvelope(ServiceTariffResponse)
  close(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: CloseServiceTariffDto,
  ) {
    return this.tariffs.close(actor, id, input);
  }
}
