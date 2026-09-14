import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import type { Request } from 'express';

import {
  PublicRoute,
  RegistrationService,
  RegisterBusinessDto,
  RegisterBusinessResponseData,
} from '@smartchain/iam';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
import { verifyAuthOrigin } from './verify-auth-origin';

@ApiTags('auth')
@Controller('v1/auth')
export class RegistrationController {
  constructor(
    private readonly registrationService: RegistrationService,
    private readonly config: ConfigService,
  ) {}

  @PublicRoute()
  @Post('register')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Register a new business workspace',
    description:
      'Creates a new workspace (tenant) and its initial tenant administrator account. ' +
      'This endpoint is public and does not require authentication.',
  })
  @ApiOkEnvelope(RegisterBusinessResponseData)
  @ApiErrorEnvelope(400, 'Invalid registration data')
  @ApiErrorEnvelope(403, 'Request origin is not allowed')
  @ApiErrorEnvelope(
    409,
    'Company name or Tax ID is already registered to another business',
  )
  async register(
    @Body() input: RegisterBusinessDto,
    @Req() request: Request,
  ): Promise<RegisterBusinessResponseData> {
    this.verifyOrigin(request);
    return this.registrationService.registerBusiness(input);
  }

  private verifyOrigin(request: Request): void {
    verifyAuthOrigin(
      request,
      this.config.getOrThrow<string>('AUTH_WEB_ORIGIN'),
    );
  }
}
