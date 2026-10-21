import {
  Controller,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  type RawBodyRequest,
} from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { PublicRoute } from '@orca/iam';
import { CarrierWebhookService } from '@orca/tracking';

import { ApiOkEnvelope } from '../common/openapi/api-envelope.decorator';

class CarrierCallbackAdmissionDto {
  @ApiProperty() accepted!: boolean;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

@ApiTags('tracking')
@Controller('v1/webhooks/carriers')
export class CarrierWebhookController {
  constructor(private readonly callbacks: CarrierWebhookService) {}

  @Post(':carrierCode')
  @HttpCode(200)
  @PublicRoute()
  @ApiOkEnvelope(CarrierCallbackAdmissionDto)
  @ApiOperation({
    summary:
      'Authenticate a carrier tracking callback (X-Orca-Webhook-Token header or hash query) and durably record the normalised event; shipment state changes only in the worker',
  })
  receive(
    @Param('carrierCode') carrierCode: string,
    @Query('hash') hash: string | undefined,
    @Req() request: RawBodyRequest<Request>,
  ) {
    return this.callbacks.receive({
      carrierCode,
      token: first(request.headers['x-orca-webhook-token']) ?? hash,
      rawBody: request.rawBody,
      contentType: first(request.headers['content-type']),
    });
  }
}
