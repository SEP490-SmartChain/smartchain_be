import {
  Controller,
  HttpCode,
  Post,
  Req,
  type RawBodyRequest,
} from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { SepayWebhookService } from '@orca/billing';
import { PublicRoute } from '@orca/iam';

import { ApiOkEnvelope } from '../common/openapi/api-envelope.decorator';

class SepayAdmissionDto {
  @ApiProperty() accepted!: boolean;
  @ApiProperty() recorded!: boolean;
  @ApiProperty({ enum: ['POSTED', 'UNMATCHED'], nullable: true })
  match!: 'POSTED' | 'UNMATCHED' | null;
}

function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

@ApiTags('commercial')
@Controller('v1/commercial/sepay')
export class SepayWebhookController {
  constructor(private readonly callbacks: SepayWebhookService) {}

  // The global envelope's top-level `success: true` satisfies SePay's `{"success": true}` ACK check.
  @Post('events')
  @HttpCode(200)
  @PublicRoute()
  @ApiOkEnvelope(SepayAdmissionDto)
  @ApiOperation({
    summary:
      'Verify X-SePay-Signature (HMAC-SHA256 of timestamp.rawBody) and durably record an inbound bank transfer as evidence; no money is posted here',
  })
  receive(@Req() request: RawBodyRequest<Request>) {
    return this.callbacks.receive({
      rawBody: request.rawBody,
      signature: header(request.headers['x-sepay-signature']),
      timestamp: header(request.headers['x-sepay-timestamp']),
    });
  }
}
