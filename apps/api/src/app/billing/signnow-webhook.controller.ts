import {
  Controller,
  HttpCode,
  Post,
  Req,
  type RawBodyRequest,
} from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { SignNowWebhookService } from '@smartchain/billing';
import { PublicRoute } from '@smartchain/iam';

import { ApiOkEnvelope } from '../common/openapi/api-envelope.decorator';

class CallbackAdmissionDto {
  @ApiProperty() accepted!: boolean;
}

@ApiTags('commercial')
@Controller('v1/commercial/signnow')
export class SignNowWebhookController {
  constructor(private readonly callbacks: SignNowWebhookService) {}
  @Post('events')
  @HttpCode(200)
  @PublicRoute()
  @ApiOkEnvelope(CallbackAdmissionDto)
  @ApiOperation({
    summary:
      'Verify X-SignNow-Signature over raw bytes and durably enqueue a document hint; contract/payment state is never trusted from this payload',
  })
  receive(@Req() request: RawBodyRequest<Request>) {
    const signature = request.headers['x-signnow-signature'];
    return this.callbacks.receive(
      request.rawBody,
      typeof signature === 'string' ? signature : undefined,
    );
  }
}
